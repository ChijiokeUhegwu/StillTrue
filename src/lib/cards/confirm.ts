import { timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { db } from "../db";
import {
  type ReviewState,
  addDaysIso,
  computeReviewState,
} from "./review-state";
import { getLagosTodayIso } from "./validator";

export type ConfirmCardResult =
  | {
      ok: true;
      cardId: string;
      contentHash: string;
      lastConfirmedAt: string;
      nextReviewOn: string;
      quarantineStartsOn: string;
      state: ReviewState;
      confirmedAt: string;
    }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
    };

function hashesMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export async function confirmCardByHash(params: {
  cardId: string;
  userId: string;
  contentHash: unknown;
  client?: PrismaClient;
  todayIso?: string;
  now?: Date;
}): Promise<ConfirmCardResult> {
  const providedHash =
    typeof params.contentHash === "string" ? params.contentHash.trim() : "";
  if (!providedHash) {
    return {
      ok: false,
      status: 400,
      error: "contentHash is required.",
    };
  }

  const client = params.client ?? db;
  const todayIso = params.todayIso ?? getLagosTodayIso();
  const now = params.now ?? new Date();

  const card = await client.card.findUnique({
    where: { id: params.cardId },
    select: {
      id: true,
      contentHash: true,
      reviewIntervalDays: true,
      graceDays: true,
    },
  });

  if (!card) {
    return {
      ok: false,
      status: 404,
      error: "Card not found.",
    };
  }

  // FR-15: hash mismatch returns 409 Conflict (prevents confirming changed text blindly).
  if (!hashesMatch(card.contentHash, providedHash)) {
    return {
      ok: false,
      status: 409,
      error: "Card content hash does not match current version. Refresh and review the card before confirming.",
    };
  }

  const todayDateOnly = new Date(`${todayIso}T00:00:00.000Z`);

  // FR-15: record user, content hash, and time with NO embedding call and NO chunk write.
  await client.$transaction(async (tx) => {
    await tx.cardConfirmation.create({
      data: {
        cardId: card.id,
        userId: params.userId,
        contentHash: card.contentHash,
        confirmedAt: now,
      },
    });
    await tx.card.update({
      where: { id: card.id },
      data: { lastConfirmedAt: todayDateOnly },
    });
  });

  const nextState = computeReviewState(
    {
      lastConfirmedAt: todayIso,
      reviewIntervalDays: card.reviewIntervalDays,
      graceDays: card.graceDays,
    },
    todayIso,
  );

  return {
    ok: true,
    cardId: card.id,
    contentHash: card.contentHash,
    lastConfirmedAt: nextState.lastConfirmedAt,
    nextReviewOn: nextState.nextReviewOn,
    quarantineStartsOn: addDaysIso(nextState.quarantineOn, 1),
    state: nextState.state,
    confirmedAt: now.toISOString(),
  };
}
