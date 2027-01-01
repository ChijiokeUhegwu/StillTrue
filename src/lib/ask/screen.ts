// FR-16 & FR-17: question length and personal-data screening BEFORE any Gemini call.
export const QUESTION_MIN_LENGTH = 3;
export const QUESTION_MAX_LENGTH = 300;

export const PII_REJECT_MESSAGE =
  "Remove personal or account details and ask again.";
export const PII_WARNING_TEXT =
  "Do not type names, addresses, phone numbers, emails, or account numbers.";

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const TEN_OR_MORE_DIGITS_PATTERN = /\d{10,}/;

export type ScreenResult =
  | { ok: true; question: string }
  | { ok: false; code: "INVALID_LENGTH" | "PII_DETECTED"; message: string };

export function screenQuestion(raw: unknown): ScreenResult {
  if (typeof raw !== "string") {
    return {
      ok: false,
      code: "INVALID_LENGTH",
      message: `Question must be between ${QUESTION_MIN_LENGTH} and ${QUESTION_MAX_LENGTH} characters.`,
    };
  }

  const question = raw.trim();
  if (
    question.length < QUESTION_MIN_LENGTH ||
    question.length > QUESTION_MAX_LENGTH
  ) {
    return {
      ok: false,
      code: "INVALID_LENGTH",
      message: `Question must be between ${QUESTION_MIN_LENGTH} and ${QUESTION_MAX_LENGTH} characters.`,
    };
  }

  // FR-17: remove spaces and hyphens before checking for emails and 10+ digit runs.
  const compact = question.replace(/[\s-]+/g, "");
  if (EMAIL_PATTERN.test(compact) || TEN_OR_MORE_DIGITS_PATTERN.test(compact)) {
    return {
      ok: false,
      code: "PII_DETECTED",
      message: PII_REJECT_MESSAGE,
    };
  }

  return { ok: true, question };
}
