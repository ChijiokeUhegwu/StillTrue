import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type CardStatusValue = "approved" | "on_hold" | "draft" | "rejected";

export interface ParsedCard {
  id: string;
  title: string;
  category: string;
  status: CardStatusValue;
  owner: string;
  source: string;
  createdAt: string; // YYYY-MM-DD
  lastConfirmedAt: string; // YYYY-MM-DD
  reviewIntervalDays: number;
  graceDays: number;
  body: string;
  sampleQuestions: [string, string, string];
  fileName: string;
}

export interface CardValidationIssue {
  fileName: string;
  cardId?: string;
  message: string;
}

export interface ValidationResult {
  cardsChecked: number;
  allValid: ParsedCard[];
  approved: ParsedCard[];
  skipped: ParsedCard[];
  errors: CardValidationIssue[];
}

const REQUIRED_FRONTMATTER_KEYS = [
  "id",
  "title",
  "category",
  "status",
  "owner",
  "source",
  "created_at",
  "last_confirmed_at",
  "review_interval_days",
  "grace_days",
] as const;

const ALLOWED_STATUSES = new Set<CardStatusValue>([
  "approved",
  "on_hold",
  "draft",
  "rejected",
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INTEGER_RE = /^\d+$/;

export function getLagosTodayIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseFrontmatter(
  frontmatterBlock: string,
): { fields: Record<string, string>; errors: string[] } {
  const fields: Record<string, string> = {};
  const errors: string[] = [];

  for (const rawLine of frontmatterBlock.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const match = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!match) {
      errors.push(`Invalid frontmatter line: "${line}"`);
      continue;
    }
    const [, key, rawValue] = match;
    if (key in fields) {
      errors.push(`Duplicate frontmatter key: "${key}"`);
      continue;
    }
    fields[key] = unquote(rawValue);
  }

  return { fields, errors };
}

function extractBodyAndQuestions(markdown: string): {
  body: string;
  sampleQuestions: string[];
  errors: string[];
} {
  const errors: string[] = [];
  const trimmed = markdown.trim();
  const sections = trimmed.split(/\n##\s+Sample questions\s*\n/i);

  if (sections.length !== 2) {
    errors.push('Card must contain a single "## Sample questions" section.');
    return { body: "", sampleQuestions: [], errors };
  }

  const bodyPart = sections[0].trim().replace(/^#\s+[^\n]*\n+/, "").trim();
  if (!bodyPart) {
    errors.push("Card body must not be empty.");
  }

  const questionLines = sections[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const sampleQuestions: string[] = [];
  for (const line of questionLines) {
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (!bullet) {
      errors.push(`Invalid sample question line (expected "- ..."): "${line}"`);
      continue;
    }
    const question = bullet[1].trim();
    if (!question) {
      errors.push("Sample question must not be empty.");
      continue;
    }
    sampleQuestions.push(question);
  }

  if (sampleQuestions.length !== 3) {
    errors.push(
      `Card must have exactly 3 sample questions (found ${sampleQuestions.length}).`,
    );
  }

  return { body: bodyPart, sampleQuestions, errors };
}

export function validateCardContent(
  rawContent: string,
  fileName: string,
  todayIso: string = getLagosTodayIso(),
): { ok: true; card: ParsedCard } | { ok: false; errors: CardValidationIssue[] } {
  const normalized = rawContent.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);

  if (!match) {
    return {
      ok: false,
      errors: [
        {
          fileName,
          message: 'Card must start with YAML frontmatter delimited by "---".',
        },
      ],
    };
  }

  const { fields, errors: fmErrors } = parseFrontmatter(match[1]);
  const issues: string[] = [...fmErrors];

  const cardId = fields.id?.trim() || undefined;

  for (const key of REQUIRED_FRONTMATTER_KEYS) {
    if (!fields[key] || fields[key].trim().length === 0) {
      issues.push(`Missing required field "${key}".`);
    }
  }

  const statusRaw = fields.status?.toLowerCase();
  let status: CardStatusValue | undefined;
  if (statusRaw) {
    if (ALLOWED_STATUSES.has(statusRaw as CardStatusValue)) {
      status = statusRaw as CardStatusValue;
    } else {
      issues.push(
        `Invalid status "${fields.status}". Allowed: ${[...ALLOWED_STATUSES].join(", ")}.`,
      );
    }
  }

  const createdAt = fields.created_at;
  if (createdAt) {
    if (!isValidIsoDate(createdAt)) {
      issues.push(`Invalid created_at date "${createdAt}" (expected YYYY-MM-DD).`);
    } else if (createdAt > todayIso) {
      issues.push(
        `created_at date "${createdAt}" is in the future (today in Africa/Lagos: ${todayIso}).`,
      );
    }
  }

  const lastConfirmedAt = fields.last_confirmed_at;
  if (lastConfirmedAt) {
    if (!isValidIsoDate(lastConfirmedAt)) {
      issues.push(
        `Invalid last_confirmed_at date "${lastConfirmedAt}" (expected YYYY-MM-DD).`,
      );
    } else if (lastConfirmedAt > todayIso) {
      issues.push(
        `last_confirmed_at date "${lastConfirmedAt}" is in the future (today in Africa/Lagos: ${todayIso}).`,
      );
    }
  }

  if (
    createdAt &&
    lastConfirmedAt &&
    isValidIsoDate(createdAt) &&
    isValidIsoDate(lastConfirmedAt) &&
    lastConfirmedAt < createdAt
  ) {
    issues.push(
      `last_confirmed_at "${lastConfirmedAt}" cannot be earlier than created_at "${createdAt}".`,
    );
  }

  let reviewIntervalDays: number | undefined;
  if (fields.review_interval_days) {
    if (!INTEGER_RE.test(fields.review_interval_days)) {
      issues.push(
        `review_interval_days "${fields.review_interval_days}" must be a positive integer.`,
      );
    } else {
      const value = Number(fields.review_interval_days);
      if (!Number.isSafeInteger(value) || value <= 0) {
        issues.push(
          `review_interval_days "${fields.review_interval_days}" must be greater than 0.`,
        );
      } else {
        reviewIntervalDays = value;
      }
    }
  }

  let graceDays: number | undefined;
  if (fields.grace_days) {
    if (!INTEGER_RE.test(fields.grace_days)) {
      issues.push(
        `grace_days "${fields.grace_days}" must be a non-negative integer.`,
      );
    } else {
      const value = Number(fields.grace_days);
      if (!Number.isSafeInteger(value) || value < 0) {
        issues.push(`grace_days "${fields.grace_days}" must be 0 or greater.`);
      } else {
        graceDays = value;
      }
    }
  }

  const { body, sampleQuestions, errors: bodyErrors } = extractBodyAndQuestions(
    match[2],
  );
  issues.push(...bodyErrors);

  if (issues.length > 0 || !status || reviewIntervalDays === undefined || graceDays === undefined) {
    return {
      ok: false,
      errors: issues.map((message) => ({ fileName, cardId, message })),
    };
  }

  return {
    ok: true,
    card: {
      id: fields.id,
      title: fields.title,
      category: fields.category,
      status,
      owner: fields.owner,
      source: fields.source,
      createdAt: fields.created_at,
      lastConfirmedAt: fields.last_confirmed_at,
      reviewIntervalDays,
      graceDays,
      body,
      sampleQuestions: sampleQuestions as [string, string, string],
      fileName,
    },
  };
}

export async function loadAndValidateCards(
  cardsDir: string = path.resolve(process.cwd(), "knowledge/cards"),
  todayIso: string = getLagosTodayIso(),
): Promise<ValidationResult> {
  let entries: string[];
  try {
    entries = (await readdir(cardsDir))
      .filter((name) => name.toLowerCase().endsWith(".md"))
      .sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      cardsChecked: 0,
      allValid: [],
      approved: [],
      skipped: [],
      errors: [
        {
          fileName: cardsDir,
          message: `Unable to read cards directory: ${message}`,
        },
      ],
    };
  }

  if (entries.length === 0) {
    return {
      cardsChecked: 0,
      allValid: [],
      approved: [],
      skipped: [],
      errors: [
        {
          fileName: cardsDir,
          message: "Zero readable card files found (aborting per FR-08).",
        },
      ],
    };
  }

  const errors: CardValidationIssue[] = [];
  const parsed: ParsedCard[] = [];

  for (const fileName of entries) {
    const fullPath = path.join(cardsDir, fileName);
    let rawContent: string;
    try {
      rawContent = await readFile(fullPath, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push({
        fileName,
        message: `Unable to read card file: ${message}`,
      });
      continue;
    }

    const result = validateCardContent(rawContent, fileName, todayIso);
    if (!result.ok) {
      errors.push(...result.errors);
      continue;
    }
    parsed.push(result.card);
  }

  // Reject duplicate IDs across all valid cards (flag every colliding file).
  const byId = new Map<string, ParsedCard[]>();
  for (const card of parsed) {
    const group = byId.get(card.id) ?? [];
    group.push(card);
    byId.set(card.id, group);
  }

  const duplicateIds = new Set<string>();
  for (const [id, group] of byId.entries()) {
    if (group.length > 1) {
      duplicateIds.add(id);
      const files = group.map((c) => c.fileName).join(", ");
      for (const card of group) {
        errors.push({
          fileName: card.fileName,
          cardId: id,
          message: `Duplicate card ID "${id}" found in: ${files}.`,
        });
      }
    }
  }

  const allValid = parsed.filter((card) => !duplicateIds.has(card.id));
  const approved = allValid.filter((card) => card.status === "approved");
  const skipped = allValid.filter((card) => card.status !== "approved");

  return {
    cardsChecked: entries.length,
    allValid,
    approved,
    skipped,
    errors,
  };
}
