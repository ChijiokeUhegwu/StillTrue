import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CardStatus, Outcome, PrismaClient, Role } from "@prisma/client";
import { NO_INFO_MESSAGE, STALE_MESSAGE } from "../src/lib/ask/generate";
import { answerQuestion } from "../src/lib/ask/service";
import {
  addDaysIso,
  computeReviewState,
} from "../src/lib/cards/review-state";
import { getLagosTodayIso } from "../src/lib/cards/validator";
import {
  EXPECTED_EMBEDDING_DIMENSIONS,
  toPgVectorLiteral,
} from "../src/lib/embeddings/gemini";
import { evaluateRetrievalGate, retrieveChunks } from "../src/lib/retrieval/search";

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
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to run quarantine tests against "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

function unitVector(dimIndex: number): number[] {
  const v = new Array<number>(EXPECTED_EMBEDDING_DIMENSIONS).fill(0);
  v[dimIndex] = 1;
  return v;
}

function almostUnitVector(primary: number, secondary: number, angleRad: number): number[] {
  const v = new Array<number>(EXPECTED_EMBEDDING_DIMENSIONS).fill(0);
  v[primary] = Math.cos(angleRad);
  v[secondary] = Math.sin(angleRad);
  return v;
}

async function cleanup(prisma: PrismaClient) {
  await prisma.questionLog.deleteMany();
  await prisma.chunk.deleteMany();
  await prisma.card.deleteMany();
  await prisma.user.deleteMany();
}

async function main() {
  // 1. Pure boundary tests for all 3 PRD section 9 interval/grace tiers
  const tiers: Array<{ label: string; interval: number; grace: number }> = [
    { label: "30/7", interval: 30, grace: 7 },
    { label: "90/14", interval: 90, grace: 14 },
    { label: "120/30 (ST-01, ST-04, ST-22)", interval: 120, grace: 30 },
  ];

  const baseConfirmed = "2026-10-01";
  for (const tier of tiers) {
    const nextReview = addDaysIso(baseConfirmed, tier.interval);
    const lastGraceDay = addDaysIso(nextReview, tier.grace);
    const firstQuarantineDay = addDaysIso(lastGraceDay, 1);

    const beforeDue = computeReviewState(
      { lastConfirmedAt: baseConfirmed, reviewIntervalDays: tier.interval, graceDays: tier.grace },
      addDaysIso(nextReview, -1),
    );
    assert.equal(beforeDue.state, "CURRENT");
    assert.equal(beforeDue.canAnswer, true);

    const onReviewDay = computeReviewState(
      { lastConfirmedAt: baseConfirmed, reviewIntervalDays: tier.interval, graceDays: tier.grace },
      nextReview,
    );
    assert.equal(onReviewDay.state, "CURRENT");
    assert.equal(onReviewDay.canAnswer, true);

    const firstDueDay = computeReviewState(
      { lastConfirmedAt: baseConfirmed, reviewIntervalDays: tier.interval, graceDays: tier.grace },
      addDaysIso(nextReview, 1),
    );
    assert.equal(firstDueDay.state, "DUE");
    assert.equal(firstDueDay.canAnswer, true);

    const onLastGraceDay = computeReviewState(
      { lastConfirmedAt: baseConfirmed, reviewIntervalDays: tier.interval, graceDays: tier.grace },
      lastGraceDay,
    );
    assert.equal(onLastGraceDay.state, "DUE");
    assert.equal(onLastGraceDay.canAnswer, true);

    const onQuarantineDay = computeReviewState(
      { lastConfirmedAt: baseConfirmed, reviewIntervalDays: tier.interval, graceDays: tier.grace },
      firstQuarantineDay,
    );
    assert.equal(onQuarantineDay.state, "QUARANTINED");
    assert.equal(onQuarantineDay.canAnswer, false);

    console.log(
      `Tier ${tier.label}: nextReview=${nextReview}, lastGrace=${lastGraceDay} (DUE), firstQuarantine=${firstQuarantineDay} (QUARANTINED) — PASS`,
    );
  }

  // 2. Africa/Lagos midnight boundary test (UTC+1)
  // 2027-01-01T23:30:00Z is still 2027-01-01 in UTC, but 2027-01-02 in Africa/Lagos.
  const lagosDate = getLagosTodayIso(new Date("2027-01-01T23:30:00.000Z"));
  assert.equal(lagosDate, "2027-01-02");
  const lagosRollover = computeReviewState(
    {
      lastConfirmedAt: addDaysIso("2027-01-01", -(30 + 7)), // lastGraceDay = 2027-01-01
      reviewIntervalDays: 30,
      graceDays: 7,
    },
    lagosDate,
  );
  assert.equal(lagosRollover.quarantineOn, "2027-01-01");
  assert.equal(lagosRollover.state, "QUARANTINED");
  assert.equal(lagosRollover.canAnswer, false);

  const utcStillDue = computeReviewState(
    {
      lastConfirmedAt: addDaysIso("2027-01-01", -(30 + 7)),
      reviewIntervalDays: 30,
      graceDays: 7,
    },
    "2027-01-01",
  );
  assert.equal(utcStillDue.state, "DUE");
  console.log("Africa/Lagos UTC+1 midnight rollover boundary test: PASS");

  // 3. Live PostgreSQL query-time quarantine & retrieval gate tests on stilltrue_test
  const testUrl = deriveTestDbUrl();
  const dbName = assertTestDatabase(testUrl);
  const prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });

  try {
    await cleanup(prisma);
    const [{ today_lagos }] = await prisma.$queryRaw<Array<{ today_lagos: string }>>`
      SELECT (now() AT TIME ZONE 'Africa/Lagos')::date::text AS today_lagos
    `;
    console.log(`Testing live Postgres query-time quarantine on ${dbName} (Africa/Lagos today=${today_lagos})...`);

    const user = await prisma.user.create({
      data: {
        email: "member@cooperative.example",
        passwordHash: "synthetic-test-hash",
        role: Role.MEMBER,
        adultDeclared: true,
      },
    });

    const insertCardWithChunk = async (
      id: string,
      title: string,
      confirmedIso: string,
      intervalDays: number,
      graceDays: number,
      vec: number[],
    ) => {
      await prisma.card.create({
        data: {
          id,
          title,
          category: "test",
          status: CardStatus.APPROVED,
          owner: "Michael",
          source: "Test fixture",
          content: `${title} body with value 100.`,
          sampleQuestions: ["q1?", "q2?", "q3?"],
          contentHash: `hash-${id}`,
          reviewIntervalDays: intervalDays,
          graceDays,
          createdAt: new Date(`${confirmedIso}T00:00:00.000Z`),
          lastConfirmedAt: new Date(`${confirmedIso}T00:00:00.000Z`),
          lastIngestedAt: new Date(),
        },
      });
      await prisma.$executeRaw`
        INSERT INTO "Chunk" ("id", "cardId", "position", "text", "embeddingModel", "embedding")
        VALUES (${randomUUID()}, ${id}, 0, ${`${title}\n${title} body with value 100.`}, 'gemini-embedding-001', ${toPgVectorLiteral(vec)}::vector)
      `;
    };

    // Test every tier in live Postgres: last day of grace (false) vs 1 day past grace (true).
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      const graceConfirmed = addDaysIso(today_lagos, -(tier.interval + tier.grace));
      const staleConfirmed = addDaysIso(today_lagos, -(tier.interval + tier.grace + 1));

      const dueId = `ST-DUE-${tier.interval}`;
      const qId = `ST-Q-${tier.interval}`;
      await insertCardWithChunk(dueId, `Due ${tier.label}`, graceConfirmed, tier.interval, tier.grace, unitVector(i * 2));
      await insertCardWithChunk(qId, `Quarantined ${tier.label}`, staleConfirmed, tier.interval, tier.grace, unitVector(i * 2 + 1));

      const dueRows = await retrieveChunks({
        vector: unitVector(i * 2),
        threshold: 0.33,
        topK: 3,
        embeddingModel: "gemini-embedding-001",
        client: prisma,
      });
      assert.equal(dueRows.length, 1);
      assert.equal(dueRows[0].cardId, dueId);
      assert.equal(dueRows[0].quarantined, false, `${tier.label} last day of grace must NOT be quarantined`);

      const qRows = await retrieveChunks({
        vector: unitVector(i * 2 + 1),
        threshold: 0.33,
        topK: 3,
        embeddingModel: "gemini-embedding-001",
        client: prisma,
      });
      assert.equal(qRows.length, 1);
      assert.equal(qRows[0].cardId, qId);
      assert.equal(qRows[0].quarantined, true, `${tier.label} day after grace MUST be quarantined`);

      // answerQuestion returns STALE_MESSAGE for quarantined best match.
      const ans = await answerQuestion({
        userId: user.id,
        rawQuestion: `Check tier ${tier.label} stale?`,
        client: prisma,
        threshold: 0.33,
        topK: 3,
        embeddingModel: "gemini-embedding-001",
        embedFn: async () => ({
          vector: unitVector(i * 2 + 1),
          dimensions: EXPECTED_EMBEDDING_DIMENSIONS,
          originalNorm: 1,
          normalizedNorm: 1,
          tokens: 5,
          tokensEstimated: true,
          model: "gemini-embedding-001",
        }),
        generateFn: async () => {
          throw new Error("Generation must NOT run for quarantined best match.");
        },
      });
      assert.equal(ans.ok, true);
      assert.equal(ans.payload.outcome, Outcome.STALE);
      assert.equal(ans.payload.answer, STALE_MESSAGE);
    }
    console.log("Live Postgres boundary dates across 30/7, 90/14, 120/30: PASS");

    // 4. Retrieval gate ordering: quarantined best match vs fresh best match with quarantined #2
    await cleanup(prisma);
    const freshUser = await prisma.user.create({
      data: {
        email: "member2@cooperative.example",
        passwordHash: "synthetic-test-hash",
        role: Role.MEMBER,
        adultDeclared: true,
      },
    });
    const staleDate = addDaysIso(today_lagos, -38); // 30/7 -> 1 day past grace
    await insertCardWithChunk("ST-BEST-Q", "Best Quarantined", staleDate, 30, 7, unitVector(0));
    await insertCardWithChunk("ST-SECOND-F", "Second Fresh", today_lagos, 30, 7, almostUnitVector(0, 1, 0.25));

    // Query aligned with dim 0 -> ST-BEST-Q is #1 (quarantined), ST-SECOND-F is #2 (fresh).
    const qFirstRows = await retrieveChunks({
      vector: unitVector(0),
      threshold: 0.33,
      topK: 3,
      embeddingModel: "gemini-embedding-001",
      client: prisma,
    });
    assert.equal(qFirstRows.length, 2);
    assert.equal(qFirstRows[0].cardId, "ST-BEST-Q");
    assert.equal(qFirstRows[0].quarantined, true);
    assert.equal(qFirstRows[1].cardId, "ST-SECOND-F");
    assert.equal(qFirstRows[1].quarantined, false);
    assert.equal(evaluateRetrievalGate(qFirstRows).status, "stale");

    // Query aligned with ST-SECOND-F -> ST-SECOND-F is #1 (fresh), ST-BEST-Q is #2 (quarantined, stripped!).
    const fFirstRows = await retrieveChunks({
      vector: almostUnitVector(0, 1, 0.25),
      threshold: 0.33,
      topK: 3,
      embeddingModel: "gemini-embedding-001",
      client: prisma,
    });
    assert.equal(fFirstRows.length, 2);
    assert.equal(fFirstRows[0].cardId, "ST-SECOND-F");
    assert.equal(fFirstRows[0].quarantined, false);
    assert.equal(fFirstRows[1].cardId, "ST-BEST-Q");
    assert.equal(fFirstRows[1].quarantined, true);
    const gateOk = evaluateRetrievalGate(fFirstRows);
    assert.equal(gateOk.status, "ok");
    assert.deepEqual(gateOk.chunks.map((c) => c.cardId), ["ST-SECOND-F"]);

    // Confirming ST-BEST-Q (updating lastConfirmedAt to today, ZERO re-embedding) recovers immediately!
    await prisma.card.update({
      where: { id: "ST-BEST-Q" },
      data: { lastConfirmedAt: new Date(`${today_lagos}T00:00:00.000Z`) },
    });
    const recoveredRows = await retrieveChunks({
      vector: unitVector(0),
      threshold: 0.33,
      topK: 3,
      embeddingModel: "gemini-embedding-001",
      client: prisma,
    });
    assert.equal(recoveredRows[0].cardId, "ST-BEST-Q");
    assert.equal(recoveredRows[0].quarantined, false);

    // Unrelated query -> NO_ANSWER fixed message.
    const missAns = await answerQuestion({
      userId: freshUser.id,
      rawQuestion: "Unrelated question far away?",
      client: prisma,
      threshold: 0.33,
      topK: 3,
      embeddingModel: "gemini-embedding-001",
      embedFn: async () => ({
        vector: unitVector(5),
        dimensions: EXPECTED_EMBEDDING_DIMENSIONS,
        originalNorm: 1,
        normalizedNorm: 1,
        tokens: 5,
        tokensEstimated: true,
        model: "gemini-embedding-001",
      }),
      generateFn: async () => {
        throw new Error("Should not generate on no_match");
      },
    });
    assert.equal(missAns.ok, true);
    assert.equal(missAns.payload.outcome, Outcome.NO_ANSWER);
    assert.equal(missAns.payload.answer, NO_INFO_MESSAGE);

    console.log("Retrieval gate ordering & immediate recovery on confirmation: PASS");
    await cleanup(prisma);
    console.log("ALL FR-13 QUARANTINE & BOUNDARY-DATE TESTS PASSED.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Test failed:", message);
  process.exitCode = 1;
});
