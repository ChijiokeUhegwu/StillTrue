import assert from "node:assert/strict";
import { PrismaClient, Role } from "@prisma/client";
import { assertValidOrigin, requireRole } from "../src/lib/auth/guards";
import {
  LOGIN_FAILURE_MESSAGE,
  hashPassword,
  normalizeEmail,
  trimPassword,
  verifyPassword,
} from "../src/lib/auth/password";
import {
  ASK_DAILY_RATE_LIMIT,
  ASK_SESSION_RATE_LIMIT,
  LOGIN_RATE_LIMIT,
  RESET_RATE_LIMIT,
  SIGNUP_RATE_LIMIT,
  askDailyLimitKey,
  askSessionLimitKey,
  consumeAskRateLimits,
  consumeRateLimit,
  loginLimitKey,
  resetLimitKey,
  signupLimitKey,
} from "../src/lib/auth/rate-limit";
import {
  RESET_MAX_ATTEMPTS,
  RESET_REQUEST_MESSAGE,
  confirmPasswordReset,
  requestPasswordReset,
} from "../src/lib/auth/reset";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  createSession,
  deleteSessionByToken,
  getSessionByToken,
  hashSessionToken,
} from "../src/lib/auth/session";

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
      `Refusing to run auth/rate-limit tests against "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

async function cleanup(prisma: PrismaClient) {
  await prisma.rateLimit.deleteMany();
  await prisma.passwordReset.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
}

async function main() {
  const testUrl = deriveTestDbUrl();
  const dbName = assertTestDatabase(testUrl);
  const prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = "http://localhost:3000";

  try {
    await cleanup(prisma);
    console.log(`Running FR-01..FR-04 auth, RBAC, and rate-limit tests on ${dbName}...`);

    // 1. FR-01: email lowercasing, password trim (never lowercased), Argon2id, exact error message
    const emailNorm = normalizeEmail("  Alice@Cooperative.Example  ");
    assert.equal(emailNorm.ok, true);
    assert.equal(emailNorm.email, "alice@cooperative.example");

    const trimmed = trimPassword("  KeepCase!99  ");
    assert.equal(trimmed, "KeepCase!99");
    const pwHash = await hashPassword("  KeepCase!99  ");
    assert.ok(pwHash.startsWith("$argon2id$"));
    assert.equal(await verifyPassword(pwHash, "KeepCase!99"), true);
    assert.equal(await verifyPassword(pwHash, "keepcase!99"), false);
    assert.equal(LOGIN_FAILURE_MESSAGE, "Incorrect email or password");
    console.log("FR-01 password & email checks: PASS");

    // 2. FR-02 & Section 4: sessions store token hash only, 7-day expiry, logout deletes row, DB role guards
    const member = await prisma.user.create({
      data: {
        email: "member@cooperative.example",
        passwordHash: pwHash,
        role: Role.MEMBER,
        isDemo: false,
        adultDeclared: true,
      },
    });
    const viewer = await prisma.user.create({
      data: {
        email: "viewer@cooperative.example",
        passwordHash: pwHash,
        role: Role.VIEWER,
        isDemo: true,
        adultDeclared: true,
      },
    });
    const admin = await prisma.user.create({
      data: {
        email: "admin@cooperative.example",
        passwordHash: pwHash,
        role: Role.ADMIN,
        isDemo: false,
        adultDeclared: true,
      },
    });

    const t0 = new Date("2026-12-31T12:00:00.000Z");
    const sMember = await createSession(member.id, prisma, t0);
    const sViewer = await createSession(viewer.id, prisma, t0);
    const sAdmin = await createSession(admin.id, prisma, t0);

    const dbSession = await prisma.session.findUniqueOrThrow({ where: { id: sMember.id } });
    assert.notEqual(dbSession.tokenHash, sMember.token);
    assert.equal(dbSession.tokenHash, hashSessionToken(sMember.token));
    assert.equal(sMember.expiresAt.getTime() - t0.getTime(), SESSION_TTL_MS);

    // Role checks from DB (MEMBER < VIEWER < ADMIN)
    const makeReq = (token: string) =>
      new Request("http://localhost:3000/api/test", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      });

    assert.equal((await requireRole(makeReq(sMember.token), [Role.MEMBER], prisma)).ok, true);
    const memberToViewer = await requireRole(makeReq(sMember.token), [Role.VIEWER, Role.ADMIN], prisma);
    assert.equal(memberToViewer.ok, false);
    assert.equal(memberToViewer.response.status, 403);

    assert.equal((await requireRole(makeReq(sViewer.token), [Role.VIEWER, Role.ADMIN], prisma)).ok, true);
    const viewerToAdmin = await requireRole(makeReq(sViewer.token), [Role.ADMIN], prisma);
    assert.equal(viewerToAdmin.ok, false);
    assert.equal(viewerToAdmin.response.status, 403);

    assert.equal((await requireRole(makeReq(sAdmin.token), [Role.ADMIN], prisma)).ok, true);

    // Logout deletes row
    assert.equal(await deleteSessionByToken(sMember.token, prisma), 1);
    assert.equal(await getSessionByToken(sMember.token, prisma), null);
    console.log("FR-02 sessions & RBAC role guards: PASS");

    // 3. Origin header check on state-changing requests
    const missingOrigin = assertValidOrigin(
      new Request("http://localhost:3000/api/auth/login", { method: "POST" }),
    );
    assert.equal(missingOrigin?.status, 403);
    const badOrigin = assertValidOrigin(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    assert.equal(badOrigin?.status, 403);
    const goodOrigin = assertValidOrigin(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      }),
    );
    assert.equal(goodOrigin, null);
    console.log("Origin header CSRF checks: PASS");

    // 4. FR-03 password reset + demo account block + session revocation
    let sentCode: string | null = null;
    let sendCount = 0;
    const fakeSend = async (_to: string, code: string) => {
      sentCode = code;
      sendCount += 1;
    };

    // Unknown email -> identical message, no email sent
    const reqUnknown = await requestPasswordReset("nobody@cooperative.example", {
      client: prisma,
      sendEmail: fakeSend,
      now: t0,
    });
    assert.equal(reqUnknown.issued, false);
    assert.equal(reqUnknown.message, RESET_REQUEST_MESSAGE);
    assert.equal(sendCount, 0);

    // Demo account -> identical message, no code, no email
    const reqDemo = await requestPasswordReset(viewer.email, {
      client: prisma,
      sendEmail: fakeSend,
      now: t0,
    });
    assert.equal(reqDemo.issued, false);
    assert.equal(reqDemo.message, RESET_REQUEST_MESSAGE);
    assert.equal(sendCount, 0);

    // Known non-demo account -> issues 6-digit code
    const reqMember = await requestPasswordReset(member.email, {
      client: prisma,
      sendEmail: fakeSend,
      now: t0,
    });
    assert.equal(reqMember.issued, true);
    assert.equal(reqMember.message, RESET_REQUEST_MESSAGE);
    assert.equal(sendCount, 1);
    assert.ok(sentCode && /^\d{6}$/.test(sentCode));

    // Expired code (>15 min) rejected
    const expiredRes = await confirmPasswordReset(
      { email: member.email, code: sentCode, newPassword: "NewStrongPassword!1" },
      { client: prisma, now: new Date(t0.getTime() + 16 * 60 * 1000) },
    );
    assert.equal(expiredRes.ok, false);

    // 5 wrong attempts lock out the code even if the right code is tried on attempt 6
    const wrongCode = sentCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < RESET_MAX_ATTEMPTS; i += 1) {
      const bad = await confirmPasswordReset(
        { email: member.email, code: wrongCode, newPassword: "NewStrongPassword!1" },
        { client: prisma, now: new Date(t0.getTime() + 60_000) },
      );
      assert.equal(bad.ok, false);
    }
    const lockedRes = await confirmPasswordReset(
      { email: member.email, code: sentCode, newPassword: "NewStrongPassword!1" },
      { client: prisma, now: new Date(t0.getTime() + 60_000) },
    );
    assert.equal(lockedRes.ok, false);

    // Fresh reset code succeeds, is single-use, and ends ALL active sessions for that user
    await createSession(member.id, prisma, t0);
    await createSession(member.id, prisma, t0);
    assert.equal(await prisma.session.count({ where: { userId: member.id } }), 2);

    await requestPasswordReset(member.email, {
      client: prisma,
      sendEmail: fakeSend,
      now: t0,
    });
    const okReset = await confirmPasswordReset(
      { email: member.email, code: sentCode!, newPassword: "NewStrongPassword!2" },
      { client: prisma, now: new Date(t0.getTime() + 60_000) },
    );
    assert.equal(okReset.ok, true);
    assert.equal(await prisma.session.count({ where: { userId: member.id } }), 0);

    // Replay same code -> rejected (single-use)
    const replay = await confirmPasswordReset(
      { email: member.email, code: sentCode!, newPassword: "AnotherPassword!3" },
      { client: prisma, now: new Date(t0.getTime() + 60_000) },
    );
    assert.equal(replay.ok, false);
    console.log("FR-03 password reset, demo block & session revocation: PASS");

    // 5. FR-04 rate limits (every single limit + concurrent atomic test)
    const now = new Date("2026-12-31T15:00:00.000Z");

    // 5a. Login: 5 per 15 min per email + IP
    for (let i = 1; i <= 5; i += 1) {
      const res = await consumeRateLimit(
        loginLimitKey("user@cooperative.example", "198.51.100.1"),
        LOGIN_RATE_LIMIT,
        prisma,
        now,
      );
      assert.equal(res.allowed, true, `Login attempt ${i} should be allowed`);
    }
    const login6 = await consumeRateLimit(
      loginLimitKey("user@cooperative.example", "198.51.100.1"),
      LOGIN_RATE_LIMIT,
      prisma,
      now,
    );
    assert.equal(login6.allowed, false);
    assert.equal(login6.count, 6);
    // After 15 min window resets
    const loginAfter = await consumeRateLimit(
      loginLimitKey("user@cooperative.example", "198.51.100.1"),
      LOGIN_RATE_LIMIT,
      prisma,
      new Date(now.getTime() + 15 * 60 * 1000 + 1000),
    );
    assert.equal(loginAfter.allowed, true);
    assert.equal(loginAfter.count, 1);

    // 5b. Signup: 3 per hour per IP (test concurrently to prove atomic Postgres counter!)
    const signupConcurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        consumeRateLimit(signupLimitKey("198.51.100.2"), SIGNUP_RATE_LIMIT, prisma, now),
      ),
    );
    assert.equal(signupConcurrent.filter((r) => r.allowed).length, 3);
    assert.equal(signupConcurrent.filter((r) => !r.allowed).length, 2);

    // 5c. Reset: 3 per hour per email + IP
    for (let i = 1; i <= 3; i += 1) {
      const res = await consumeRateLimit(
        resetLimitKey("user@cooperative.example", "198.51.100.3"),
        RESET_RATE_LIMIT,
        prisma,
        now,
      );
      assert.equal(res.allowed, true);
    }
    const reset4 = await consumeRateLimit(
      resetLimitKey("user@cooperative.example", "198.51.100.3"),
      RESET_RATE_LIMIT,
      prisma,
      now,
    );
    assert.equal(reset4.allowed, false);

    // 5d. Ask per-session: 10 per 10 min per session
    for (let i = 1; i <= 10; i += 1) {
      const res = await consumeAskRateLimits("sess-abc", prisma, now);
      assert.equal(res.allowed, true);
    }
    const ask11 = await consumeAskRateLimits("sess-abc", prisma, now);
    assert.equal(ask11.allowed, false);
    assert.equal(ask11.limit, ASK_SESSION_RATE_LIMIT.max);

    // 5e. Ask daily overall: 200 per day across sessions
    await prisma.rateLimit.deleteMany({ where: { key: askDailyLimitKey() } });
    for (let i = 1; i <= 200; i += 1) {
      const res = await consumeRateLimit(
        askDailyLimitKey(),
        ASK_DAILY_RATE_LIMIT,
        prisma,
        now,
      );
      assert.equal(res.allowed, true);
    }
    const daily201 = await consumeRateLimit(
      askDailyLimitKey(),
      ASK_DAILY_RATE_LIMIT,
      prisma,
      now,
    );
    assert.equal(daily201.allowed, false);
    assert.equal(daily201.limit, 200);
    // Different session key still blocked by daily global limit
    const askOtherSession = await consumeAskRateLimits("sess-new", prisma, now);
    assert.equal(askOtherSession.allowed, false);
    assert.equal(askOtherSession.limit, 200);

    // Reset ask session key reference check
    assert.ok(askSessionLimitKey("x").includes("x"));
    console.log("FR-04 all 5 rate limits (login, signup concurrent, reset, ask/session, ask/day): PASS");

    await cleanup(prisma);
    console.log("ALL AUTH, RBAC, AND RATE-LIMIT TESTS PASSED.");
  } finally {
    if (prevAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = prevAppUrl;
    }
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Test failed:", message);
  process.exitCode = 1;
});
