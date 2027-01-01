import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runIngestion } from "@/lib/ingest/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function verifyCronSecret(request: Request): NextResponse | null {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    return NextResponse.json(
      { error: "Server cron configuration is missing." },
      { status: 500 },
    );
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const provided = authHeader.slice(prefix.length).trim();
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  return null;
}

export async function GET(request: Request) {
  const authError = verifyCronSecret(request);
  if (authError) {
    return authError;
  }

  // FR-08 & FR-09: cron NEVER sends allowRemoval=true.
  const summary = await runIngestion({ allowRemoval: false });

  if (summary.locked) {
    return NextResponse.json(
      { error: "Ingestion job is already running.", summary },
      { status: 409 },
    );
  }

  const statusCode = summary.status === "FAILED" ? 500 : 200;
  return NextResponse.json({ summary }, { status: statusCode });
}
