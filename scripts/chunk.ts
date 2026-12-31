import path from "node:path";
import {
  CHUNK_MAX_CHARS,
  CHUNKER_VERSION,
  chunkCards,
} from "../src/lib/cards/chunker";
import { loadAndValidateCards } from "../src/lib/cards/validator";

async function main() {
  const cardsDir = path.resolve(process.cwd(), "knowledge/cards");
  const result = await loadAndValidateCards(cardsDir);

  if (result.errors.length > 0) {
    console.error(`Validation failed with ${result.errors.length} error(s):`);
    for (const issue of result.errors) {
      const label = issue.cardId
        ? `${issue.fileName} (${issue.cardId})`
        : issue.fileName;
      console.error(`  - ${label}: ${issue.message}`);
    }
    process.exitCode = 1;
    return;
  }

  const chunks = chunkCards(result.approved, CHUNK_MAX_CHARS);
  const lengths = chunks.map((chunk) => chunk.length).sort((a, b) => a - b);
  const minLen = lengths[0] ?? 0;
  const maxLen = lengths[lengths.length - 1] ?? 0;
  const medianLen = lengths[Math.floor(lengths.length / 2)] ?? 0;

  const chunksByCard = new Map<string, number>();
  for (const chunk of chunks) {
    chunksByCard.set(chunk.cardId, (chunksByCard.get(chunk.cardId) ?? 0) + 1);
  }
  const splitCards = [...chunksByCard.entries()].filter(([, count]) => count > 1);
  const overLimit = chunks.filter((chunk) => chunk.length > CHUNK_MAX_CHARS);

  console.log(`Chunker version: ${CHUNKER_VERSION}`);
  console.log(`Chunk limit: ${CHUNK_MAX_CHARS} chars`);
  console.log(`Cards checked: ${result.cardsChecked}`);
  console.log(`Approved cards chunked: ${result.approved.length}`);
  console.log(`Non-approved cards skipped: ${result.skipped.length}`);

  if (result.skipped.length > 0) {
    for (const card of result.skipped) {
      console.log(`  - skipped ${card.id} (${card.fileName}): status=${card.status}`);
    }
  }

  console.log(`Total chunks: ${chunks.length}`);
  console.log(`Chunk lengths: min=${minLen}, median=${medianLen}, max=${maxLen}`);

  if (splitCards.length > 0) {
    console.log(
      `Split cards (>1 chunk): ${splitCards
        .map(([id, count]) => `${id} (${count})`)
        .join(", ")}`,
    );
  } else {
    console.log("Split cards (>1 chunk): none (1 chunk per card)");
  }

  if (overLimit.length > 0) {
    console.warn(
      `Warning: ${overLimit.length} chunk(s) exceeded ${CHUNK_MAX_CHARS} chars because a single sentence plus title/questions exceeded the limit:`,
    );
    for (const chunk of overLimit) {
      console.warn(
        `  - ${chunk.cardId}[${chunk.position}]: ${chunk.length} chars`,
      );
    }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Chunking failed:", message);
  process.exitCode = 1;
});
