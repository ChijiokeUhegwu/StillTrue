import assert from "node:assert/strict";
import { CardStatus, Prisma, PrismaClient, Role, RunStatus } from "@prisma/client";
import { requireRole } from "../src/lib/auth/guards";
import { SESSION_COOKIE_NAME, createSession } from "../src/lib/auth/session";
import { getDashboardData } from "../src/lib/dashboard/data";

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
      `Refusing to run dashboard tests against "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

async function cleanup(prisma: PrismaClient) {
  await prisma.reviewNotice.deleteMany();
  await prisma.ingestionRun.deleteMany();
  await prisma.session.deleteMany();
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
    console.log(`Running FR-19 & FR-20 dashboard tests on ${dbName}...`);

    // 1. Seed 3 cards across CURRENT, DUE, QUARANTINED + 1 unsent notice + 3 runs (last one FAILED)
    await prisma.card.createMany({
      data: [
        {
          id: "ST-CUR",
          title: "Current card",
          category: "test",
          status: CardStatus.APPROVED,
          owner: "Michael",
          source: "Test",
          content: "Body",
          sampleQuestions: ["q1?", "q2?", "q3?"],
          contentHash: "h1",
          reviewIntervalDays: 30,
          graceDays: 7,
          createdAt: new Date("2026-12-30T00:00:00.000Z"),
          lastConfirmedAt: new Date("2026-12-30T00:00:00.000Z"),
          lastIngestedAt: new Date("2026-12-31T10:00:00.000Z"),
        },
        {
          id: "ST-DUE",
          title: "Due card",
          category: "test",
          status: CardStatus.APPROVED,
          owner: "Michael",
          source: "Test",
          content: "Body",
          sampleQuestions: ["q1?", "q2?", "q3?"],
          contentHash: "h2",
          reviewIntervalDays: 30,
          graceDays: 7,
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          lastConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
          lastIngestedAt: new Date("2026-12-31T10:00:00.000Z"),
        },
        {
          id: "ST-Q",
          title: "Quarantined card",
          category: "test",
          status: CardStatus.APPROVED,
          owner: "Michael",
          source: "Test",
          content: "Body",
          sampleQuestions: ["q1?", "q2?", "q3?"],
          contentHash: "h3",
          reviewIntervalDays: 30,
          graceDays: 7,
          createdAt: new Date("2026-11-01T00:00:00.000Z"),
          lastConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
          lastIngestedAt: new Date("2026-12-31T10:00:00.000Z"),
        },
      ],
    });

    await prisma.reviewNotice.create({
      data: {
        cardId: "ST-Q",
        reviewOn: new Date("2026-12-01T00:00:00.000Z"),
        sentAt: null,
      },
    });

    await prisma.ingestionRun.create({
      data: {
        status: RunStatus.SUCCESS,
        startedAt: new Date("2027-01-01T05:00:00.000Z"),
        finishedAt: new Date("2027-01-01T05:00:30.000Z"),
        cardsChecked: 3,
        cardsChanged: 3,
        chunksWritten: 3,
        embeddingCalls: 33,
        tokens: 2600,
        costUsd: new Prisma.Decimal("0.00039000"),
      },
    });
    await prisma.ingestionRun.create({
      data: {
        status: RunStatus.FAILED,
        startedAt: new Date("2027-01-02T05:00:00.000Z"),
        finishedAt: new Date("2027-01-02T05:00:05.000Z"),
        cardsChecked: 3,
        cardsChanged: 0,
        embeddingCalls: 1,
        tokens: 80,
        costUsd: new Prisma.Decimal("0.00001200"),
        error: "Simulated failure",
      },
    });

    const data = await getDashboardData({ client: prisma, todayIso });

    // FR-19 ordering: QUARANTINED -> DUE -> CURRENT
    assert.deepEqual(
      data.cards.map((c) => c.id),
      ["ST-Q", "ST-DUE", "ST-CUR"],
    );
    assert.deepEqual(
      data.cards.map((c) => c.state),
      ["QUARANTINED", "DUE", "CURRENT"],
    );
    assert.equal(data.counts.quarantined, 1);
    assert.equal(data.counts.due, 1);
    assert.equal(data.counts.current, 1);
    assert.equal(data.counts.unsentNotices, 1);

    // FR-20 cost totals & last successful run
    assert.equal(data.cost.totalEmbeddingCalls, 34);
    assert.equal(data.cost.lastRunCalls, 1);
    assert.equal(data.cost.lastRunCostUsd, "0.00001200");
    assert.equal(data.cost.totalCostUsd, "0.00040200");
    assert.equal(data.cost.costLabel, "estimated list price");
    assert.equal(data.cost.lastSuccessfulRunAt, "2027-01-01T05:00:30.000Z");
    console.log("FR-19 ordering & FR-20 cost summary checks: PASS");

    // 2. RBAC verification: MEMBER blocked, VIEWER dashboard only, ADMIN full access
    const mkUser = (email: string, role: Role) =>
      prisma.user.create({
        data: {
          email,
          passwordHash: "synthetic-test-hash",
          role,
          adultDeclared: true,
        },
      });
    const member = await mkUser("m@cooperative.example", Role.MEMBER);
    const viewer = await mkUser("v@cooperative.example", Role.VIEWER);
    const admin = await mkUser("a@cooperative.example", Role.ADMIN);

    const sM = await createSession(member.id, prisma);
    const sV = await createSession(viewer.id, prisma);
    const sA = await createSession(admin.id, prisma);

    const req = (token: string) =>
      new Request("http://localhost:3000/dashboard", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      });

    // Dashboard access: VIEWER & ADMIN yes; MEMBER no (403)
    assert.equal((await requireRole(req(sM.token), [Role.VIEWER, Role.ADMIN], prisma)).ok, false);
    assert.equal((await requireRole(req(sV.token), [Role.VIEWER, Role.ADMIN], prisma)).ok, true);
    assert.equal((await requireRole(req(sA.token), [Role.VIEWER, Role.ADMIN], prisma)).ok, true);

    // Admin confirm & question logs: ADMIN only; VIEWER & MEMBER no (403)
    assert.equal((await requireRole(req(sM.token), [Role.ADMIN], prisma)).ok, false);
    assert.equal((await requireRole(req(sV.token), [Role.ADMIN], prisma)).ok, false);
    assert.equal((await requireRole(req(sA.token), [Role.ADMIN], prisma)).ok, true);

    console.log("RBAC access matrix (MEMBER / VIEWER / ADMIN): PASS");
    await cleanup(prisma);
    console.log("ALL FR-19 & FR-20 DASHBOARD TESTS PASSED.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Test failed:", message);
  process.exitCode = 1;
});
