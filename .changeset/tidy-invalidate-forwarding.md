---
"@ratelock/core": patch
"@ratelock/local": patch
"@ratelock/redis": patch
"@ratelock/upstash": patch
"@ratelock/postgres": patch
---

`invalidate(id)` from `withCache` now survives composition with the retry, circuit breaker, and fallback policies on factory-built limiters. Previously those wrappers dropped the method, so a limiter built with `cache` plus any other policy silently had no `invalidate` at runtime.

The local engine also accepts the built-in `cache` policy option like the other engines, with the same semantics: denied results are cached for `ttlMs`, and the returned limiter exposes `invalidate(id)`.
