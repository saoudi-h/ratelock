---
"@ratelock/core": patch
"@ratelock/local": patch
"@ratelock/redis": patch
"@ratelock/upstash": patch
"@ratelock/postgres": patch
"@ratelock/express": patch
"@ratelock/fastify": patch
"@ratelock/hono": patch
"@ratelock/elysia": patch
"@ratelock/nestjs": patch
---

Point the npm homepage at the documentation site instead of the repository.

Fix token bucket refill accounting after a denial in the PostgreSQL engine (both drivers): a denied check no longer lets the next check refill the same elapsed time twice. The local engine now reports `tokens` and `refillTime` from the refilled count on denial.

Fix a crash in the PostgreSQL token bucket when concurrent checks race to create the same key: the losing check now retries and reads the winner's row instead of dereferencing an empty result, and batch checks resolve missing keys the same way.

Reject fractional `limit` and `capacity` values at limiter creation. Both must be positive integers, as the validation errors already stated.
