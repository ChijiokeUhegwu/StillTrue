import { RunStatus, type PrismaClient } from "@prisma/client";
import {
  type ReviewState,
  addDaysIso,
  computeReviewState,
} from "../cards/review-state";
import { getLagosTodayIso } from "../cards/validator";
import { db } from "../db";

export interface DashboardCardRow {
  id: string;
  title: string;
  owner: string;
  status: string;
  lastIngestedAt: string;
  lastConfirmedAt: string;
  nextReviewOn: string;
  quarantineStartsOn: string;
  state: ReviewState;
}

export interface DashboardRunRow {
  id: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  cardsChecked: number;
  cardsChanged: number;
  chunksDeleted: number;
  chunksWritten: number;
  embeddingCalls: number;
  tokens: number;
  costUsd: string;
  error: string | null;
}

export interface DashboardData {
  todayIso: string;
  counts: {
    quarantined: number;
    due: number;
    current: number;
    total: number;
    unsentNotices: number;
  };
  cost: {
    totalEmbeddingCalls: number;
    lastRunCalls: number;
    lastRunCostUsd: string;
    totalCostUsd: string;
    lastSuccessfulRunAt: string | null;
    lastSuccessfulRunId: string | null;
    costLabel: "estimated list price";
  };
  cards: DashboardCardRow[];
  runs: DashboardRunRow[];
}

const STATE_SORT_RANK: Record<ReviewState, number> = {
  QUARANTINED: 0,
  DUE: 1,
  CURRENT: 2,
};

function formatUsd(value: number): string {
  return value.toFixed(8);
}

export async function getDashboardData(
  options: { client?: PrismaClient; todayIso?: string } = {},
): Promise<DashboardData> {
  const client = options.client ?? db;
  const todayIso = options.todayIso ?? getLagosTodayIso();

  const [rawCards, runs, aggregate, lastSuccess, unsentNotices] =
    await Promise.all([
      client.card.findMany({
        select: {
          id: true,
          title: true,
          owner: true,
          status: true,
          lastIngestedAt: true,
          lastConfirmedAt: true,
          reviewIntervalDays: true,
          graceDays: true,
        },
      }),
      client.ingestionRun.findMany({
        orderBy: { startedAt: "desc" },
        take: 20,
        select: {
          id: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          cardsChecked: true,
          cardsChanged: true,
          chunksDeleted: true,
          chunksWritten: true,
          embeddingCalls: true,
          tokens: true,
          costUsd: true,
          error: true,
        },
      }),
      client.ingestionRun.aggregate({
        _sum: {
          embeddingCalls: true,
          costUsd: true,
        },
      }),
      client.ingestionRun.findFirst({
        where: { status: RunStatus.SUCCESS },
        orderBy: { startedAt: "desc" },
        select: { id: true, finishedAt: true, startedAt: true },
      }),
      client.reviewNotice.count({
        where: { sentAt: null },
      }),
    ]);

  let quarantined = 0;
  let due = 0;
  let current = 0;

  const cards: DashboardCardRow[] = rawCards.map((card) => {
    const review = computeReviewState(
      {
        lastConfirmedAt: card.lastConfirmedAt,
        reviewIntervalDays: card.reviewIntervalDays,
        graceDays: card.graceDays,
      },
      todayIso,
    );

    if (review.state === "QUARANTINED") quarantined += 1;
    else if (review.state === "DUE") due += 1;
    else current += 1;

    return {
      id: card.id,
      title: card.title,
      owner: card.owner,
      status: card.status,
      lastIngestedAt: card.lastIngestedAt.toISOString(),
      lastConfirmedAt: review.lastConfirmedAt,
      nextReviewOn: review.nextReviewOn,
      quarantineStartsOn: addDaysIso(review.quarantineOn, 1),
      state: review.state,
    };
  });

  // FR-19: sort QUARANTINED first, then DUE, then CURRENT (earliest nextReviewOn first).
  cards.sort((a, b) => {
    const rankDiff = STATE_SORT_RANK[a.state] - STATE_SORT_RANK[b.state];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const dateDiff = a.nextReviewOn.localeCompare(b.nextReviewOn);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    return a.id.localeCompare(b.id);
  });

  const lastRun = runs[0] ?? null;
  const totalEmbeddingCalls = aggregate._sum.embeddingCalls ?? 0;
  const totalCostUsd = formatUsd(Number(aggregate._sum.costUsd ?? 0));
  const lastRunCostUsd = formatUsd(Number(lastRun?.costUsd ?? 0));

  return {
    todayIso,
    counts: {
      quarantined,
      due,
      current,
      total: cards.length,
      unsentNotices,
    },
    cost: {
      totalEmbeddingCalls,
      lastRunCalls: lastRun?.embeddingCalls ?? 0,
      lastRunCostUsd,
      totalCostUsd,
      lastSuccessfulRunAt: lastSuccess
        ? (lastSuccess.finishedAt ?? lastSuccess.startedAt).toISOString()
        : null,
      lastSuccessfulRunId: lastSuccess?.id ?? null,
      costLabel: "estimated list price",
    },
    cards,
    runs: runs.map((run) => ({
      id: run.id,
      status: run.status,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      cardsChecked: run.cardsChecked,
      cardsChanged: run.cardsChanged,
      chunksDeleted: run.chunksDeleted,
      chunksWritten: run.chunksWritten,
      embeddingCalls: run.embeddingCalls,
      tokens: run.tokens,
      costUsd: formatUsd(Number(run.costUsd)),
      error: run.error,
    })),
  };
}
