# Design Decisions

## 1. Content Hashing Strategy (FR-06)

**Decision:** Compute a single **per-card SHA-256 hash** over a canonical JSON payload containing:

- `title`
- `body`
- `sampleQuestions` (all 3 questions)
- `embeddingModel` (e.g. `gemini-embedding-001`)
- `dimensions` (`768`)
- `chunkerVersion` (`v1`)

Implemented in `computeCardContentHash()` in `src/lib/ingest/service.ts`.

### Why per-card instead of per-chunk?
- All 33 current cards are single-topic cards fitting within the measured `600`-character chunk limit (`ST-31` is longest at `588` chars), so **each card currently produces exactly 1 chunk**.
- Per-card hashing keeps change detection and atomic replacement simple: a single hash on `Card.contentHash` represents the entire card and all its chunks, with one `db.$transaction` swap per card (FR-07).
- Including `embeddingModel`, `dimensions`, and `chunkerVersion` prevents silent vector-space mismatches when upgrading models, changing dimensions, or changing chunking logic.

### Measured cost and trade-offs
- **Trade-off:** Fixing a typo in one card re-embeds **all chunks** belonging to that card rather than only the changed chunk.
- **Measured cost (31 Dec 2026 run with `gemini-embedding-001`, 768 dims):**
  - Full run across all 33 cards: `33` embedding calls, `2,600` estimated tokens (`chars/4` per PRD A6), **`$0.00039000` estimated list price** at `$0.15 / 1M` input tokens (`₦0` on Gemini free tier).
  - Average per card (1 chunk): ~`79` tokens (~`$0.000012` estimated list price).
  - Unchanged second run (FR-11): `0` embedding calls, `0` card writes, `0` chunk writes.
- **Real validation:** Switching `GEMINI_EMBEDDING_MODEL` from `gemini-embedding-2` to `gemini-embedding-001` changed every card's FR-06 hash automatically and atomically replaced all `33` old chunks (`Chunks deleted: 33`, `Chunks written: 33`, `0` stale `gemini-embedding-2` chunks left behind).

### When to revisit
If future cards routinely split into many chunks (e.g. 5+ chunks per card) and embedding volume grows significantly, move to per-chunk hashing keyed by `(cardId, position)`.
