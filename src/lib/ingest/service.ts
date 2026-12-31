import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { CardStatus, Prisma, type PrismaClient, RunStatus } from "@prisma/client";
import {
  CHUNK_MAX_CHARS,
  CHUNKER_VERSION,
  chunkCard,
} from "../cards/chunker";
import {
  type ParsedCard,
  getLagosTodayIso,
  loadAndValidateCards,
} from "../cards/validator";
import { db } from "../db";
import {
  EMBEDDING_COST_USD_PER_1M_TOKENS,
  type EmbeddingResult,
  type EmbeddingTaskType,
  EXPECTED_EMBEDDING_DIMENSIONS,
  embedText,
  getEmbeddingConfig,
  toPgVectorLiteral,
} from "../embeddings/gemini";

export const EXPECTED_APPROVED_CARDS = 33;
export const MAX_AUTO_REMOVALS = 3;

export type EmbedFn = (
  text: string,
  taskType: EmbeddingTaskType,
) => Promise<EmbeddingResult>;

export interface RunIngestionOptions {
  cardsDir?: string;
  allowRemoval?: boolean;
  todayIso?: string;
  dbClient?: PrismaClient;
  embedFn?: EmbedFn;
  beforeCommitHook?: (tx: Prisma.TransactionClient, cardId: string) => Promise<void>;
}

export interface IngestSummary {
  runId: string | null;
  status: RunStatus;
  model: string;
  dimensions: number;
  cardsChecked: number;
  approvedCards: number;
  expectedApprovedCards: number;
  cardsSkippedUnapproved: number;
  cardsChanged: number;
  cardsUnchanged: number;
  cardsMetadataSynced: number;
  cardsRemoved: number;
  chunksDeleted: number;
  chunksWritten: number;
  embeddingCalls: number;
  tokens: number;
  tokensEstimated: boolean;
  estimatedCostUsd: string;
  durationMs: number;
  error: string | null;
}

export function computeCardContentHash(
  card: ParsedCard,
  embeddingModel: string,
  dimensions: number,
): string {
  // FR-06: SHA-256 over title, body, sample questions, embedding model, dimension, and chunker version.
  const payload = JSON.stringify({
    title: card.title,
    body: card.body,
    sampleQuestions: card.sampleQuestions,
    embeddingModel,
    dimensions,
    chunkerVersion: CHUNKER_VERSION,
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function parseIsoDateOnly(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function formatIsoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function computeNextReviewDate(
  lastConfirmedAtIso: string,
  reviewIntervalDays: number,
): string {
  // FR-12: next review date is confirmation date + review interval days.
  const date = parseIsoDateOnly(lastConfirmedAtIso);
  date.setUTCDate(date.getUTCDate() + reviewIntervalDays);
  return formatIsoDateOnly(date);
}

export function resolveUnchangedConfirmedAt(
  fileConfirmedAt: string,
  dbConfirmedAt: string,
): string {
  // FR-12: unchanged content keeps the later of file and database dates.
  return fileConfirmedAt > dbConfirmedAt ? fileConfirmedAt : dbConfirmedAt;
}

export function validateChangedConfirmedAt(
  fileConfirmedAt: string,
  dbConfirmedAt: string,
  todayIso: string,
): { ok: true; effectiveDate: string } | { ok: false; reason: string } {
  // FR-12: changed content takes the file date, which must be today or newer than stored date.
  if (fileConfirmedAt === todayIso || fileConfirmedAt > dbConfirmedAt) {
    return { ok: true, effectiveDate: fileConfirmedAt };
  }
  return {
    ok: false,
    reason: `Changed content requires last_confirmed_at to be today (${todayIso}) or newer than stored date (${dbConfirmedAt}), received ${fileConfirmedAt}.`,
  };
}

function computeEstimatedCostUsd(tokens: number): string {
  const usd = (tokens / 1_000_000) * EMBEDDING_COST_USD_PER_1M_TOKENS;
  return usd.toFixed(8);
}

async function finishRun(
  client: PrismaClient,
  runId: string,
  data: {
    status: RunStatus;
    cardsChecked: number;
    cardsChanged: number;
    chunksDeleted: number;
    chunksWritten: number;
    embeddingCalls: number;
    tokens: number;
    estimatedCostUsd: string;
    error: string | null;
  },
): Promise<void> {
  await client.ingestionRun.update({
    where: { id: runId },
    data: {
      status: data.status,
      finishedAt: new Date(),
      cardsChecked: data.cardsChecked,
      cardsChanged: data.cardsChanged,
      chunksDeleted: data.chunksDeleted,
      chunksWritten: data.chunksWritten,
      embeddingCalls: data.embeddingCalls,
      tokens: data.tokens,
      costUsd: new Prisma.Decimal(data.estimatedCostUsd),
      error: data.error,
    },
  });
}

export async function runIngestion(
  options: RunIngestionOptions = {},
): Promise<IngestSummary> {
  const startedAt = Date.now();
  const cardsDir = options.cardsDir ?? path.resolve(process.cwd(), "knowledge/cards");
  const allowRemoval = options.allowRemoval ?? false;
  const todayIso = options.todayIso ?? getLagosTodayIso();
  const client = options.dbClient ?? db;
  const embedFn = options.embedFn ?? embedText;

  // Read model & dimension from config when using real Gemini, or env with default for tests.
  const config = options.embedFn
    ? {
        model: (process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-001").replace(
          /^models\//,
          "",
        ),
        dimensions: Number(process.env.EMBEDDING_DIMENSIONS?.trim() || EXPECTED_EMBEDDING_DIMENSIONS),
      }
    : getEmbeddingConfig();

  const run = await client.ingestionRun.create({
    data: { status: RunStatus.RUNNING },
    select: { id: true },
  });

  const validation = await loadAndValidateCards(cardsDir, todayIso);

  // FR-08: zero readable cards aborts the run without modifying any card or chunk.
  if (validation.cardsChecked === 0) {
    const errorText =
      validation.errors.map((e) => e.message).join("; ") ||
      "Zero readable card files found (aborting per FR-08).";
    const estimatedCostUsd = computeEstimatedCostUsd(0);
    await finishRun(client, run.id, {
      status: RunStatus.FAILED,
      cardsChecked: 0,
      cardsChanged: 0,
      chunksDeleted: 0,
      chunksWritten: 0,
      embeddingCalls: 0,
      tokens: 0,
      estimatedCostUsd,
      error: errorText,
    });
    return {
      runId: run.id,
      status: RunStatus.FAILED,
      model: config.model,
      dimensions: config.dimensions,
      cardsChecked: 0,
      approvedCards: 0,
      expectedApprovedCards: EXPECTED_APPROVED_CARDS,
      cardsSkippedUnapproved: 0,
      cardsChanged: 0,
      cardsUnchanged: 0,
      cardsMetadataSynced: 0,
      cardsRemoved: 0,
      chunksDeleted: 0,
      chunksWritten: 0,
      embeddingCalls: 0,
      tokens: 0,
      tokensEstimated: false,
      estimatedCostUsd,
      durationMs: Date.now() - startedAt,
      error: errorText,
    };
  }

  const cardErrors: string[] = validation.errors.map(
    (e) => `${e.fileName}${e.cardId ? ` (${e.cardId})` : ""}: ${e.message}`,
  );
  const invalidCardIds = new Set(
    validation.errors
      .map((e) => e.cardId)
      .filter((id): id is string => Boolean(id)),
  );

  const allExisting = await client.card.findMany({
    select: {
      id: true,
      title: true,
      category: true,
      status: true,
      owner: true,
      source: true,
      contentHash: true,
      reviewIntervalDays: true,
      graceDays: true,
      createdAt: true,
      lastConfirmedAt: true,
      _count: { select: { chunks: true } },
    },
  });
  const existingById = new Map(allExisting.map((c) => [c.id, c]));
  const approvedIds = new Set(validation.approved.map((c) => c.id));

  // FR-08: identify cards to remove (currently APPROVED or still holding chunks,
  // but missing from disk or no longer status=approved; never remove cards whose files failed validation).
  const cardsToRemove = allExisting.filter(
    (card) =>
      !approvedIds.has(card.id) &&
      !invalidCardIds.has(card.id) &&
      (card.status === CardStatus.APPROVED || card._count.chunks > 0),
  );

  if (cardsToRemove.length > MAX_AUTO_REMOVALS && !allowRemoval) {
    const errorText = `Aborting removal guard (FR-08): ${cardsToRemove.length} cards would be removed (limit is ${MAX_AUTO_REMOVALS}). Re-run with --allow-removal to proceed.`;
    const estimatedCostUsd = computeEstimatedCostUsd(0);
    await finishRun(client, run.id, {
      status: RunStatus.FAILED,
      cardsChecked: validation.cardsChecked,
      cardsChanged: 0,
      chunksDeleted: 0,
      chunksWritten: 0,
      embeddingCalls: 0,
      tokens: 0,
      estimatedCostUsd,
      error: errorText,
    });
    return {
      runId: run.id,
      status: RunStatus.FAILED,
      model: config.model,
      dimensions: config.dimensions,
      cardsChecked: validation.cardsChecked,
      approvedCards: validation.approved.length,
      expectedApprovedCards: EXPECTED_APPROVED_CARDS,
      cardsSkippedUnapproved: validation.skipped.length,
      cardsChanged: 0,
      cardsUnchanged: 0,
      cardsMetadataSynced: 0,
      cardsRemoved: 0,
      chunksDeleted: 0,
      chunksWritten: 0,
      embeddingCalls: 0,
      tokens: 0,
      tokensEstimated: false,
      estimatedCostUsd,
      durationMs: Date.now() - startedAt,
      error: errorText,
    };
  }

  let cardsChanged = 0;
  let cardsUnchanged = 0;
  let cardsMetadataSynced = 0;
  let cardsRemoved = 0;
  let chunksDeleted = 0;
  let chunksWritten = 0;
  let embeddingCalls = 0;
  let tokens = 0;
  let tokensEstimated = false;

  // Process approved cards (FR-06, FR-07, FR-11, FR-12).
  for (const card of validation.approved) {
    const contentHash = computeCardContentHash(card, config.model, config.dimensions);
    const chunks = chunkCard(card, CHUNK_MAX_CHARS);
    const existing = existingById.get(card.id);

    // Unchanged content hash and complete chunk count -> zero embedding calls.
    if (
      existing &&
      existing.contentHash === contentHash &&
      existing.status === CardStatus.APPROVED &&
      existing._count.chunks === chunks.length
    ) {
      const dbConfirmedAt = formatIsoDateOnly(existing.lastConfirmedAt);
      const dbCreatedAt = formatIsoDateOnly(existing.createdAt);
      // FR-12: keep the later of file and database dates for unchanged content.
      const effectiveConfirmedAt = resolveUnchangedConfirmedAt(
        card.lastConfirmedAt,
        dbConfirmedAt,
      );

      const metadataChanged =
        effectiveConfirmedAt !== dbConfirmedAt ||
        dbCreatedAt !== card.createdAt ||
        existing.owner !== card.owner ||
        existing.source !== card.source ||
        existing.category !== card.category ||
        existing.reviewIntervalDays !== card.reviewIntervalDays ||
        existing.graceDays !== card.graceDays;

      if (!metadataChanged) {
        // FR-11: zero card writes, zero chunk writes, zero embedding calls.
        cardsUnchanged += 1;
        continue;
      }

      try {
        await client.card.update({
          where: { id: card.id },
          data: {
            owner: card.owner,
            source: card.source,
            category: card.category,
            reviewIntervalDays: card.reviewIntervalDays,
            graceDays: card.graceDays,
            createdAt: parseIsoDateOnly(card.createdAt),
            lastConfirmedAt: parseIsoDateOnly(effectiveConfirmedAt),
          },
        });
        cardsMetadataSynced += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        cardErrors.push(`${card.id}: ${message}`);
      }
      continue;
    }

    // Changed content date rule (FR-12) when card already exists with a different hash.
    let confirmedAtToSave = card.lastConfirmedAt;
    if (existing && existing.contentHash !== contentHash) {
      const dbConfirmedAt = formatIsoDateOnly(existing.lastConfirmedAt);
      const dateCheck = validateChangedConfirmedAt(
        card.lastConfirmedAt,
        dbConfirmedAt,
        todayIso,
      );
      if (!dateCheck.ok) {
        cardErrors.push(`${card.id}: ${dateCheck.reason}`);
        continue;
      }
      confirmedAtToSave = dateCheck.effectiveDate;
    }

    try {
      // FR-07: Embed all chunks FIRST before opening the DB transaction.
      const embeddedChunks: Array<{
        id: string;
        position: number;
        text: string;
        model: string;
        vectorLiteral: string;
      }> = [];

      for (const chunk of chunks) {
        const result = await embedFn(chunk.text, "RETRIEVAL_DOCUMENT");
        embeddingCalls += 1;
        tokens += result.tokens;
        if (result.tokensEstimated) {
          tokensEstimated = true;
        }
        if (result.dimensions !== EXPECTED_EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Expected ${EXPECTED_EMBEDDING_DIMENSIONS} dimensions for ${card.id}[${chunk.position}], got ${result.dimensions}.`,
          );
        }

        embeddedChunks.push({
          id: randomUUID(),
          position: chunk.position,
          text: chunk.text,
          model: result.model,
          vectorLiteral: toPgVectorLiteral(result.vector),
        });
      }

      const now = new Date();
      const deletedCount = await client.$transaction(async (tx) => {
        const deleted = await tx.chunk.deleteMany({
          where: { cardId: card.id },
        });

        await tx.card.upsert({
          where: { id: card.id },
          create: {
            id: card.id,
            title: card.title,
            category: card.category,
            status: CardStatus.APPROVED,
            owner: card.owner,
            source: card.source,
            content: card.body,
            sampleQuestions: card.sampleQuestions,
            contentHash,
            reviewIntervalDays: card.reviewIntervalDays,
            graceDays: card.graceDays,
            createdAt: parseIsoDateOnly(card.createdAt),
            lastConfirmedAt: parseIsoDateOnly(confirmedAtToSave),
            lastIngestedAt: now,
          },
          update: {
            title: card.title,
            category: card.category,
            status: CardStatus.APPROVED,
            owner: card.owner,
            source: card.source,
            content: card.body,
            sampleQuestions: card.sampleQuestions,
            contentHash,
            reviewIntervalDays: card.reviewIntervalDays,
            graceDays: card.graceDays,
            createdAt: parseIsoDateOnly(card.createdAt),
            lastConfirmedAt: parseIsoDateOnly(confirmedAtToSave),
            lastIngestedAt: now,
          },
        });

        for (const chunk of embeddedChunks) {
          await tx.$executeRaw`
            INSERT INTO "Chunk" ("id", "cardId", "position", "text", "embeddingModel", "embedding")
            VALUES (${chunk.id}, ${card.id}, ${chunk.position}, ${chunk.text}, ${chunk.model}, ${chunk.vectorLiteral}::vector)
          `;
        }

        if (options.beforeCommitHook) {
          await options.beforeCommitHook(tx, card.id);
        }

        return deleted.count;
      });

      cardsChanged += 1;
      chunksDeleted += deletedCount;
      chunksWritten += embeddedChunks.length;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      cardErrors.push(`${card.id}: ${message}`);
    }
  }

  // FR-08: remove unapproved / missing cards by deleting chunks and setting status = ON_HOLD (keeping history).
  for (const card of cardsToRemove) {
    try {
      const deletedCount = await client.$transaction(async (tx) => {
        const deleted = await tx.chunk.deleteMany({
          where: { cardId: card.id },
        });
        await tx.card.update({
          where: { id: card.id },
          data: { status: CardStatus.ON_HOLD },
        });
        return deleted.count;
      });
      cardsRemoved += 1;
      chunksDeleted += deletedCount;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      cardErrors.push(`${card.id} (removal): ${message}`);
    }
  }

  const durationMs = Date.now() - startedAt;
  const status = cardErrors.length > 0 ? RunStatus.FAILED : RunStatus.SUCCESS;
  const errorText = cardErrors.length > 0 ? cardErrors.join(" | ") : null;
  const estimatedCostUsd = computeEstimatedCostUsd(tokens);

  await finishRun(client, run.id, {
    status,
    cardsChecked: validation.cardsChecked,
    cardsChanged,
    chunksDeleted,
    chunksWritten,
    embeddingCalls,
    tokens,
    estimatedCostUsd,
    error: errorText,
  });

  return {
    runId: run.id,
    status,
    model: config.model,
    dimensions: config.dimensions,
    cardsChecked: validation.cardsChecked,
    approvedCards: validation.approved.length,
    expectedApprovedCards: EXPECTED_APPROVED_CARDS,
    cardsSkippedUnapproved: validation.skipped.length,
    cardsChanged,
    cardsUnchanged,
    cardsMetadataSynced,
    cardsRemoved,
    chunksDeleted,
    chunksWritten,
    embeddingCalls,
    tokens,
    tokensEstimated,
    estimatedCostUsd,
    durationMs,
    error: errorText,
  };
}
