import type { PrismaClient, Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "../db";
import {
  type ActiveSession,
  getSessionByToken,
  readSessionTokenFromRequest,
} from "./session";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  return "unknown";
}

function getAllowedOrigins(request: Request): Set<string> {
  const allowed = new Set<string>();

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    // Ignore malformed request URL
  }

  return allowed;
}

export function assertValidOrigin(request: Request): NextResponse | null {
  if (!STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
    return null;
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (!originHeader) {
    return NextResponse.json(
      { error: "Missing Origin header." },
      { status: 403 },
    );
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(originHeader).origin;
  } catch {
    return NextResponse.json(
      { error: "Invalid Origin header." },
      { status: 403 },
    );
  }

  const allowed = getAllowedOrigins(request);
  if (!allowed.has(parsedOrigin)) {
    return NextResponse.json(
      { error: "Forbidden request origin." },
      { status: 403 },
    );
  }

  return null;
}

export async function requireSession(
  request: Request,
  client: PrismaClient = db,
): Promise<{ ok: true; session: ActiveSession } | { ok: false; response: NextResponse }> {
  const token = readSessionTokenFromRequest(request);
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 },
      ),
    };
  }

  const session = await getSessionByToken(token, client);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 },
      ),
    };
  }

  return { ok: true, session };
}

export async function requireRole(
  request: Request,
  allowedRoles: readonly Role[],
  client: PrismaClient = db,
): Promise<{ ok: true; session: ActiveSession } | { ok: false; response: NextResponse }> {
  const auth = await requireSession(request, client);
  if (!auth.ok) {
    return auth;
  }

  if (!allowedRoles.includes(auth.session.user.role)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden." }, { status: 403 }),
    };
  }

  return auth;
}
