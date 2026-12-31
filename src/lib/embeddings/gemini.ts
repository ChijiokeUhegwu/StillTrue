export type EmbeddingTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

// PRD section 8/10: Chunk.embedding column is vector(768).
export const EXPECTED_EMBEDDING_DIMENSIONS = 768;

// PRD section 7: estimated list price for gemini-embedding-001 (paid tier).
export const EMBEDDING_COST_USD_PER_1M_TOKENS = 0.15;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;

export interface EmbeddingConfig {
  apiKey: string;
  model: string;
  dimensions: number;
}

export interface EmbeddingResult {
  vector: number[];
  dimensions: number;
  originalNorm: number;
  normalizedNorm: number;
  tokens: number;
  tokensEstimated: boolean;
  model: string;
}

export interface EmbedOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function getEmbeddingConfig(): EmbeddingConfig {
  const apiKey = requireEnv("GEMINI_API_KEY");
  const model = requireEnv("GEMINI_EMBEDDING_MODEL").replace(/^models\//, "");
  const dimRaw = requireEnv("EMBEDDING_DIMENSIONS");
  const dimensions = Number(dimRaw);

  if (!Number.isInteger(dimensions) || dimensions !== EXPECTED_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `EMBEDDING_DIMENSIONS must be ${EXPECTED_EMBEDDING_DIMENSIONS} (received "${dimRaw}").`,
    );
  }

  return { apiKey, model, dimensions };
}

export function estimateTokens(text: string): number {
  // PRD Assumption A6: estimate 4 characters per token when API omits token counts.
  return Math.max(1, Math.ceil(text.length / 4));
}

export function l2Normalize(values: readonly number[]): {
  normalized: number[];
  originalNorm: number;
  normalizedNorm: number;
} {
  let sumSq = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`Embedding contains non-finite value at index ${i}.`);
    }
    sumSq += v * v;
  }

  const originalNorm = Math.sqrt(sumSq);
  if (!Number.isFinite(originalNorm) || originalNorm === 0) {
    throw new Error("Embedding vector has zero or invalid L2 norm.");
  }

  const normalized = values.map((v) => v / originalNorm);
  let normCheckSq = 0;
  for (const v of normalized) {
    normCheckSq += v * v;
  }

  return {
    normalized,
    originalNorm,
    normalizedNorm: Math.sqrt(normCheckSq),
  };
}

export function toPgVectorLiteral(values: readonly number[]): string {
  if (values.length !== EXPECTED_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EXPECTED_EMBEDDING_DIMENSIONS} vector values, received ${values.length}.`,
    );
  }
  for (let i = 0; i < values.length; i += 1) {
    if (!Number.isFinite(values[i])) {
      throw new Error(`Cannot serialize non-finite vector value at index ${i}.`);
    }
  }
  return `[${values.join(",")}]`;
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeBackoffMs(attempt: number, baseDelayMs: number, retryAfterMs: number | null): number {
  if (retryAfterMs !== null) {
    return Math.min(Math.max(retryAfterMs, baseDelayMs), 60_000);
  }
  const exp = baseDelayMs * 2 ** attempt;
  const jitter = Math.floor(Math.random() * Math.min(baseDelayMs, 500));
  return Math.min(exp + jitter, 60_000);
}

interface GeminiEmbedResponse {
  embedding?: {
    values?: unknown;
  };
  usageMetadata?: {
    promptTokenCount?: unknown;
    totalTokenCount?: unknown;
  };
  error?: {
    message?: string;
    status?: string;
  };
}

export async function embedText(
  text: string,
  taskType: EmbeddingTaskType,
  options: EmbedOptions = {},
): Promise<EmbeddingResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Cannot embed empty text.");
  }

  const config = getEmbeddingConfig();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:embedContent`;
  const body = JSON.stringify({
    model: `models/${config.model}`,
    content: { parts: [{ text: trimmed }] },
    taskType,
    outputDimensionality: config.dimensions,
  });

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": config.apiKey,
        },
        body,
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        let detail = "";
        try {
          const errJson = (await response.json()) as GeminiEmbedResponse;
          detail = errJson.error?.message ? ` (${errJson.error.message})` : "";
        } catch {
          // Ignore non-JSON error body
        }
        const message = `Gemini embedding HTTP ${response.status}${detail}`;

        if (isRetryableStatus(response.status) && attempt < maxRetries) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
          const delayMs = computeBackoffMs(attempt, baseDelayMs, retryAfterMs);
          lastError = new Error(message);
          await sleep(delayMs);
          continue;
        }
        throw new Error(message);
      }

      const data = (await response.json()) as GeminiEmbedResponse;
      const rawValues = data.embedding?.values;

      if (!Array.isArray(rawValues)) {
        throw new Error("Gemini embedding response missing embedding.values array.");
      }
      if (rawValues.length !== config.dimensions) {
        throw new Error(
          `Expected ${config.dimensions} embedding dimensions, received ${rawValues.length}.`,
        );
      }

      const { normalized, originalNorm, normalizedNorm } = l2Normalize(rawValues as number[]);

      const reportedTokens =
        typeof data.usageMetadata?.promptTokenCount === "number"
          ? data.usageMetadata.promptTokenCount
          : typeof data.usageMetadata?.totalTokenCount === "number"
            ? data.usageMetadata.totalTokenCount
            : null;

      const tokensEstimated = reportedTokens === null;
      const tokens = reportedTokens ?? estimateTokens(trimmed);

      return {
        vector: normalized,
        dimensions: normalized.length,
        originalNorm,
        normalizedNorm,
        tokens,
        tokensEstimated,
        model: config.model,
      };
    } catch (error) {
      clearTimeout(timer);
      const err = error instanceof Error ? error : new Error(String(error));
      const isAbort = err.name === "AbortError";
      const isNetwork = err.name === "TypeError";
      lastError = isAbort ? new Error(`Gemini embedding timed out after ${timeoutMs}ms`) : err;

      if ((isAbort || isNetwork) && attempt < maxRetries) {
        const delayMs = computeBackoffMs(attempt, baseDelayMs, null);
        await sleep(delayMs);
        continue;
      }

      if (!isAbort && !isNetwork) {
        throw lastError;
      }
    }
  }

  throw lastError ?? new Error("Gemini embedding failed after retries.");
}
