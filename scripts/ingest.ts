import { db } from "../src/lib/db";
import { runIngestion } from "../src/lib/ingest/service";

async function main() {
  const args = process.argv.slice(2);
  const allowRemoval = args.includes("--allow-removal");

  const summary = await runIngestion({ allowRemoval });

  if (summary.locked) {
    console.error("Ingestion skipped: lock is currently held by another run.");
    process.exitCode = 1;
    return;
  }

  console.log(`Run ID: ${summary.runId}`);
  console.log(`Status: ${summary.status}`);
  console.log(`Model: ${summary.model} (${summary.dimensions} dims)`);
  console.log(`Allow removal flag: ${allowRemoval}`);
  console.log(`Cards checked: ${summary.cardsChecked}`);
  console.log(
    `Approved cards: ${summary.approvedCards} (expected: ${summary.expectedApprovedCards})`,
  );
  if (summary.approvedCards !== summary.expectedApprovedCards) {
    console.warn(
      `Warning: approved card count (${summary.approvedCards}) differs from expected (${summary.expectedApprovedCards}).`,
    );
  }
  console.log(`Non-approved cards skipped: ${summary.cardsSkippedUnapproved}`);
  console.log(`Cards changed: ${summary.cardsChanged}`);
  console.log(`Cards unchanged: ${summary.cardsUnchanged}`);
  console.log(`Cards metadata synced: ${summary.cardsMetadataSynced}`);
  console.log(`Cards removed (set ON_HOLD): ${summary.cardsRemoved}`);
  console.log(`Chunks deleted: ${summary.chunksDeleted}`);
  console.log(`Chunks written: ${summary.chunksWritten}`);
  console.log(`Embedding calls: ${summary.embeddingCalls}`);
  console.log(
    `Tokens: ${summary.tokens}${summary.tokensEstimated ? " (estimated: chars/4 per PRD A6)" : ""}`,
  );
  console.log(`Estimated list price cost (USD): $${summary.estimatedCostUsd}`);
  console.log(`Review notices sent: ${summary.noticesSent} (failed: ${summary.noticesFailed})`);
  console.log(`Question logs deleted (>30d): ${summary.logsDeleted}`);
  console.log(`Duration: ${summary.durationMs}ms`);

  if (summary.error) {
    console.error(`Errors: ${summary.error}`);
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Ingestion failed:", message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
