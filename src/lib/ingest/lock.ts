import type { PrismaClient } from "@prisma/client";
import { db } from "../db";

// FR-09: 10 minute atomic lock on JobLock.
export const INGEST_LOCK_NAME = "ingest";
export const INGEST_LOCK_TTL_MS = 10 * 60 * 1000;

export async function acquireJobLock(
  name: string,
  holder: string,
  ttlMs: number = INGEST_LOCK_TTL_MS,
  client: PrismaClient = db,
  now: Date = new Date(),
): Promise<boolean> {
  const expiresAt = new Date(now.getTime() + ttlMs);

  // Single atomic PostgreSQL statement: inserts if absent, or replaces only if expired.
  const rows = await client.$queryRaw<Array<{ name: string }>>`
    INSERT INTO "JobLock" ("name", "holder", "expiresAt")
    VALUES (${name}, ${holder}, ${expiresAt})
    ON CONFLICT ("name") DO UPDATE
    SET "holder" = EXCLUDED."holder",
        "expiresAt" = EXCLUDED."expiresAt"
    WHERE "JobLock"."expiresAt" <= ${now}
    RETURNING "name"
  `;

  return rows.length === 1;
}

export async function releaseJobLock(
  name: string,
  holder: string,
  client: PrismaClient = db,
): Promise<number> {
  // Only delete if still held by this caller (never release a newer holder's lock).
  const deleted = await client.jobLock.deleteMany({
    where: { name, holder },
  });
  return deleted.count;
}
