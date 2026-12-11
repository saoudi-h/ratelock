# @ratelock/elysia

## 0.1.1

### Patch Changes

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`796a080`](https://github.com/saoudi-h/ratelock/commit/796a08013dd191e4ae059821ebba233b5e581684) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Point the npm homepage at the documentation site instead of the repository.
  
  Fix token bucket refill accounting after a denial in the PostgreSQL engine (both drivers): a denied check no longer lets the next check refill the same elapsed time twice. The local engine now reports `tokens` and `refillTime` from the refilled count on denial.
  
  Fix a crash in the PostgreSQL token bucket when concurrent checks race to create the same key: the losing check now retries and reads the winner's row instead of dereferencing an empty result, and batch checks resolve missing keys the same way.
  
  Reject fractional `limit` and `capacity` values at limiter creation. Both must be positive integers, as the validation errors already stated.

## 0.1.0

### Minor Changes

- [#18](https://github.com/saoudi-h/ratelock/pull/18) [`e051240`](https://github.com/saoudi-h/ratelock/commit/e0512404f2aa132fc59e9b44db360c48efa6ad89) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Initial release: engine-agnostic rate limiting plugin for Elysia (>=1.1 <2), built on a global `onBeforeHandle` hook. Accepts any RateLock limiter instance or a lazy factory (deferred engine initialization). Dual-family headers (`RateLimit-*` RFC 9331 + legacy `X-RateLimit-*`, configurable), `Retry-After` on 429, `keyGenerator` override, Bun `requestIP` as default identifier.
