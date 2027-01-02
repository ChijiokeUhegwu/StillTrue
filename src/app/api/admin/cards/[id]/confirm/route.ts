import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { assertValidOrigin, requireRole } from "@/lib/auth/guards";
import { confirmCardByHash } from "@/lib/cards/confirm";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  // FR-15: ADMIN only (checked in handler per PRD section 8).
  const auth = await requireRole(request, [Role.ADMIN]);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await confirmCardByHash({
    cardId: id,
    userId: auth.session.user.id,
    contentHash: body.contentHash,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result);
}
