import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { assertValidOrigin, requireRole } from "@/lib/auth/guards";
import {
  hashPassword,
  trimPassword,
  validateNewPassword,
  verifyPassword,
} from "@/lib/auth/password";
import { DEMO_PASSWORD_CHANGE_BLOCKED_MESSAGE } from "@/lib/auth/reset";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  // Explicit role check in every handler (PRD section 8).
  const auth = await requireRole(request, [Role.MEMBER, Role.VIEWER, Role.ADMIN]);
  if (!auth.ok) {
    return auth.response;
  }

  // PRD section 4: block password change for demo accounts.
  if (auth.session.user.isDemo) {
    return NextResponse.json(
      { error: DEMO_PASSWORD_CHANGE_BLOCKED_MESSAGE },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const currentPassword = trimPassword(body.currentPassword);
  if (!currentPassword) {
    return NextResponse.json(
      { error: "Current password is required." },
      { status: 400 },
    );
  }

  const newPasswordCheck = validateNewPassword(body.newPassword);
  if (!newPasswordCheck.ok) {
    return NextResponse.json(
      { error: newPasswordCheck.error },
      { status: 400 },
    );
  }

  const user = await db.user.findUnique({
    where: { id: auth.session.user.id },
    select: { id: true, passwordHash: true, isDemo: true },
  });

  if (!user || user.isDemo) {
    return NextResponse.json(
      { error: DEMO_PASSWORD_CHANGE_BLOCKED_MESSAGE },
      { status: 403 },
    );
  }

  const matches = await verifyPassword(user.passwordHash, currentPassword);
  if (!matches) {
    return NextResponse.json(
      { error: "Current password is incorrect." },
      { status: 401 },
    );
  }

  const nextHash = await hashPassword(newPasswordCheck.password);

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash: nextHash },
    });
    // End all other active sessions after password change.
    await tx.session.deleteMany({
      where: {
        userId: user.id,
        id: { not: auth.session.sessionId },
      },
    });
  });

  return NextResponse.json({ ok: true, message: "Password updated." });
}
