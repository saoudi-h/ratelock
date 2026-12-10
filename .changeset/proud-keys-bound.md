---
"@ratelock/local": patch
---

Enforce the local store bound on every insert and evict least-recently-used keys. Previously the bound was only approached by an amortized sweep that evicted a single key per pass, so the store could exceed `maxSize` indefinitely under a flood of distinct identifiers, and the eviction was FIFO by first insertion despite being documented as LRU.

Active keys now refresh their recency on every check (allowed or denied), and inserting beyond `maxSize` evicts LRU entries until the bound holds. Note the remaining exposure, now documented: a flood of fresh identifiers can still evict established keys, whose counters restart from zero. Raise `maxSize` or use Redis/PostgreSQL for hostile identifier spaces.
