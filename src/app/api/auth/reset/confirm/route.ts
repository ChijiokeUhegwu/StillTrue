import { NextResponse } from "next/server";
import { assertValidOrigin, getClientIp } from "@/lib/auth/guards";
import { normalizeEmail, validateNewPassword } from "@/lib/auth/password";
import {
  RESET_RATE_LIMIT,
  consumeRateLimit,
  rateLimitResponse,
  resetLimitKey,
} from "@/lib/auth/rate-limit";
import {
  RESET_INVALID_MESSAGE,
  confirmPasswordReset,
} from "@/lib/auth/reset";
import { clearSessionCookie } from "@/lib/auth/session";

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

  const code = typeof body.code === "string" ? body.code : "";
  const passwordCheck = validateNewPassword(body.newPassword);
  if (!emailCheck.ok || !passwordCheck.ok) {
    return NextResponse.json({ error: RESET_INVALID_MESSAGE }, { status: 400 });
  }

  const result = await confirmPasswordReset({
    email: emailCheck.email,
    code,
    newPassword: passwordCheck.password,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: 400 });
  }

  const response = NextResponse.json({
    message: "Password updated. All existing sessions have been signed out.",
  });
  clearSessionCookie(response);
  return response;
}
