import type { PrismaClient } from "@prisma/client";
import { db } from "../db";
import { toPgVectorLiteral } from "../embeddings/gemini";

export interface RetrievalParams {
  vector: readonly number[];
  threshold: number;
  topK: number;
  embeddingModel: string;
  client?: PrismaClient;
}

export interface RetrievedChunk {
  id: string;
  cardId: string;
  text: string;
  title: string;
  lastConfirmedAt: Date;
  distance: number;
  quarantined: boolean;
}

export type RetrievalGateResult =
  | { status: "no_match"; chunks: [] }
  | { status: "stale"; bestMatch: RetrievedChunk; chunks: [] }
  | { status: "ok"; chunks: RetrievedChunk[] };

// Single retrieval query from PRD section 10.
// Threshold and topK are required parameters (no uncalibrated defaults per Rule 7).
export async function retrieveChunks(
  params: RetrievalParams,
): Promise<RetrievedChunk[]> {
  if (!Number.isFinite(params.threshold) || params.threshold < 0) {
    throw new Error(`Invalid distance threshold: ${params.threshold}`);
  }
  if (!Number.isInteger(params.topK) || params.topK <= 0) {
    throw new Error(`Invalid topK value: ${params.topK}`);
  }
  const embeddingModel = params.embeddingModel.trim().replace(/^models\//, "");
  if (!embeddingModel) {
    throw new Error("embeddingModel is required for retrieval.");
  }

  const vectorLiteral = toPgVectorLiteral(params.vector);
  const client = params.client ?? db;

  const rows = await client.$queryRaw<
    Array<{
      id: string;
      cardId: string;
      text: string;
      title: string;
      lastConfirmedAt: Date;
      distance: number;
      quarantined: boolean;
    }>
  >`
    SELECT c.id, c."cardId", c.text, k.title, k."lastConfirmedAt",
           c.embedding <=> ${vectorLiteral}::vector AS distance,
           (now() AT TIME ZONE 'Africa/Lagos')::date
             > k."lastConfirmedAt" + k."reviewIntervalDays" + k."graceDays" AS quarantined
    FROM "Chunk" c
    JOIN "Card" k ON k.id = c."cardId"
    WHERE k.status = 'APPROVED'
      AND c."embeddingModel" = ${embeddingModel}
      AND c.embedding <=> ${vectorLiteral}::vector <= ${params.threshold}
    ORDER BY c.embedding <=> ${vectorLiteral}::vector
    LIMIT ${params.topK}
  `;

  return rows.map((row) => ({
    ...row,
    distance: Number(row.distance),
    quarantined: Boolean(row.quarantined),
  }));
}

// PRD section 9 retrieval gate:
// - No chunk within threshold -> no_match
// - Quarantined best match -> stale
// - Otherwise remove any other quarantined chunks and answer from remaining chunks
export function evaluateRetrievalGate(
  chunks: readonly RetrievedChunk[],
): RetrievalGateResult {
  if (chunks.length === 0) {
    return { status: "no_match", chunks: [] };
  }
  if (chunks[0].quarantined) {
    return { status: "stale", bestMatch: chunks[0], chunks: [] };
  }
  const freshChunks = chunks.filter((chunk) => !chunk.quarantined);
  return { status: "ok", chunks: freshChunks };
}
