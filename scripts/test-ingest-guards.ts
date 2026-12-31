import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CardStatus, PrismaClient, Role, RunStatus } from "@prisma/client";
import { EXPECTED_EMBEDDING_DIMENSIONS, type EmbeddingResult } from "../src/lib/embeddings/gemini";
import {
  computeNextReviewDate,
  formatIsoDateOnly,
  runIngestion,
} from "../src/lib/ingest/service";

function deriveTestDbUrl(): string {
  if (process.env.TEST_DATABASE_URL?.trim()) {
    return process.env.TEST_DATABASE_URL.trim();
  }
  const base = process.env.DATABASE_URL?.trim();
  if (!base) {
    throw new Error("Missing DATABASE_URL or TEST_DATABASE_URL.");
  }
  const parsed = new URL(base);
  if (parsed.pathname === "/stilltrue") {
    parsed.pathname = "/stilltrue_test";
  }
  return parsed.toString();
}

function assertTestDatabase(url: string): string {
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to run destructive ingestion tests against "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

function makeFakeEmbedder() {
  let calls = 0;
  const embedFn = async (text: string): Promise<EmbeddingResult> => {
    calls += 1;
    // Deterministic normalized 768-dim vector (zero Gemini API calls).
    const vector = new Array<number>(EXPECTED_EMBEDDING_DIMENSIONS).fill(0);
    vector[0] = 1;
    return {
      vector,
      dimensions: EXPECTED_EMBEDDING_DIMENSIONS,
      originalNorm: 1,
      normalizedNorm: 1,
      tokens: Math.max(1, Math.ceil(text.length / 4)),
      tokensEstimated: true,
      model: process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-001",
    };
  };
  return {
    embedFn,
    getCalls: () => calls,
    resetCalls: () => {
      calls = 0;
    },
  };
}

function cardMarkdown(opts: {
  id: string;
  title: string;
  body: string;
  status?: "approved" | "on_hold";
  createdAt?: string;
  lastConfirmedAt?: string;
  intervalDays?: number;
  graceDays?: number;
}): string {
  return [
    "---",
    `id: ${opts.id}`,
    `title: "${opts.title}"`,
    "category: test",
    `status: ${opts.status ?? "approved"}`,
    'owner: "Michael"',
    'source: "Synthetic test fixture"',
    `created_at: ${opts.createdAt ?? "2026-12-20"}`,
    `last_confirmed_at: ${opts.lastConfirmedAt ?? "2026-12-25"}`,
    `review_interval_days: ${opts.intervalDays ?? 30}`,
    `grace_days: ${opts.graceDays ?? 7}`,
    "---",
    "",
    `# ${opts.title}`,
    "",
    opts.body,
    "",
    "## Sample questions",
    "",
    "- What does this test card say?",
    "- How is this tested?",
    "- Is this fictional test data?",
    "",
  ].join("\n");
}

async function resetTestTables(prisma: PrismaClient) {
  await prisma.cardConfirmation.deleteMany();
  await prisma.reviewNotice.deleteMany();
  await prisma.questionLog.deleteMany();
  await prisma.chunk.deleteMany();
  await prisma.card.deleteMany();
  await prisma.ingestionRun.deleteMany();
  await prisma.session.deleteMany();
  await prisma.passwordReset.deleteMany();
  await prisma.contributionAttempt.deleteMany();
  await prisma.contribution.deleteMany();
  await prisma.user.deleteMany();
}

async function main() {
  const testUrl = deriveTestDbUrl();
  const dbName = assertTestDatabase(testUrl);
  const prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });
  const fake = makeFakeEmbedder();
  const todayIso = "2026-12-31";
  const rollbackLog: string[] = [];

  const logRollback = (line: string) => {
    rollbackLog.push(line);
    console.log(line);
  };

  try {
    await resetTestTables(prisma);
    logRollback(`FR-07 Atomic Rollback Test Evidence`);
    logRollback(`Date: ${todayIso} | Test database: ${dbName}`);
    logRollback(`Embedding mode: deterministic 768-dim fake embedder (0 Gemini calls)`);
    logRollback("");

    // =========================================================================
    // 1. FR-07 Atomic Rollback Test
    // =========================================================================
    const tmp1 = mkdtempSync(path.join(os.tmpdir(), "st-rollback-"));
    try {
      writeFileSync(
        path.join(tmp1, "01-card.md"),
        cardMarkdown({
          id: "ST-T1",
          title: "Rollback test card",
          body: "Original version body for rollback test.",
          lastConfirmedAt: "2026-12-25",
        }),
      );

      const baseline = await runIngestion({
        cardsDir: tmp1,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(baseline.status, RunStatus.SUCCESS);
      assert.equal(baseline.cardsChanged, 1);
      assert.equal(baseline.chunksWritten, 1);

      const beforeCard = await prisma.card.findUniqueOrThrow({
        where: { id: "ST-T1" },
        include: { chunks: true },
      });
      assert.equal(beforeCard.chunks.length, 1);
      const beforeChunk = beforeCard.chunks[0];

      logRollback(`[BEFORE FORCED FAILURE]`);
      logRollback(`  Run ID: ${baseline.runId} (status=${baseline.status})`);
      logRollback(`  Card ID: ${beforeCard.id}`);
      logRollback(`  Card contentHash: ${beforeCard.contentHash}`);
      logRollback(`  Card body: ${beforeCard.content}`);
      logRollback(`  Card lastConfirmedAt: ${formatIsoDateOnly(beforeCard.lastConfirmedAt)}`);
      logRollback(`  Chunk ID: ${beforeChunk.id}`);
      logRollback(`  Chunk count: ${beforeCard.chunks.length}`);
      logRollback("");

      // Modify card with a newer valid date, then throw inside the DB transaction AFTER delete+upsert+insert.
      writeFileSync(
        path.join(tmp1, "01-card.md"),
        cardMarkdown({
          id: "ST-T1",
          title: "Rollback test card",
          body: "NEW version body that MUST be rolled back.",
          lastConfirmedAt: todayIso,
        }),
      );

      let hookFired = false;
      const failedRun = await runIngestion({
        cardsDir: tmp1,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
        beforeCommitHook: async (tx, cardId) => {
          hookFired = true;
          const midChunks = await tx.chunk.count({ where: { cardId } });
          const midCard = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
          logRollback(`[MID-TRANSACTION BEFORE THROW]`);
          logRollback(`  Inside tx card body: ${midCard.content}`);
          logRollback(`  Inside tx chunk count: ${midChunks}`);
          throw new Error("FORCED_MID_TRANSACTION_FAILURE");
        },
      });

      assert.equal(hookFired, true);
      assert.equal(failedRun.status, RunStatus.FAILED);
      assert.equal(failedRun.cardsChanged, 0);
      assert.ok(failedRun.error?.includes("FORCED_MID_TRANSACTION_FAILURE"));

      const afterCard = await prisma.card.findUniqueOrThrow({
        where: { id: "ST-T1" },
        include: { chunks: true },
      });
      assert.equal(afterCard.contentHash, beforeCard.contentHash);
      assert.equal(afterCard.content, beforeCard.content);
      assert.equal(
        formatIsoDateOnly(afterCard.lastConfirmedAt),
        formatIsoDateOnly(beforeCard.lastConfirmedAt),
      );
      assert.equal(afterCard.chunks.length, 1);
      assert.equal(afterCard.chunks[0].id, beforeChunk.id);
      assert.equal(afterCard.chunks[0].text, beforeChunk.text);

      logRollback("");
      logRollback(`[AFTER ROLLBACK]`);
      logRollback(`  Failed Run ID: ${failedRun.runId} (status=${failedRun.status})`);
      logRollback(`  Error: ${failedRun.error}`);
      logRollback(`  Card contentHash unchanged: ${afterCard.contentHash === beforeCard.contentHash}`);
      logRollback(`  Card body preserved: ${afterCard.content}`);
      logRollback(`  Card lastConfirmedAt preserved: ${formatIsoDateOnly(afterCard.lastConfirmedAt)}`);
      logRollback(`  Chunk ID preserved: ${afterCard.chunks[0].id === beforeChunk.id} (${afterCard.chunks[0].id})`);
      logRollback(`  Chunk count: ${afterCard.chunks.length}`);
      logRollback(`  RESULT: PASS`);
    } finally {
      rmSync(tmp1, { recursive: true, force: true });
    }

    mkdirSync(path.resolve("evidence"), { recursive: true });
    writeFileSync(
      path.resolve("evidence/03-atomic-rollback.txt"),
      rollbackLog.join("\n") + "\n",
      "utf8",
    );

    // =========================================================================
    // 2. FR-08 Safe Removal Guard Tests
    // =========================================================================
    await resetTestTables(prisma);
    const tmp2 = mkdtempSync(path.join(os.tmpdir(), "st-removal-"));
    const emptyDir = mkdtempSync(path.join(os.tmpdir(), "st-empty-"));
    try {
      for (let i = 1; i <= 5; i += 1) {
        writeFileSync(
          path.join(tmp2, `0${i}-card.md`),
          cardMarkdown({
            id: `ST-R${i}`,
            title: `Removal test card ${i}`,
            body: `Body for removal test card ${i}.`,
          }),
        );
      }
      const seeded = await runIngestion({
        cardsDir: tmp2,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(seeded.status, RunStatus.SUCCESS);
      assert.equal(seeded.chunksWritten, 5);

      // Attach a CardConfirmation history row to ST-R1 to verify history is preserved on removal.
      const user = await prisma.user.create({
        data: {
          email: "tester@cooperative.example",
          passwordHash: "synthetic-test-hash",
          role: Role.ADMIN,
          adultDeclared: true,
        },
      });
      const r1 = await prisma.card.findUniqueOrThrow({ where: { id: "ST-R1" } });
      await prisma.cardConfirmation.create({
        data: { cardId: "ST-R1", userId: user.id, contentHash: r1.contentHash },
      });

      // 2a. Zero readable cards -> aborts, FAILED, zero removals
      const zeroRun = await runIngestion({
        cardsDir: emptyDir,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
        allowRemoval: true,
      });
      assert.equal(zeroRun.status, RunStatus.FAILED);
      assert.equal(await prisma.chunk.count(), 5);
      assert.equal(
        await prisma.card.count({ where: { status: CardStatus.APPROVED } }),
        5,
      );

      // 2b. Removing 4 cards (>3) without --allow-removal -> aborts, FAILED, nothing removed
      for (let i = 1; i <= 4; i += 1) {
        rmSync(path.join(tmp2, `0${i}-card.md`));
      }
      const blocked = await runIngestion({
        cardsDir: tmp2,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
        allowRemoval: false,
      });
      assert.equal(blocked.status, RunStatus.FAILED);
      assert.ok(blocked.error?.includes("--allow-removal"));
      assert.equal(blocked.cardsRemoved, 0);
      assert.equal(await prisma.chunk.count(), 5);
      assert.equal(
        await prisma.card.count({ where: { status: CardStatus.APPROVED } }),
        5,
      );

      // 2c. Removing 4 cards WITH --allow-removal -> deletes chunks, sets ON_HOLD, keeps history
      const allowed = await runIngestion({
        cardsDir: tmp2,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
        allowRemoval: true,
      });
      assert.equal(allowed.status, RunStatus.SUCCESS);
      assert.equal(allowed.cardsRemoved, 4);
      assert.equal(allowed.chunksDeleted, 4);
      assert.equal(await prisma.chunk.count(), 1);
      assert.equal(
        await prisma.card.count({ where: { status: CardStatus.ON_HOLD } }),
        4,
      );
      assert.equal(await prisma.cardConfirmation.count({ where: { cardId: "ST-R1" } }), 1);

      // 2d. Unapproved card (<=3) without --allow-removal -> removes chunk, sets ON_HOLD
      writeFileSync(
        path.join(tmp2, "05-card.md"),
        cardMarkdown({
          id: "ST-R5",
          title: "Removal test card 5",
          body: "Body for removal test card 5.",
          status: "on_hold",
        }),
      );
      const holdOne = await runIngestion({
        cardsDir: tmp2,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
        allowRemoval: false,
      });
      assert.equal(holdOne.status, RunStatus.SUCCESS);
      assert.equal(holdOne.cardsRemoved, 1);
      assert.equal(await prisma.chunk.count(), 0);
      const r5 = await prisma.card.findUniqueOrThrow({ where: { id: "ST-R5" } });
      assert.equal(r5.status, CardStatus.ON_HOLD);

      console.log("FR-08 Removal Guard Tests: PASS");
    } finally {
      rmSync(tmp2, { recursive: true, force: true });
      rmSync(emptyDir, { recursive: true, force: true });
    }

    // =========================================================================
    // 3. FR-12 Date Rule & FR-11 Idempotency Tests
    // =========================================================================
    await resetTestTables(prisma);
    const tmp3 = mkdtempSync(path.join(os.tmpdir(), "st-dates-"));
    try {
      // Pure helper check: next review date = confirmation + interval.
      assert.equal(computeNextReviewDate("2026-12-30", 30), "2027-01-29");
      assert.equal(computeNextReviewDate("2026-12-30", 120), "2027-04-29");

      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Initial confirmed body.",
          lastConfirmedAt: "2026-12-28",
        }),
      );
      fake.resetCalls();
      const dInit = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dInit.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 1);

      // 3a. FR-11 idempotency: second run -> 0 calls, 0 writes
      fake.resetCalls();
      const dIdem = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dIdem.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 0);
      assert.equal(dIdem.embeddingCalls, 0);
      assert.equal(dIdem.cardsChanged, 0);
      assert.equal(dIdem.cardsUnchanged, 1);
      assert.equal(dIdem.cardsMetadataSynced, 0);
      assert.equal(dIdem.chunksWritten, 0);

      // 3b. Unchanged + OLDER file date -> keeps DB date (2026-12-28), 0 calls, 0 writes
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Initial confirmed body.",
          lastConfirmedAt: "2026-12-25",
        }),
      );
      fake.resetCalls();
      const dOlder = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dOlder.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 0);
      assert.equal(dOlder.cardsMetadataSynced, 0);
      const afterOlder = await prisma.card.findUniqueOrThrow({ where: { id: "ST-D1" } });
      assert.equal(formatIsoDateOnly(afterOlder.lastConfirmedAt), "2026-12-28");

      // 3c. Unchanged + NEWER file date -> advances DB date to 2026-12-29, 0 embedding calls
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Initial confirmed body.",
          lastConfirmedAt: "2026-12-29",
        }),
      );
      fake.resetCalls();
      const dNewer = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dNewer.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 0);
      assert.equal(dNewer.cardsMetadataSynced, 1);
      const afterNewer = await prisma.card.findUniqueOrThrow({ where: { id: "ST-D1" } });
      assert.equal(formatIsoDateOnly(afterNewer.lastConfirmedAt), "2026-12-29");

      // 3d. Changed content with stale file date (2026-12-29 == DB, < today 2026-12-31) -> REJECTED
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Updated body WITHOUT bumping date.",
          lastConfirmedAt: "2026-12-29",
        }),
      );
      fake.resetCalls();
      const dReject = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dReject.status, RunStatus.FAILED);
      assert.equal(fake.getCalls(), 0);
      assert.ok(dReject.error?.includes("last_confirmed_at"));
      const afterReject = await prisma.card.findUniqueOrThrow({ where: { id: "ST-D1" } });
      assert.equal(afterReject.content, "Initial confirmed body.");

      // 3e. Changed content with newer file date (2026-12-30 > DB 2026-12-29) -> ACCEPTED
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Updated body with newer date 2026-12-30.",
          lastConfirmedAt: "2026-12-30",
        }),
      );
      fake.resetCalls();
      const dAcceptNewer = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dAcceptNewer.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 1);
      const afterAcceptNewer = await prisma.card.findUniqueOrThrow({ where: { id: "ST-D1" } });
      assert.equal(formatIsoDateOnly(afterAcceptNewer.lastConfirmedAt), "2026-12-30");

      // 3f. Changed content with file date === today (2026-12-31) -> ACCEPTED
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Updated body confirmed today 2026-12-31.",
          lastConfirmedAt: todayIso,
        }),
      );
      fake.resetCalls();
      const dAcceptToday = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dAcceptToday.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 1);

      // 3g. Changed again SAME DAY with file date === today (even though DB === today) -> ACCEPTED
      writeFileSync(
        path.join(tmp3, "01-date.md"),
        cardMarkdown({
          id: "ST-D1",
          title: "Date rule test card",
          body: "Second same-day edit confirmed today 2026-12-31.",
          lastConfirmedAt: todayIso,
        }),
      );
      fake.resetCalls();
      const dAcceptSameDay = await runIngestion({
        cardsDir: tmp3,
        dbClient: prisma,
        embedFn: fake.embedFn,
        todayIso,
      });
      assert.equal(dAcceptSameDay.status, RunStatus.SUCCESS);
      assert.equal(fake.getCalls(), 1);

      console.log("FR-11 Idempotency & FR-12 Date Rule Tests: PASS");
    } finally {
      rmSync(tmp3, { recursive: true, force: true });
    }

    await resetTestTables(prisma);
    console.log("ALL INGESTION GUARD TESTS PASSED (rollback saved to evidence/03-atomic-rollback.txt).");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Test failed:", message);
  process.exitCode = 1;
});
