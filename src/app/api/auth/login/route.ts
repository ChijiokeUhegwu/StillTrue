import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { assertValidOrigin, getClientIp } from "@/lib/auth/guards";
import {
  LOGIN_FAILURE_MESSAGE,
  normalizeEmail,
  trimPassword,
  verifyPassword,
} from "@/lib/auth/password";
import {
  LOGIN_RATE_LIMIT,
  consumeRateLimit,
  loginLimitKey,
  rateLimitResponse,
} from "@/lib/auth/rate-limit";
import { createSession, setSessionCookie } from "@/lib/auth/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const emailCheck = normalizeEmail(body.email);
  const ip = getClientIp(request);
  const rawEmailKey = emailCheck.ok
    ? emailCheck.email
    : typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "invalid";

  const limit = await consumeRateLimit(
    loginLimitKey(rawEmailKey, ip),
    LOGIN_RATE_LIMIT,
  );
  if (!limit.allowed) {
    return rateLimitResponse(limit.retryAfterSeconds);
  }

  const password = trimPassword(body.password);
  if (!emailCheck.ok || !password) {
    return NextResponse.json({ error: LOGIN_FAILURE_MESSAGE }, { status: 401 });
  }

  const user = await db.user.findUnique({
    where: { email: emailCheck.email },
    select: {
      id: true,
      email: true,
      passwordHash: true,
      role: true,
      isDemo: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: LOGIN_FAILURE_MESSAGE }, { status: 401 });
  }

  const valid = await verifyPassword(user.passwordHash, password);
  if (!valid) {
    return NextResponse.json({ error: LOGIN_FAILURE_MESSAGE }, { status: 401 });
  }

  const session = await createSession(user.id);
  const response = NextResponse.json({
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      isDemo: user.isDemo,
    },
  });
  setSessionCookie(response, session.token, session.expiresAt);
  return response;
}
