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

## 2. Why StillTrue Prefers No Answer to a Stale Answer (FR-13)

**Decision:** Compute card review state (`CURRENT`, `DUE`, `QUARANTINED`) **at query time** using the `Africa/Lagos` calendar date rather than storing a cached status column. When the best matching chunk is `QUARANTINED` (`today > lastConfirmedAt + reviewIntervalDays + graceDays`), StillTrue immediately returns the fixed stale message instead of answering — even if a lower-ranked current chunk also matched. When the best match is fresh, any lower-ranked quarantined chunks are stripped before generation.

### Business evidence (`docs/business-notes.md`)
- **Wrong money answers carry direct responsibility:** The lead developer stated that if the business or its agent gives wrong information and a member acts on it, the business bears responsibility — and where money is involved, it may have to refund or compensate the person.
- **Rules change frequently:** New features and rule updates happen often (for example, referral links originally appeared 30 days after registration and later changed to 25 days; Terms and Conditions changed over time; running accounts were introduced).
- **Silent staleness is dangerous:** Even if an automated ingestion job runs every day, it cannot detect a product rule change that nobody reported. A review date plus grace period puts a hard ceiling on how long an unconfirmed answer can remain live.

### Trade-offs
- **Cost:** Valid information whose owner forgets to confirm on time becomes temporarily unavailable after its grace period, sending the user to official support instead.
- **Benefit:** Eliminates confident, outdated money answers when confirmation lapses, and recovers **immediately** with zero re-embedding as soon as an `ADMIN` confirms the card (FR-15) because state is computed live from `lastConfirmedAt`.

### Why `Africa/Lagos` date
The Cooperative operates in Nigeria (`UTC+1`). Computing both the PostgreSQL query (`(now() AT TIME ZONE 'Africa/Lagos')::date`) and the shared helper (`getLagosTodayIso()`) in `Africa/Lagos` ensures cards transition consistently at local midnight instead of one hour late in UTC.

