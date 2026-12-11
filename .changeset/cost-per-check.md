---
"@ratelock/core": minor
"@ratelock/local": minor
"@ratelock/redis": minor
"@ratelock/upstash": minor
"@ratelock/postgres": minor
---

Checks now accept a `cost`: `check(id, cost)`, `checkBatch(ids, costs)` with one cost per identifier, and `peek(id, cost)` to ask whether a given cost would fit. The cost defaults to 1 and must be a positive integer; anything else throws a `RangeError` before state is touched.

Costs are all-or-nothing on every strategy: when the remaining quota is smaller than the cost, the check is denied and nothing is consumed, so a later smaller check can still fit.

One stored-state change comes with this: on the fixed and individual fixed window strategies, a denied check no longer increments the counter (previously the denying check could push the count to limit + 1). The `allowed`, `remaining`, and `reset` results for unit-cost checks are unchanged.

The built-in policies forward costs: retry retries them, the cache keys denied results by (identifier, cost) and `invalidate`/`delete` evict every cost variant, and invalid costs fail fast instead of being retried or converted into fallback results.
