import type { ParsedCard } from "./validator";

// Evidence: measured across all 33 cards on 2026-12-31.
// Longest chunk text (title + body + 3 sample questions) is ST-31 at 588 chars.
// Rounded up to the next 100 chars per PRD section 9 -> 600 chars.
export const CHUNK_MAX_CHARS = 600;
export const CHUNKER_VERSION = "v1";

export interface CardChunk {
  cardId: string;
  position: number;
  text: string;
  length: number;
}

export function formatChunkText(
  title: string,
  body: string,
  sampleQuestions: readonly string[],
): string {
  return [title, body, ...sampleQuestions].join("\n");
}

export function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }
  return normalized
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

export function chunkCard(
  card: ParsedCard,
  maxChars: number = CHUNK_MAX_CHARS,
): CardChunk[] {
  if (!Number.isInteger(maxChars) || maxChars <= 0) {
    throw new Error(`Invalid maxChars limit: ${maxChars}`);
  }

  const fullText = formatChunkText(card.title, card.body, card.sampleQuestions);
  if (fullText.length <= maxChars) {
    return [
      {
        cardId: card.id,
        position: 0,
        text: fullText,
        length: fullText.length,
      },
    ];
  }

  // Split body at sentence ends while keeping title and sample questions on every chunk.
  const sentences = splitIntoSentences(card.body);
  const chunks: CardChunk[] = [];
  let currentSentences: string[] = [];

  for (const sentence of sentences) {
    const candidateBody = [...currentSentences, sentence].join(" ");
    const candidateText = formatChunkText(
      card.title,
      candidateBody,
      card.sampleQuestions,
    );

    if (candidateText.length <= maxChars) {
      currentSentences.push(sentence);
      continue;
    }

    if (currentSentences.length > 0) {
      const text = formatChunkText(
        card.title,
        currentSentences.join(" "),
        card.sampleQuestions,
      );
      chunks.push({
        cardId: card.id,
        position: chunks.length,
        text,
        length: text.length,
      });
      currentSentences = [sentence];
    } else {
      // Single sentence plus title and sample questions exceeds maxChars;
      // keep the sentence intact rather than breaking mid-sentence.
      const text = formatChunkText(card.title, sentence, card.sampleQuestions);
      chunks.push({
        cardId: card.id,
        position: chunks.length,
        text,
        length: text.length,
      });
    }
  }

  if (currentSentences.length > 0) {
    const text = formatChunkText(
      card.title,
      currentSentences.join(" "),
      card.sampleQuestions,
    );
    chunks.push({
      cardId: card.id,
      position: chunks.length,
      text,
      length: text.length,
    });
  }

  return chunks;
}

export function chunkCards(
  cards: readonly ParsedCard[],
  maxChars: number = CHUNK_MAX_CHARS,
): CardChunk[] {
  return cards.flatMap((card) => chunkCard(card, maxChars));
}
