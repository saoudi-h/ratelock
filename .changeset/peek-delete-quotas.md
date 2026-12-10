---
"@ratelock/core": minor
"@ratelock/local": minor
"@ratelock/redis": minor
"@ratelock/upstash": minor
"@ratelock/postgres": minor
---

Limiters now expose optional `peek(id)` and `delete(id)` methods alongside `check` and `checkBatch`.

`peek` returns the same result shape as `check` for one identifier, without consuming any quota: `allowed` reports whether a check right now would pass. An unseen identifier peeks as a fresh quota.

`delete` clears one identifier's state, so its next `check` starts from a full quota. Deleting an unknown identifier is a no-op.

Both methods work through the built-in policies: `peek` retries like `check` and always reads live state (it bypasses the cache and the circuit breaker), `delete` retries too and evicts any cached entry for the identifier.
