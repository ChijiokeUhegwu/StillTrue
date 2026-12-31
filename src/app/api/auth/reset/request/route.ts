import { NextResponse } from "next/server";
import { assertValidOrigin, getClientIp } from "@/lib/auth/guards";
import { normalizeEmail } from "@/lib/auth/password";
import {
  RESET_RATE_LIMIT,
  consumeRateLimit,
  rateLimitResponse,
  resetLimitKey,
} from "@/lib/auth/rate-limit";
import {
  RESET_REQUEST_MESSAGE,
  requestPasswordReset,
} from "@/lib/auth/reset";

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
  const limitKeyEmail = emailCheck.ok
    ? emailCheck.email
    : typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "invalid";

  const limit = await consumeRateLimit(
    resetLimitKey(limitKeyEmail, ip),
    RESET_RATE_LIMIT,
  );
  if (!limit.allowed) {
    return rateLimitResponse(limit.retryAfterSeconds);
  }

  if (!emailCheck.ok) {
    // Return same generic message to avoid leaking account existence.
    return NextResponse.json({ message: RESET_REQUEST_MESSAGE });
  }

  try {
    await requestPasswordReset(emailCheck.email);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Password reset email delivery failed:", message);
  }

  return NextResponse.json({ message: RESET_REQUEST_MESSAGE });
}
