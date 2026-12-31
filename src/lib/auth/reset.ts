import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { db } from "../db";
import { sendPasswordResetCodeEmail } from "../mail/mailer";
import { hashPassword } from "./password";

// FR-03: single-use code, 15 minute expiry, 5 attempts [PROPOSED].
export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const RESET_MAX_ATTEMPTS = 5;

export const RESET_REQUEST_MESSAGE =
  "If an account exists for that email, a reset code has been sent.";
export const RESET_INVALID_MESSAGE = "Invalid or expired reset code.";
export const DEMO_PASSWORD_CHANGE_BLOCKED_MESSAGE =
  "Password change is disabled for demo accounts.";

export type SendResetEmailFn = (to: string, code: string) => Promise<void>;

export function generateResetCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashResetCode(userId: string, code: string): string {
  return createHash("sha256").update(`${userId}:${code}`, "utf8").digest("hex");
}

function hashesEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export async function requestPasswordReset(
  email: string,
  options: {
    client?: PrismaClient;
    sendEmail?: SendResetEmailFn;
    now?: Date;
  } = {},
): Promise<{ issued: boolean; message: string }> {
  const client = options.client ?? db;
  const sendEmail = options.sendEmail ?? sendPasswordResetCodeEmail;
  const now = options.now ?? new Date();

  const user = await client.user.findUnique({
    where: { email },
    select: { id: true, email: true, isDemo: true },
  });

  // FR-03 & section 4: return identical response for unknown and demo accounts.
  if (!user || user.isDemo) {
    return { issued: false, message: RESET_REQUEST_MESSAGE };
  }

  const code = generateResetCode();
  const codeHash = hashResetCode(user.id, code);
  const expiresAt = new Date(now.getTime() + RESET_CODE_TTL_MS);

  await client.$transaction(async (tx) => {
    await tx.passwordReset.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    });
    await tx.passwordReset.create({
      data: {
        userId: user.id,
        codeHash,
        attempts: 0,
        expiresAt,
      },
    });
  });

  await sendEmail(user.email, code);

  return { issued: true, message: RESET_REQUEST_MESSAGE };
}

export async function confirmPasswordReset(
  params: { email: string; code: string; newPassword: string },
  options: { client?: PrismaClient; now?: Date } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const client = options.client ?? db;
  const now = options.now ?? new Date();
  const trimmedCode = params.code.trim();

  if (!/^\d{6}$/.test(trimmedCode)) {
    return { ok: false, message: RESET_INVALID_MESSAGE };
  }

  const user = await client.user.findUnique({
    where: { email: params.email },
    select: { id: true, isDemo: true },
  });

  // Block demo accounts and unknown emails without leaking account status.
  if (!user || user.isDemo) {
    return { ok: false, message: RESET_INVALID_MESSAGE };
  }

  const resetRow = await client.passwordReset.findFirst({
    where: { userId: user.id, usedAt: null },
    orderBy: { expiresAt: "desc" },
    select: { id: true, codeHash: true, attempts: true, expiresAt: true },
  });

  if (
    !resetRow ||
    resetRow.expiresAt.getTime() <= now.getTime() ||
    resetRow.attempts >= RESET_MAX_ATTEMPTS
  ) {
    return { ok: false, message: RESET_INVALID_MESSAGE };
  }

  const candidateHash = hashResetCode(user.id, trimmedCode);
  if (!hashesEqual(resetRow.codeHash, candidateHash)) {
    await client.passwordReset.update({
      where: { id: resetRow.id },
      data: { attempts: { increment: 1 } },
    });
    return { ok: false, message: RESET_INVALID_MESSAGE };
  }

  const passwordHash = await hashPassword(params.newPassword);

  const succeeded = await client.$transaction(async (tx) => {
    // Conditional update prevents single-use code replay under concurrent requests.
    const claimed = await tx.passwordReset.updateMany({
      where: {
        id: resetRow.id,
        usedAt: null,
        attempts: { lt: RESET_MAX_ATTEMPTS },
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });

    if (claimed.count !== 1) {
      return false;
    }

    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    // FR-03: successful password reset ends all sessions.
    await tx.session.deleteMany({
      where: { userId: user.id },
    });

    return true;
  });

  if (!succeeded) {
    return { ok: false, message: RESET_INVALID_MESSAGE };
  }

  return { ok: true };
}
