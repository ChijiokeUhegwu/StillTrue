import { CardStatus, type PrismaClient } from "@prisma/client";
import { addDaysIso, computeReviewState } from "../cards/review-state";
import { getLagosTodayIso } from "../cards/validator";
import { db } from "../db";
import {
  type ReviewNoticeEmailParams,
  sendReviewNoticeEmail,
} from "../mail/mailer";

export type SendReviewNoticeFn = (
  params: ReviewNoticeEmailParams,
) => Promise<void>;

export interface SendNoticesOptions {
  client?: PrismaClient;
  todayIso?: string;
  ownerEmail?: string;
  sendEmail?: SendReviewNoticeFn;
  now?: Date;
}

export interface SendNoticesSummary {
  checked: number;
  eligible: number;
  alreadySent: number;
  sent: number;
  failed: number;
  errors: string[];
}

export async function sendDueReviewNotices(
  options: SendNoticesOptions = {},
): Promise<SendNoticesSummary> {
  const client = options.client ?? db;
  const todayIso = options.todayIso ?? getLagosTodayIso();
  const sendEmail = options.sendEmail ?? sendReviewNoticeEmail;
  const now = options.now ?? new Date();
  const ownerEmail = (options.ownerEmail ?? process.env.OWNER_EMAIL ?? "").trim();

  const cards = await client.card.findMany({
    where: { status: CardStatus.APPROVED },
    select: {
      id: true,
      title: true,
      owner: true,
      lastConfirmedAt: true,
      reviewIntervalDays: true,
      graceDays: true,
    },
    orderBy: { id: "asc" },
  });

  const summary: SendNoticesSummary = {
    checked: cards.length,
    eligible: 0,
    alreadySent: 0,
    sent: 0,
    failed: 0,
    errors: [],
  };

  for (const card of cards) {
    const stateResult = computeReviewState(
      {
        lastConfirmedAt: card.lastConfirmedAt,
        reviewIntervalDays: card.reviewIntervalDays,
        graceDays: card.graceDays,
      },
      todayIso,
    );

    // Only notify when a card is DUE or QUARANTINED.
    if (stateResult.state === "CURRENT") {
      continue;
    }
    summary.eligible += 1;

    const reviewOnDate = new Date(`${stateResult.nextReviewOn}T00:00:00.000Z`);
    const quarantineStartsOn = addDaysIso(stateResult.quarantineOn, 1);

    // FR-14: one notice record per (cardId, reviewOn).
    const notice = await client.reviewNotice.upsert({
      where: {
        cardId_reviewOn: {
          cardId: card.id,
          reviewOn: reviewOnDate,
        },
      },
      create: {
        cardId: card.id,
        reviewOn: reviewOnDate,
        sentAt: null,
      },
      update: {},
      select: { id: true, sentAt: true },
    });

    if (notice.sentAt !== null) {
      summary.alreadySent += 1;
      continue;
    }

    if (!ownerEmail) {
      summary.failed += 1;
      summary.errors.push(`${card.id}: Missing OWNER_EMAIL.`);
      continue;
    }

    try {
      await sendEmail({
        to: ownerEmail,
        ownerName: card.owner,
        cardId: card.id,
        cardTitle: card.title,
        lastConfirmedAt: stateResult.lastConfirmedAt,
        nextReviewOn: stateResult.nextReviewOn,
        quarantineStartsOn,
        state: stateResult.state,
      });

      await client.reviewNotice.update({
        where: { id: notice.id },
        data: { sentAt: now },
      });
      summary.sent += 1;
    } catch (error) {
      // Leave sentAt = null so the next run retries automatically (FR-14).
      const message = error instanceof Error ? error.message : String(error);
      summary.failed += 1;
      summary.errors.push(`${card.id}: ${message}`);
    }
  }

  return summary;
}
