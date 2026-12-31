import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient, Role } from "@prisma/client";
import type { NextResponse } from "next/server";
import { db } from "../db";

export const SESSION_COOKIE_NAME = "st_session";
// FR-02: sessions last 7 days [PROPOSED].
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
  isDemo: boolean;
}

export interface ActiveSession {
  sessionId: string;
  expiresAt: Date;
  user: AuthenticatedUser;
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function shouldUseSecureCookie(): boolean {
  if (process.env.NODE_ENV === "production") {
    return true;
  }
  const appUrl = process.env.APP_URL?.trim();
  return Boolean(appUrl && appUrl.startsWith("https://"));
}

export async function createSession(
  userId: string,
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<{ id: string; token: string; tokenHash: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  const session = await client.session.create({
    data: {
      tokenHash,
      userId,
      expiresAt,
    },
    select: { id: true },
  });

  return { id: session.id, token, tokenHash, expiresAt };
}

export async function getSessionByToken(
  rawToken: string,
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<ActiveSession | null> {
  if (!rawToken) {
    return null;
  }
  const tokenHash = hashSessionToken(rawToken);
  const row = await client.session.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      expiresAt: true,
      user: {
        select: {
          id: true,
          email: true,
          role: true,
          isDemo: true,
        },
      },
    },
  });

  if (!row) {
    return null;
  }

  if (row.expiresAt.getTime() <= now.getTime()) {
    await client.session.deleteMany({ where: { id: row.id } });
    return null;
  }

  return {
    sessionId: row.id,
    expiresAt: row.expiresAt,
    user: row.user,
  };
}

export async function deleteSessionByToken(
  rawToken: string,
  client: PrismaClient = db,
): Promise<number> {
  if (!rawToken) {
    return 0;
  }
  const tokenHash = hashSessionToken(rawToken);
  const deleted = await client.session.deleteMany({ where: { tokenHash } });
  return deleted.count;
}

export function readSessionTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = part.slice(eqIndex + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function setSessionCookie(
  response: NextResponse,
  token: string,
  expiresAt: Date,
): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
}
