import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth/guards";

export const runtime = "nodejs";

export async function GET(request: Request) {
  // FR-18: QuestionLog is ADMIN only.
  const auth = await requireRole(request, [Role.ADMIN]);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const limitParam = Number(url.searchParams.get("limit") ?? "100");
  const take =
    Number.isInteger(limitParam) && limitParam >= 1 && limitParam <= 500
      ? limitParam
      : 100;

  const logs = await db.questionLog.findMany({
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true,
      question: true,
      matches: true,
      outcome: true,
      createdAt: true,
      user: {
        select: { id: true, email: true, role: true },
      },
    },
  });

  return NextResponse.json({ logs });
}
