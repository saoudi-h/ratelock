---
"@ratelock/postgres": patch
"@ratelock/core": patch
"@ratelock/redis": patch
"@ratelock/upstash": patch
---

Align sliding window result semantics across engines. `windowStart` is the oldest entry still in the window (or `now - windowMs` when empty), `windowEnd` and `reset` are exactly `windowStart + windowMs`: the moment the oldest entry leaves the window and a slot frees up.

Redis and Upstash previously computed `windowEnd`/`reset` from the key TTL, which allowed checks refresh on every write, so the reported end drifted later than the oldest entry's expiry. PostgreSQL returned the pre-insert oldest entry, so a first allowed check reported `now - windowMs` instead of `now`.

Also align window boundaries: an entry at exactly `now - windowMs` is now outside the sliding window in PostgreSQL (was counted), and an individual fixed window resets at exactly `start + windowMs` in PostgreSQL (was one tick late), matching the local and Redis engines.
