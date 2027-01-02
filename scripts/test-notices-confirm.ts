import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CardStatus, PrismaClient, Role } from "@prisma/client";
import { confirmCardByHash } from "../src/lib/cards/confirm";
import {
  EXPECTED_EMBEDDING_DIMENSIONS,
  toPgVectorLiteral,
} from "../src/lib/embeddings/gemini";
import { sendDueReviewNotices } from "../src/lib/ingest/notices";
import type { ReviewNoticeEmailParams } from "../src/lib/mail/mailer";
import { retrieveChunks } from "../src/lib/retrieval/search";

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
      `Refusing to run notice/confirm tests against "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

function unitVector(dimIndex = 0): number[] {
  const v = new Array<number>(EXPECTED_EMBEDDING_DIMENSIONS).fill(0);
  v[dimIndex] = 1;
  return v;
}

async function cleanup(prisma: PrismaClient) {
  await prisma.cardConfirmation.deleteMany();
  await prisma.reviewNotice.deleteMany();
  await prisma.chunk.deleteMany();
  await prisma.card.deleteMany();
  await prisma.user.deleteMany();
}

async function main() {
  const testUrl = deriveTestDbUrl();
  const dbName = assertTestDatabase(testUrl);
  const prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });
  const todayIso = "2027-01-02";

  try {
    await cleanup(prisma);
    console.log(`Running FR-14 notice & FR-15 confirmation tests on ${dbName}...`);

    const admin = await prisma.user.create({
      data: {
        email: "admin@cooperative.example",
        passwordHash: "synthetic-test-hash",
        role: Role.ADMIN,
        adultDeclared: true,
      },
    });

    // CURRENT card (confirmed 2026-12-30, 30/7 -> nextReview 2027-01-29)
    await prisma.card.create({
      data: {
        id: "ST-CUR",
        title: "Current card",
        category: "test",
        status: CardStatus.APPROVED,
        owner: "Michael",
        source: "Test",
        content: "Current body.",
        sampleQuestions: ["q1?", "q2?", "q3?"],
        contentHash: "hash-current-123",
        reviewIntervalDays: 30,
        graceDays: 7,
        createdAt: new Date("2026-12-29T00:00:00.000Z"),
        lastConfirmedAt: new Date("2026-12-30T00:00:00.000Z"),
        lastIngestedAt: new Date(),
      },
    });

    // DUE card (confirmed 2026-12-01, 30/7 -> nextReview 2026-12-31, quarantine 2027-01-08)
    await prisma.card.create({
      data: {
        id: "ST-DUE",
        title: "Due card",
        category: "test",
        status: CardStatus.APPROVED,
        owner: "Michael",
        source: "Test",
        content: "Due body.",
        sampleQuestions: ["q1?", "q2?", "q3?"],
        contentHash: "hash-due-456",
        reviewIntervalDays: 30,
        graceDays: 7,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        lastConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
        lastIngestedAt: new Date(),
      },
    });

    // 1. FR-14: first run sends only for ST-DUE (not ST-CUR), naming Michael & OWNER_EMAIL
    const sent: ReviewNoticeEmailParams[] = [];
    const run1 = await sendDueReviewNotices({
      client: prisma,
      todayIso,
      ownerEmail: "owner-test@cooperative.example",
      sendEmail: async (payload) => {
        sent.push(payload);
      },
    });
    assert.equal(run1.checked, 2);
    assert.equal(run1.eligible, 1);
    assert.equal(run1.sent, 1);
    assert.equal(run1.failed, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "owner-test@cooperative.example");
    assert.equal(sent[0].ownerName, "Michael");
    assert.equal(sent[0].cardId, "ST-DUE");
    assert.equal(sent[0].lastConfirmedAt, "2026-12-01");
    assert.equal(sent[0].nextReviewOn, "2026-12-31");
    assert.equal(sent[0].quarantineStartsOn, "2027-01-08");
    assert.equal(sent[0].state, "DUE");

    // 2. FR-14 dedup: second run sends 0 duplicate notices
    const run2 = await sendDueReviewNotices({
      client: prisma,
      todayIso,
      ownerEmail: "owner-test@cooperative.example",
      sendEmail: async (payload) => {
        sent.push(payload);
      },
    });
    assert.equal(run2.sent, 0);
    assert.equal(run2.alreadySent, 1);
    assert.equal(sent.length, 1);

    // 3. FR-14 failure retry: create a QUARANTINED card, fail send #1, succeed send #2
    await prisma.card.create({
      data: {
        id: "ST-RETRY",
        title: "Retry card",
        category: "test",
        status: CardStatus.APPROVED,
        owner: "Michael",
        source: "Test",
        content: "Retry body.",
        sampleQuestions: ["q1?", "q2?", "q3?"],
        contentHash: "hash-retry-789",
        reviewIntervalDays: 30,
        graceDays: 7,
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        lastConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
        lastIngestedAt: new Date(),
      },
    });
    await prisma.$executeRaw`
      INSERT INTO "Chunk" ("id", "cardId", "position", "text", "embeddingModel", "embedding")
      VALUES (${randomUUID()}, 'ST-RETRY', 0, 'Retry card\nRetry body.', 'gemini-embedding-001', ${toPgVectorLiteral(unitVector(0))}::vector)
    `;

    const failRun = await sendDueReviewNotices({
      client: prisma,
      todayIso,
      ownerEmail: "owner-test@cooperative.example",
      sendEmail: async () => {
        throw new Error("Simulated SMTP failure");
      },
    });
    assert.equal(failRun.failed, 1);
    assert.equal(failRun.sent, 0);
    const unsentRow = await prisma.reviewNotice.findFirstOrThrow({
      where: { cardId: "ST-RETRY" },
    });
    assert.equal(unsentRow.sentAt, null);

    const retryRun = await sendDueReviewNotices({
      client: prisma,
      todayIso,
      ownerEmail: "owner-test@cooperative.example",
      sendEmail: async (payload) => {
        sent.push(payload);
      },
    });
    assert.equal(retryRun.sent, 1);
    assert.equal(retryRun.failed, 0);
    const sentRow = await prisma.reviewNotice.findFirstOrThrow({
      where: { cardId: "ST-RETRY" },
    });
    assert.ok(sentRow.sentAt !== null);
    console.log("FR-14 owner notice dedup, Michael/OWNER_EMAIL & retry tests: PASS");

    // 4. FR-15 confirmation: 404 missing, 409 mismatch, 200 match recovers quarantined card with 0 chunk writes
    const missingRes = await confirmCardByHash({
      cardId: "ST-MISSING",
      userId: admin.id,
      contentHash: "anything",
      client: prisma,
      todayIso,
    });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.status, 404);

    const mismatchRes = await confirmCardByHash({
      cardId: "ST-RETRY",
      userId: admin.id,
      contentHash: "wrong-hash",
      client: prisma,
      todayIso,
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.status, 409);
    assert.equal(await prisma.cardConfirmation.count({ where: { cardId: "ST-RETRY" } }), 0);

    const chunkBefore = await prisma.chunk.findFirstOrThrow({ where: { cardId: "ST-RETRY" } });
    const okRes = await confirmCardByHash({
      cardId: "ST-RETRY",
      userId: admin.id,
      contentHash: "hash-retry-789",
      client: prisma,
      todayIso,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.lastConfirmedAt, todayIso);
    assert.equal(okRes.state, "CURRENT");

    const confRow = await prisma.cardConfirmation.findFirstOrThrow({ where: { cardId: "ST-RETRY" } });
    assert.equal(confRow.userId, admin.id);
    assert.equal(confRow.contentHash, "hash-retry-789");

    // Chunk untouched (zero re-embedding / zero chunk rewrite).
    const chunkAfter = await prisma.chunk.findFirstOrThrow({ where: { cardId: "ST-RETRY" } });
    assert.equal(chunkAfter.id, chunkBefore.id);

    // Live retrieval now treats ST-RETRY as non-quarantined immediately.
    const retrieved = await retrieveChunks({
      vector: unitVector(0),
      threshold: 0.33,
      topK: 3,
      embeddingModel: "gemini-embedding-001",
      client: prisma,
    });
    assert.equal(retrieved[0].cardId, "ST-RETRY");
    assert.equal(retrieved[0].quarantined, false);
    console.log("FR-15 hash mismatch 409, confirmation audit & immediate recovery tests: PASS");

    await cleanup(prisma);
    console.log("ALL FR-14 & FR-15 TESTS PASSED.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Test failed:", message);
  process.exitCode = 1;
});
