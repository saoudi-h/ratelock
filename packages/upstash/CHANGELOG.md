# @ratelock/upstash

## 0.3.0

### Minor Changes

- [#47](https://github.com/saoudi-h/ratelock/pull/47) [`b1ffd82`](https://github.com/saoudi-h/ratelock/commit/b1ffd820975c98506539f91741a4fc800fa227eb) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Checks now accept a `cost`: `check(id, cost)`, `checkBatch(ids, costs)` with one cost per identifier, and `peek(id, cost)` to ask whether a given cost would fit. The cost defaults to 1 and must be a positive integer; anything else throws a `RangeError` before state is touched.
  
  Costs are all-or-nothing on every strategy: when the remaining quota is smaller than the cost, the check is denied and nothing is consumed, so a later smaller check can still fit.
  
  One stored-state change comes with this: on the fixed and individual fixed window strategies, a denied check no longer increments the counter (previously the denying check could push the count to limit + 1). The `allowed`, `remaining`, and `reset` results for unit-cost checks are unchanged.
  
  The built-in policies forward costs: retry retries them, the cache keys denied results by (identifier, cost) and `invalidate`/`delete` evict every cost variant, and invalid costs fail fast instead of being retried or converted into fallback results.

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`ddddea1`](https://github.com/saoudi-h/ratelock/commit/ddddea14ca06f19c0948d9af5eedacac6e940c30) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Limiters now expose optional `peek(id)` and `delete(id)` methods alongside `check` and `checkBatch`.
  
  `peek` returns the same result shape as `check` for one identifier, without consuming any quota: `allowed` reports whether a check right now would pass. An unseen identifier peeks as a fresh quota.
  
  `delete` clears one identifier's state, so its next `check` starts from a full quota. Deleting an unknown identifier is a no-op.
  
  Both methods work through the built-in policies: `peek` retries like `check` and always reads live state (it bypasses the cache and the circuit breaker), `delete` retries too and evicts any cached entry for the identifier.

### Patch Changes

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`796a080`](https://github.com/saoudi-h/ratelock/commit/796a08013dd191e4ae059821ebba233b5e581684) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Point the npm homepage at the documentation site instead of the repository.
  
  Fix token bucket refill accounting after a denial in the PostgreSQL engine (both drivers): a denied check no longer lets the next check refill the same elapsed time twice. The local engine now reports `tokens` and `refillTime` from the refilled count on denial.
  
  Fix a crash in the PostgreSQL token bucket when concurrent checks race to create the same key: the losing check now retries and reads the winner's row instead of dereferencing an empty result, and batch checks resolve missing keys the same way.
  
  Reject fractional `limit` and `capacity` values at limiter creation. Both must be positive integers, as the validation errors already stated.

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`b8c2528`](https://github.com/saoudi-h/ratelock/commit/b8c25282f0febfd58e60be11adc1991575936b28) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Align sliding window result semantics across engines. `windowStart` is the oldest entry still in the window (or `now - windowMs` when empty), `windowEnd` and `reset` are exactly `windowStart + windowMs`: the moment the oldest entry leaves the window and a slot frees up.
  
  Redis and Upstash previously computed `windowEnd`/`reset` from the key TTL, which allowed checks refresh on every write, so the reported end drifted later than the oldest entry's expiry. PostgreSQL returned the pre-insert oldest entry, so a first allowed check reported `now - windowMs` instead of `now`.
  
  Also align window boundaries: an entry at exactly `now - windowMs` is now outside the sliding window in PostgreSQL (was counted), and an individual fixed window resets at exactly `start + windowMs` in PostgreSQL (was one tick late), matching the local and Redis engines.

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`4d231e0`](https://github.com/saoudi-h/ratelock/commit/4d231e0a7a52f91a7de9aa940f409d4875fc576a) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Sliding window checks in PostgreSQL are now atomic per key: concurrent checks can no longer admit more requests than the limit. Migrations also run in a real transaction on one pinned connection.
  
  Token bucket keys now expire after a full refill (`ceil(capacity / refillRate)`) instead of a fixed one hour, in PostgreSQL, Redis, and Upstash. A slow-refill bucket no longer resets to full prematurely.
  
  PostgreSQL cleanup deletes expired rows in bounded batches, and the sliding-window log is pruned by row expiry, which is safe when limiters with different windows share one table.
  
  Add `shouldRetry` to retry policies so callers can retry only errors that happen before the backend could have applied the check. Retrying an ambiguous failure counts the identifier twice.

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`552afc1`](https://github.com/saoudi-h/ratelock/commit/552afc195cdba2bd8d9fdc58c5ec56ab9e202cde) Thanks [@saoudi-h](https://github.com/saoudi-h)! - `invalidate(id)` from `withCache` now survives composition with the retry, circuit breaker, and fallback policies on factory-built limiters. Previously those wrappers dropped the method, so a limiter built with `cache` plus any other policy silently had no `invalidate` at runtime.
  
  The local engine also accepts the built-in `cache` policy option like the other engines, with the same semantics: denied results are cached for `ttlMs`, and the returned limiter exposes `invalidate(id)`.
- Updated dependencies [[`796a080`](https://github.com/saoudi-h/ratelock/commit/796a08013dd191e4ae059821ebba233b5e581684), [`b1ffd82`](https://github.com/saoudi-h/ratelock/commit/b1ffd820975c98506539f91741a4fc800fa227eb), [`b8c2528`](https://github.com/saoudi-h/ratelock/commit/b8c25282f0febfd58e60be11adc1991575936b28), [`ddddea1`](https://github.com/saoudi-h/ratelock/commit/ddddea14ca06f19c0948d9af5eedacac6e940c30), [`4d231e0`](https://github.com/saoudi-h/ratelock/commit/4d231e0a7a52f91a7de9aa940f409d4875fc576a), [`552afc1`](https://github.com/saoudi-h/ratelock/commit/552afc195cdba2bd8d9fdc58c5ec56ab9e202cde)]:
  - @ratelock/core@0.3.0

## 0.2.2

### Patch Changes

- [#35](https://github.com/saoudi-h/ratelock/pull/35) [`97c068e`](https://github.com/saoudi-h/ratelock/commit/97c068e619a531cb459fc1615d339b2ddac361a9) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Fix production documentation URL to https://ratelock-docs.vercel.app in package READMEs.
- Updated dependencies [[`97c068e`](https://github.com/saoudi-h/ratelock/commit/97c068e619a531cb459fc1615d339b2ddac361a9)]:
  - @ratelock/core@0.2.1

## 0.2.1

### Patch Changes

- [#33](https://github.com/saoudi-h/ratelock/pull/33) [`57a4d92`](https://github.com/saoudi-h/ratelock/commit/57a4d92767f94a71fe951e8f55d495181ca769c8) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Refine the package README to focus on consumer usage and remove contributor-only testing instructions.

## 0.2.0

### Minor Changes

- [#30](https://github.com/saoudi-h/ratelock/pull/30) [`aa78e9c`](https://github.com/saoudi-h/ratelock/commit/aa78e9c394a99bcd63251ebd803a6c95a911ce2f) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Add the Edge-compatible Upstash Redis adapter with fixed-window, sliding-window, token-bucket, and individual fixed-window strategies.
