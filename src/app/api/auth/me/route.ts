import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/guards";

export const runtime = "nodejs";

export async function GET(request: Request) {
  // Explicit role check in every handler (PRD section 8).
  const auth = await requireRole(request, [Role.MEMBER, Role.VIEWER, Role.ADMIN]);
  if (!auth.ok) {
    return auth.response;
  }

  return NextResponse.json({ user: auth.session.user });
}
