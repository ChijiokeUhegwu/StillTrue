import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/lib/db";
import { embedText, getEmbeddingConfig } from "../src/lib/embeddings/gemini";
import { retrieveChunks } from "../src/lib/retrieval/search";

interface EvalQuestion {
  id: string;
  question: string;
  answerable: boolean;
  expectedCardIds: string[];
  note: string;
}

interface QuestionResult {
  id: string;
  question: string;
  answerable: boolean;
  expectedCardIds: string[];
  top5: Array<{ cardId: string; title: string; distance: number }>;
  bestMatchDistance: number | null;
  bestMatchCardId: string | null;
  bestCorrectDistance: number | null;
  bestCorrectRank: number | null;
  bestCorrectCardId: string | null;
  bestWrongDistance: number | null;
  bestWrongCardId: string | null;
}

const SLEEP_BETWEEN_CALLS_MS = 200;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeAtThresholdAndK(
  results: QuestionResult[],
  threshold: number,
  topK: number,
) {
  const answerable = results.filter((r) => r.answerable);
  const unanswerable = results.filter((r) => !r.answerable);

  let correctRetrieved = 0;
  let missedAnswerable = 0;
  let wrongTop1 = 0;

  for (const r of answerable) {
    const within = r.top5
      .slice(0, topK)
      .filter((m) => m.distance <= threshold);
    const hit = within.some((m) => r.expectedCardIds.includes(m.cardId));
    if (hit) {
      correctRetrieved += 1;
    } else {
      missedAnswerable += 1;
    }
    if (within.length > 0 && !r.expectedCardIds.includes(within[0].cardId)) {
      wrongTop1 += 1;
    }
  }

  let unanswerablePassed = 0;
  for (const r of unanswerable) {
    const within = r.top5
      .slice(0, topK)
      .filter((m) => m.distance <= threshold);
    if (within.length > 0) {
      unanswerablePassed += 1;
    }
  }

  return {
    threshold,
    topK,
    correctRetrieved,
    totalAnswerable: answerable.length,
    missedAnswerable,
    wrongTop1,
    unanswerablePassed,
    totalUnanswerable: unanswerable.length,
    unanswerableRefused: unanswerable.length - unanswerablePassed,
  };
}

function fmt(n: number | null): string {
  return n === null ? "—" : n.toFixed(4);
}

async function main() {
  // Strictly reads ONLY the calibration set (never held-out-questions.json).
  const calPath = path.resolve("evidence/calibration-questions.json");
  const questions = JSON.parse(readFileSync(calPath, "utf8")) as EvalQuestion[];
  const config = getEmbeddingConfig();

  const dbChunkCount = await db.chunk.count({
    where: { embeddingModel: config.model },
  });
  if (dbChunkCount === 0) {
    throw new Error(
      `No chunks found for model "${config.model}". Run npm run ingest first.`,
    );
  }

  console.log(
    `Running calibration ONLY (${questions.length} questions) against ${dbChunkCount} chunks (${config.model}, ${config.dimensions} dims)...`,
  );

  const results: QuestionResult[] = [];
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const emb = await embedText(q.question, "RETRIEVAL_QUERY");
    // Retrieve top 5 with wide threshold (2.0 covers full cosine distance range [0, 2]).
    const matches = await retrieveChunks({
      vector: emb.vector,
      threshold: 2.0,
      topK: 5,
      embeddingModel: config.model,
    });

    const top5 = matches.map((m) => ({
      cardId: m.cardId,
      title: m.title,
      distance: m.distance,
    }));

    const bestMatch = top5[0] ?? null;
    let bestCorrect: { cardId: string; distance: number; rank: number } | null = null;
    let bestWrong: { cardId: string; distance: number } | null = null;

    for (let idx = 0; idx < top5.length; idx += 1) {
      const m = top5[idx];
      const isCorrect = q.answerable && q.expectedCardIds.includes(m.cardId);
      if (isCorrect && bestCorrect === null) {
        bestCorrect = { cardId: m.cardId, distance: m.distance, rank: idx + 1 };
      }
      if (!isCorrect && bestWrong === null) {
        bestWrong = { cardId: m.cardId, distance: m.distance };
      }
    }

    results.push({
      id: q.id,
      question: q.question,
      answerable: q.answerable,
      expectedCardIds: q.expectedCardIds,
      top5,
      bestMatchDistance: bestMatch?.distance ?? null,
      bestMatchCardId: bestMatch?.cardId ?? null,
      bestCorrectDistance: bestCorrect?.distance ?? null,
      bestCorrectRank: bestCorrect?.rank ?? null,
      bestCorrectCardId: bestCorrect?.cardId ?? null,
      bestWrongDistance: bestWrong?.distance ?? null,
      bestWrongCardId: bestWrong?.cardId ?? null,
    });

    if (i < questions.length - 1) {
      await sleep(SLEEP_BETWEEN_CALLS_MS);
    }
  }

  // Distance distribution summary (correct top-5 matches vs best wrong matches vs unanswerables).
  const correctDists = results
    .filter((r) => r.answerable && r.bestCorrectDistance !== null)
    .map((r) => r.bestCorrectDistance as number)
    .sort((a, b) => a - b);
  const unanswerableBestDists = results
    .filter((r) => !r.answerable && r.bestMatchDistance !== null)
    .map((r) => r.bestMatchDistance as number)
    .sort((a, b) => a - b);
  const bestWrongAnswerableDists = results
    .filter((r) => r.answerable && r.bestWrongDistance !== null)
    .map((r) => r.bestWrongDistance as number)
    .sort((a, b) => a - b);

  // Sweep candidate thresholds across min..max observed distances.
  const thresholds: number[] = [];
  for (let t = 0.2; t <= 0.651; t += 0.02) {
    thresholds.push(Number(t.toFixed(2)));
  }

  const grid: ReturnType<typeof summarizeAtThresholdAndK>[] = [];
  for (const t of thresholds) {
    for (const k of [1, 3, 5]) {
      grid.push(summarizeAtThresholdAndK(results, t, k));
    }
  }

  // Write machine-readable raw calibration data (never includes held-out set).
  mkdirSync(path.resolve("evidence"), { recursive: true });
  writeFileSync(
    path.resolve("evidence/01-calibration-raw.json"),
    JSON.stringify(
      {
        date: "2027-01-01",
        model: config.model,
        dimensions: config.dimensions,
        chunksQueried: dbChunkCount,
        questionCount: results.length,
        results,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  console.log("\n=== DISTANCE SUMMARY ===");
  console.log(
    `Answerable best-correct (in top 5): count=${correctDists.length}/30, min=${fmt(correctDists[0] ?? null)}, median=${fmt(correctDists[Math.floor(correctDists.length / 2)] ?? null)}, max=${fmt(correctDists[correctDists.length - 1] ?? null)}`,
  );
  console.log(
    `Answerable best-wrong (in top 5):   count=${bestWrongAnswerableDists.length}, min=${fmt(bestWrongAnswerableDists[0] ?? null)}, median=${fmt(bestWrongAnswerableDists[Math.floor(bestWrongAnswerableDists.length / 2)] ?? null)}, max=${fmt(bestWrongAnswerableDists[bestWrongAnswerableDists.length - 1] ?? null)}`,
  );
  console.log(
    `Unanswerable best-match (closest):  count=${unanswerableBestDists.length}/10, min=${fmt(unanswerableBestDists[0] ?? null)}, median=${fmt(unanswerableBestDists[Math.floor(unanswerableBestDists.length / 2)] ?? null)}, max=${fmt(unanswerableBestDists[unanswerableBestDists.length - 1] ?? null)}`,
  );

  console.log("\n=== ANSWERABLE QUESTIONS (30) ===");
  console.log("ID | Expected | BestCorrect (rank) | BestWrong | Top-1 | Question");
  for (const r of results.filter((x) => x.answerable)) {
    const rankStr =
      r.bestCorrectDistance !== null
        ? `${r.bestCorrectCardId}@${r.bestCorrectDistance.toFixed(4)} (#${r.bestCorrectRank})`
        : "MISS(top5)";
    const wrongStr =
      r.bestWrongDistance !== null
        ? `${r.bestWrongCardId}@${r.bestWrongDistance.toFixed(4)}`
        : "—";
    const top1Ok = r.bestMatchCardId && r.expectedCardIds.includes(r.bestMatchCardId) ? "OK" : "WRONG";
    console.log(
      `${r.id} | ${r.expectedCardIds.join(",")} | ${rankStr} | ${wrongStr} | ${top1Ok} | ${r.question}`,
    );
  }

  console.log("\n=== UNANSWERABLE QUESTIONS (10) ===");
  console.log("ID | ClosestCard | Distance | Question");
  for (const r of results.filter((x) => !x.answerable)) {
    console.log(
      `${r.id} | ${r.bestMatchCardId ?? "—"} | ${fmt(r.bestMatchDistance)} | ${r.question}`,
    );
  }

  console.log("\n=== THRESHOLD x TOP-K GRID ===");
  console.log("Thresh | K=1 (Hit/30, UnansPass/10) | K=3 (Hit/30, UnansPass/10) | K=5 (Hit/30, UnansPass/10)");
  for (const t of thresholds) {
    const g1 = grid.find((g) => g.threshold === t && g.topK === 1)!;
    const g3 = grid.find((g) => g.threshold === t && g.topK === 3)!;
    const g5 = grid.find((g) => g.threshold === t && g.topK === 5)!;
    console.log(
      `${t.toFixed(2)}   | ${g1.correctRetrieved}/30, ${g1.unanswerablePassed}/10                 | ${g3.correctRetrieved}/30, ${g3.unanswerablePassed}/10                 | ${g5.correctRetrieved}/30, ${g5.unanswerablePassed}/10`,
    );
  }
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Calibration failed:", message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
