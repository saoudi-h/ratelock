---
"@ratelock/postgres": patch
"@ratelock/core": patch
"@ratelock/redis": patch
"@ratelock/upstash": patch
---

Sliding window checks in PostgreSQL are now atomic per key: concurrent checks can no longer admit more requests than the limit. Migrations also run in a real transaction on one pinned connection.

Token bucket keys now expire after a full refill (`ceil(capacity / refillRate)`) instead of a fixed one hour, in PostgreSQL, Redis, and Upstash. A slow-refill bucket no longer resets to full prematurely.

PostgreSQL cleanup deletes expired rows in bounded batches, and the sliding-window log is pruned by row expiry, which is safe when limiters with different windows share one table.

Add `shouldRetry` to retry policies so callers can retry only errors that happen before the backend could have applied the check. Retrying an ambiguous failure counts the identifier twice.
