import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { assertValidOrigin, requireRole } from "@/lib/auth/guards";
import { consumeAskRateLimits, rateLimitResponse } from "@/lib/auth/rate-limit";
import { answerQuestion } from "@/lib/ask/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  // Explicit role check in every handler (PRD section 8: signed in).
  const auth = await requireRole(request, [Role.MEMBER, Role.VIEWER, Role.ADMIN]);
  if (!auth.ok) {
    return auth.response;
  }

  // FR-04: 10 per 10 minutes per session and 200 per day overall.
  const limit = await consumeAskRateLimits(auth.session.sessionId);
  if (!limit.allowed) {
    return rateLimitResponse(limit.retryAfterSeconds);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await answerQuestion({
    userId: auth.session.user.id,
    rawQuestion: body.question,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json(result.payload);
}
