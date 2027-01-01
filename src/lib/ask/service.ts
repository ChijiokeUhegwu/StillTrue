import { Outcome, type PrismaClient } from "@prisma/client";
import { db } from "../db";
import { type EmbeddingResult, type EmbeddingTaskType, embedText } from "../embeddings/gemini";
import {
  type RetrievedChunk,
  evaluateRetrievalGate,
  retrieveChunks,
} from "../retrieval/search";
import {
  type GenerateFn,
  NO_INFO_MESSAGE,
  STALE_MESSAGE,
  UNAVAILABLE_MESSAGE,
  buildAnswerPrompt,
  generateAnswer,
  validateModelAnswer,
} from "./generate";
import { screenQuestion } from "./screen";

export const QUESTION_LOG_RETENTION_DAYS = 30;

export interface AskSource {
  cardId: string;
  title: string;
  lastConfirmedAt: string; // YYYY-MM-DD
}

export interface AskResponsePayload {
  outcome: Outcome;
  answer: string;
  sources: AskSource[];
}

export interface AnswerQuestionOptions {
  userId: string;
  rawQuestion: unknown;
  client?: PrismaClient;
  threshold?: number;
  topK?: number;
  embeddingModel?: string;
  embedFn?: (text: string, taskType: EmbeddingTaskType) => Promise<EmbeddingResult>;
  generateFn?: GenerateFn;
}

function readRetrievalSettings(options: AnswerQuestionOptions): {
  threshold: number;
  topK: number;
  embeddingModel: string;
} {
  const thresholdRaw =
    options.threshold !== undefined
      ? String(options.threshold)
      : process.env.DISTANCE_THRESHOLD?.trim();
  const topKRaw =
    options.topK !== undefined
      ? String(options.topK)
      : process.env.TOP_K?.trim();
  const embeddingModel = (
    options.embeddingModel ??
    process.env.GEMINI_EMBEDDING_MODEL?.trim() ??
    ""
  ).replace(/^models\//, "");

  const threshold = Number(thresholdRaw);
  const topK = Number(topKRaw);

  if (!thresholdRaw || !Number.isFinite(threshold) || threshold < 0) {
    throw new Error("Missing or invalid DISTANCE_THRESHOLD configuration.");
  }
  if (!topKRaw || !Number.isInteger(topK) || topK <= 0) {
    throw new Error("Missing or invalid TOP_K configuration.");
  }
  if (!embeddingModel) {
    throw new Error("Missing required environment variable: GEMINI_EMBEDDING_MODEL");
  }

  return { threshold, topK, embeddingModel };
}

function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function serializeMatches(chunks: readonly RetrievedChunk[]) {
  return chunks.map((chunk) => ({
    chunkId: chunk.id,
    cardId: chunk.cardId,
    distance: Number(chunk.distance.toFixed(6)),
    quarantined: chunk.quarantined,
  }));
}

async function logQuestion(
  client: PrismaClient,
  params: {
    userId: string;
    question: string;
    matches: ReturnType<typeof serializeMatches>;
    outcome: Outcome;
  },
): Promise<void> {
  await client.questionLog.create({
    data: {
      userId: params.userId,
      question: params.question,
      matches: params.matches,
      outcome: params.outcome,
    },
  });
}

export async function answerQuestion(
  options: AnswerQuestionOptions,
): Promise<
  | { ok: true; payload: AskResponsePayload }
  | { ok: false; status: 400; message: string }
> {
  const screened = screenQuestion(options.rawQuestion);
  if (!screened.ok) {
    // FR-17: rejected before any Gemini call and before logging personal data.
    return { ok: false, status: 400, message: screened.message };
  }

  const client = options.client ?? db;
  const embedFn = options.embedFn ?? embedText;
  const generateFn = options.generateFn ?? generateAnswer;
  const question = screened.question;

  let settings: ReturnType<typeof readRetrievalSettings>;
  try {
    settings = readRetrievalSettings(options);
  } catch (error) {
    console.error(
      "Ask configuration error:",
      error instanceof Error ? error.message : String(error),
    );
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: [],
      outcome: Outcome.ERROR,
    });
    return {
      ok: true,
      payload: { outcome: Outcome.ERROR, answer: UNAVAILABLE_MESSAGE, sources: [] },
    };
  }

  let retrieved: RetrievedChunk[];
  try {
    const queryEmbedding = await embedFn(question, "RETRIEVAL_QUERY");
    retrieved = await retrieveChunks({
      vector: queryEmbedding.vector,
      threshold: settings.threshold,
      topK: settings.topK,
      embeddingModel: settings.embeddingModel,
      client,
    });
  } catch (error) {
    console.error(
      "Ask retrieval error:",
      error instanceof Error ? error.message : String(error),
    );
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: [],
      outcome: Outcome.ERROR,
    });
    return {
      ok: true,
      payload: { outcome: Outcome.ERROR, answer: UNAVAILABLE_MESSAGE, sources: [] },
    };
  }

  const matchesJson = serializeMatches(retrieved);
  const gate = evaluateRetrievalGate(retrieved);

  if (gate.status === "no_match") {
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: matchesJson,
      outcome: Outcome.NO_ANSWER,
    });
    return {
      ok: true,
      payload: {
        outcome: Outcome.NO_ANSWER,
        answer: NO_INFO_MESSAGE,
        sources: [],
      },
    };
  }

  if (gate.status === "stale") {
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: matchesJson,
      outcome: Outcome.STALE,
    });
    return {
      ok: true,
      payload: {
        outcome: Outcome.STALE,
        answer: STALE_MESSAGE,
        sources: [],
      },
    };
  }

  let rawModelText: string;
  try {
    const prompt = buildAnswerPrompt(gate.chunks, question);
    const generated = await generateFn(prompt);
    rawModelText = generated.rawText;
  } catch (error) {
    console.error(
      "Ask generation error:",
      error instanceof Error ? error.message : String(error),
    );
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: matchesJson,
      outcome: Outcome.ERROR,
    });
    return {
      ok: true,
      payload: {
        outcome: Outcome.ERROR,
        answer: UNAVAILABLE_MESSAGE,
        sources: [],
      },
    };
  }

  const validation = validateModelAnswer(rawModelText, gate.chunks);
  if (!validation.ok) {
    console.warn("Answer rejected by server checks:", validation.reason);
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: matchesJson,
      outcome: Outcome.REJECTED,
    });
    return {
      ok: true,
      payload: {
        outcome: Outcome.REJECTED,
        answer: NO_INFO_MESSAGE,
        sources: [],
      },
    };
  }

  if (validation.payload.status === "NO_ANSWER") {
    await logQuestion(client, {
      userId: options.userId,
      question,
      matches: matchesJson,
      outcome: Outcome.NO_ANSWER,
    });
    return {
      ok: true,
      payload: {
        outcome: Outcome.NO_ANSWER,
        answer: NO_INFO_MESSAGE,
        sources: [],
      },
    };
  }

  const citedSet = new Set(validation.payload.cardIds);
  const sourcesMap = new Map<string, AskSource>();
  for (const chunk of gate.chunks) {
    if (citedSet.has(chunk.cardId) && !sourcesMap.has(chunk.cardId)) {
      sourcesMap.set(chunk.cardId, {
        cardId: chunk.cardId,
        title: chunk.title,
        lastConfirmedAt: formatDateOnly(chunk.lastConfirmedAt),
      });
    }
  }

  await logQuestion(client, {
    userId: options.userId,
    question,
    matches: matchesJson,
    outcome: Outcome.ANSWERED,
  });

  return {
    ok: true,
    payload: {
      outcome: Outcome.ANSWERED,
      answer: validation.payload.answer,
      sources: [...sourcesMap.values()],
    },
  };
}

// FR-18: daily job deletes QuestionLog rows older than 30 days.
export async function pruneOldQuestionLogs(
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - QUESTION_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );
  const deleted = await client.questionLog.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return deleted.count;
}
