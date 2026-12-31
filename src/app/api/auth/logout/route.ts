import { NextResponse } from "next/server";
import { assertValidOrigin } from "@/lib/auth/guards";
import {
  clearSessionCookie,
  deleteSessionByToken,
  readSessionTokenFromRequest,
} from "@/lib/auth/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originError = assertValidOrigin(request);
  if (originError) {
    return originError;
  }

  const token = readSessionTokenFromRequest(request);
  if (token) {
    await deleteSessionByToken(token);
  }

  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}
