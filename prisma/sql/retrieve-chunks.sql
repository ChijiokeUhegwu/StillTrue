-- Reference retrieval query from PRD section 10
-- Parameters:
--   $1: question vector (vector(768))
--   $2: distance threshold (float)
--   $3: top K (int)
--   $4: embedding model (text)
SELECT c.id, c."cardId", c.text, k.title, k."lastConfirmedAt",
       c.embedding <=> $1::vector AS distance,
       (now() AT TIME ZONE 'Africa/Lagos')::date
         > k."lastConfirmedAt" + k."reviewIntervalDays" + k."graceDays" AS quarantined
FROM "Chunk" c
JOIN "Card" k ON k.id = c."cardId"
WHERE k.status = 'APPROVED'
  AND c."embeddingModel" = $4
  AND c.embedding <=> $1::vector <= $2
ORDER BY c.embedding <=> $1::vector
LIMIT $3;
