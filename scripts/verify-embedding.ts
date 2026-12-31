import {
  EXPECTED_EMBEDDING_DIMENSIONS,
  embedText,
} from "../src/lib/embeddings/gemini";

async function main() {
  const sampleText = "StillTrue embedding verification check.";
  const result = await embedText(sampleText, "RETRIEVAL_DOCUMENT");

  if (result.dimensions !== EXPECTED_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Verification failed: expected ${EXPECTED_EMBEDDING_DIMENSIONS} values, got ${result.dimensions}.`,
    );
  }

  if (Math.abs(result.normalizedNorm - 1) > 1e-4) {
    throw new Error(
      `Verification failed: normalized L2 norm expected ~1.0, got ${result.normalizedNorm}.`,
    );
  }

  console.log("Embedding verification: PASS");
  console.log(`Model: ${result.model}`);
  console.log(`Dimensions: ${result.dimensions} (required: ${EXPECTED_EMBEDDING_DIMENSIONS})`);
  console.log(`L2 norm before normalization: ${result.originalNorm.toFixed(6)}`);
  console.log(`L2 norm after normalization: ${result.normalizedNorm.toFixed(6)}`);
  console.log(
    `Tokens: ${result.tokens}${result.tokensEstimated ? " (estimated: chars/4 per PRD A6)" : ""}`,
  );
  console.log("Database writes: 0");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Embedding verification: FAIL");
  console.error(message);
  process.exitCode = 1;
});
