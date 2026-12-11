# @ratelock/nestjs

## 0.1.1

### Patch Changes

- [#45](https://github.com/saoudi-h/ratelock/pull/45) [`796a080`](https://github.com/saoudi-h/ratelock/commit/796a08013dd191e4ae059821ebba233b5e581684) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Point the npm homepage at the documentation site instead of the repository.
  
  Fix token bucket refill accounting after a denial in the PostgreSQL engine (both drivers): a denied check no longer lets the next check refill the same elapsed time twice. The local engine now reports `tokens` and `refillTime` from the refilled count on denial.
  
  Fix a crash in the PostgreSQL token bucket when concurrent checks race to create the same key: the losing check now retries and reads the winner's row instead of dereferencing an empty result, and batch checks resolve missing keys the same way.
  
  Reject fractional `limit` and `capacity` values at limiter creation. Both must be positive integers, as the validation errors already stated.

## 0.1.0

### Minor Changes

- [#22](https://github.com/saoudi-h/ratelock/pull/22) [`b4551b4`](https://github.com/saoudi-h/ratelock/commit/b4551b4f41a2e204541502d775460bfc03338d78) Thanks [@saoudi-h](https://github.com/saoudi-h)! - Initial release: engine-agnostic rate limiting module for NestJS 10 and 11. `RatelockModule.forRoot/forRootAsync` registers a global `APP_GUARD` (Express and Fastify adapters supported); routes opt out with `@SkipRateLimit()`. Accepts any RateLock limiter instance or a lazy factory. Dual-family headers (`RateLimit-*` RFC 9331 + legacy `X-RateLimit-*`, configurable), `Retry-After` on denial, `keyGenerator` override, `req.ip` as default identifier honoring trust-proxy settings.
