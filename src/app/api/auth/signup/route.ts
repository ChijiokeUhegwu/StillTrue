import { Prisma, Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { assertValidOrigin, getClientIp } from "@/lib/auth/guards";
import {
  hashPassword,
  normalizeEmail,
  validateNewPassword,
} from "@/lib/auth/password";
import {
  SIGNUP_RATE_LIMIT,
  consumeRateLimit,
  rateLimitResponse,
  signupLimitKey,
} from "@/lib/auth/rate-limit";
import { createSession, setSessionCookie } from "@/lib/auth/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  const ip = getClientIp(request);
  const limit = await consumeRateLimit(signupLimitKey(ip), SIGNUP_RATE_LIMIT);
  if (!limit.allowed) {
    return rateLimitResponse(limit.retryAfterSeconds);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const emailCheck = normalizeEmail(body.email);
  if (!emailCheck.ok) {
    return NextResponse.json({ error: emailCheck.error }, { status: 400 });
  }

  const passwordCheck = validateNewPassword(body.password);
  if (!passwordCheck.ok) {
    return NextResponse.json({ error: passwordCheck.error }, { status: 400 });
  }

  // PRD section 4: signup requires the "I am 18 or older" declaration.
  if (body.adultDeclared !== true) {
    return NextResponse.json(
      { error: "You must confirm that you are 18 or older to create an account." },
      { status: 400 },
    );
  }

  const passwordHash = await hashPassword(passwordCheck.password);

  let user: { id: string; email: string; role: Role; isDemo: boolean };
  try {
    // Role is always assigned server-side as MEMBER (never trusted from request body).
    user = await db.user.create({
      data: {
        email: emailCheck.email,
        passwordHash,
        role: Role.MEMBER,
        isDemo: false,
        adultDeclared: true,
      },
      select: { id: true, email: true, role: true, isDemo: true },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 },
      );
    }
    throw error;
  }

  const session = await createSession(user.id);
  const response = NextResponse.json({ user }, { status: 201 });
  setSessionCookie(response, session.token, session.expiresAt);
  return response;
}
