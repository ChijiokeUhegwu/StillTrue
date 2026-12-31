import type { PrismaClient } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "../db";

export interface RateLimitRule {
  max: number;
  windowSeconds: number;
}

// FR-04 rate limits (all [PROPOSED] per PRD).
export const LOGIN_RATE_LIMIT: RateLimitRule = {
  max: 5,
  windowSeconds: 15 * 60,
};

export const SIGNUP_RATE_LIMIT: RateLimitRule = {
  max: 3,
  windowSeconds: 60 * 60,
};

export const RESET_RATE_LIMIT: RateLimitRule = {
  max: 3,
  windowSeconds: 60 * 60,
};

export const ASK_SESSION_RATE_LIMIT: RateLimitRule = {
  max: 10,
  windowSeconds: 10 * 60,
};

export const ASK_DAILY_RATE_LIMIT: RateLimitRule = {
  max: 200,
  windowSeconds: 24 * 60 * 60,
};

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

export function loginLimitKey(email: string, ip: string): string {
  return `login:${email.trim().toLowerCase()}:${ip}`;
}

export function signupLimitKey(ip: string): string {
  return `signup:${ip}`;
}

export function resetLimitKey(email: string, ip: string): string {
  return `reset:${email.trim().toLowerCase()}:${ip}`;
}

export function askSessionLimitKey(sessionId: string): string {
  return `ask:session:${sessionId}`;
}

export function askDailyLimitKey(): string {
  return "ask:daily:global";
}

export async function consumeRateLimit(
  key: string,
  rule: RateLimitRule,
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const cutoff = new Date(now.getTime() - rule.windowSeconds * 1000);

  // FR-04: single atomic PostgreSQL upsert prevents race conditions under concurrent requests.
  const rows = await client.$queryRaw<Array<{ count: number; windowStart: Date }>>`
    INSERT INTO "RateLimit" ("key", "count", "windowStart")
    VALUES (${key}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE
    SET
      "count" = CASE
        WHEN "RateLimit"."windowStart" <= ${cutoff} THEN 1
        ELSE "RateLimit"."count" + 1
      END,
      "windowStart" = CASE
        WHEN "RateLimit"."windowStart" <= ${cutoff} THEN ${now}
        ELSE "RateLimit"."windowStart"
      END
    RETURNING "count", "windowStart"
  `;

  const row = rows[0];
  const windowEndMs = row.windowStart.getTime() + rule.windowSeconds * 1000;
  const retryAfterSeconds = Math.max(1, Math.ceil((windowEndMs - now.getTime()) / 1000));

  return {
    allowed: row.count <= rule.max,
    count: row.count,
    limit: rule.max,
    retryAfterSeconds,
  };
}

export async function consumeAskRateLimits(
  sessionId: string,
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const sessionCheck = await consumeRateLimit(
    askSessionLimitKey(sessionId),
    ASK_SESSION_RATE_LIMIT,
    client,
    now,
  );
  if (!sessionCheck.allowed) {
    return sessionCheck;
  }

  return consumeRateLimit(
    askDailyLimitKey(),
    ASK_DAILY_RATE_LIMIT,
    client,
    now,
  );
}

export function rateLimitResponse(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: "Too many requests. Please try again later." },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSeconds),
      },
    },
  );
}
