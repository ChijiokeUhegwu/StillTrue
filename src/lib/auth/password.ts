import { hash, verify } from "@node-rs/argon2";

// @node-rs/argon2 Algorithm.Argon2id numeric value (avoids TS2748 with isolatedModules).
const ARGON2ID = 2;

export const LOGIN_FAILURE_MESSAGE = "Incorrect email or password";
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: unknown): { ok: true; email: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Email is required." };
  }
  const email = raw.trim().toLowerCase();
  if (!email) {
    return { ok: false, error: "Email is required." };
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  return { ok: true, email };
}

export function trimPassword(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  // FR-01: password is trimmed, NEVER lowercased.
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function validateNewPassword(
  raw: unknown,
): { ok: true; password: string } | { ok: false; error: string } {
  const password = trimPassword(raw);
  if (!password) {
    return { ok: false, error: "Password is required." };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }
  return { ok: true, password };
}

export async function hashPassword(rawPassword: string): Promise<string> {
  return hash(rawPassword.trim(), { algorithm: ARGON2ID });
}

export async function verifyPassword(
  passwordHash: string,
  rawPassword: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, rawPassword.trim());
  } catch {
    return false;
  }
}
