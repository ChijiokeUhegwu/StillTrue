import { getLagosTodayIso } from "./validator";

// PRD section 9 review states computed at query time using the Africa/Lagos date.
export type ReviewState = "CURRENT" | "DUE" | "QUARANTINED";

export interface ReviewScheduleInput {
  lastConfirmedAt: Date | string; // Date or YYYY-MM-DD
  reviewIntervalDays: number;
  graceDays: number;
}

export interface ReviewStateResult {
  state: ReviewState;
  todayIso: string;
  lastConfirmedAt: string;
  nextReviewOn: string;
  quarantineOn: string; // last day of grace (inclusive); quarantined starts day after
  canAnswer: boolean;
}

export function formatDateOnlyIso(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  return new Date(trimmed).toISOString().slice(0, 10);
}

export function addDaysIso(dateIso: string, days: number): string {
  const date = new Date(`${dateIso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function computeReviewState(
  input: ReviewScheduleInput,
  todayIso: string = getLagosTodayIso(),
): ReviewStateResult {
  const lastConfirmedAt = formatDateOnlyIso(input.lastConfirmedAt);
  const nextReviewOn = addDaysIso(lastConfirmedAt, input.reviewIntervalDays);
  const quarantineOn = addDaysIso(nextReviewOn, input.graceDays);

  // PRD section 9:
  //   Current:     today <= next review                 (answers: yes)
  //   Due:         next review < today <= next + grace  (answers: yes)
  //   Quarantined: today > next review + grace          (answers: no)
  let state: ReviewState;
  if (todayIso <= nextReviewOn) {
    state = "CURRENT";
  } else if (todayIso <= quarantineOn) {
    state = "DUE";
  } else {
    state = "QUARANTINED";
  }

  return {
    state,
    todayIso,
    lastConfirmedAt,
    nextReviewOn,
    quarantineOn,
    canAnswer: state !== "QUARANTINED",
  };
}
