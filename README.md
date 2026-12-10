# RateLock

> Rate limiting for Node.js, Bun, and Edge runtimes. Four strategies, four storage engines, one `check()` call.

[![npm version](https://img.shields.io/npm/v/@ratelock%2Flocal)](https://www.npmjs.com/package/@ratelock/local)
[![npm downloads](https://img.shields.io/npm/dm/@ratelock%2Flocal)](https://www.npmjs.com/package/@ratelock/local)

[![Build Status](https://img.shields.io/github/actions/workflow/status/saoudi-h/ratelock/release.yml?branch=main&label=build)](https://github.com/saoudi-h/ratelock/actions)
[![License](https://img.shields.io/github/license/saoudi-h/ratelock)](https://github.com/saoudi-h/ratelock/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/@ratelock/local.svg)](https://www.npmjs.com/package/@ratelock/local)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%20%7C%20Bun-4476A4)](https://github.com/saoudi-h/ratelock)

## What is RateLock?

RateLock checks an identifier against a limit and tells you whether to proceed. Local in-memory counters, Redis, Upstash over HTTP, or PostgreSQL underneath — the API stays the same.

### Why another rate limiter?

Most rate limiting libraries pick the storage model for you. RateLock keeps one `check()` API across backends: Redis runs Lua scripts for atomicity, Upstash talks HTTP for Edge deployments, PostgreSQL runs UPSERTs in the database you already have, and the local engine keeps counters in a `Map` for single-process apps. The same contracts run on Node.js and Bun, and the Upstash adapter needs no Node.js shims on fetch-based runtimes.

## Quick Start

```typescript
import { fixedWindow } from '@ratelock/local'

const limiter = await fixedWindow({
    limit: 100,
    windowMs: 60_000, // 1 minute
})

const result = await limiter.check('user:123')

if (!result.allowed) {
    return new Response('Too Many Requests', { status: 429 })
}
```

## Packages

| Package                                    | Description                       | Best For                          |
| ------------------------------------------ | --------------------------------- | --------------------------------- |
| [`@ratelock/local`](packages/local/)       | Zero-dependency in-memory adapter | Single-process apps, development  |
| [`@ratelock/redis`](packages/redis/)       | Redis adapter with Lua scripts    | Distributed systems, high traffic |
| [`@ratelock/upstash`](packages/upstash/)   | HTTP-native Upstash Redis adapter | Edge and serverless deployments   |
| [`@ratelock/postgres`](packages/postgres/) | PostgreSQL adapter with UPSERTs   | Apps already using Postgres       |
| [`@ratelock/express`](packages/express/)   | Express middleware                | Express apps                      |
| [`@ratelock/fastify`](packages/fastify/)   | Fastify plugin                    | Fastify apps                      |
| [`@ratelock/hono`](packages/hono/)         | Hono middleware                   | Hono apps, Edge workers           |
| [`@ratelock/elysia`](packages/elysia/)     | Elysia plugin                     | Elysia apps on Bun                |
| [`@ratelock/nestjs`](packages/nestjs/)     | NestJS module and guard           | NestJS apps                       |

## Core Features

- **Cross-runtime**: Same source on Node.js 22+ and Bun 1.1+, tested on every PR
- **Edge-ready Redis**: `@ratelock/upstash` uses the official HTTP client with no TCP or Node.js driver requirement
- **Native Bun Redis client**: `@ratelock/redis` auto-detects Bun's built-in RedisClient (>= 1.4), no extra dependency
- **4 rate limiting strategies**: Fixed Window, Sliding Window, Token Bucket, Individual Fixed Window
- **Built-in resilience**: Retry with backoff, circuit breaker, error policies, deny cache
- **TypeScript first**: Full type safety, no `any` leaks
- **Backend choice**: Redis (node-redis or ioredis), Upstash REST, or PostgreSQL (pg or porsager/postgres)
- **Batch operations**: Check multiple identifiers in a single call

## Documentation

For full documentation, guides, and API reference, visit **[ratelock-docs.vercel.app](https://ratelock-docs.vercel.app)**.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

## Other projects

Related open-source projects by [Hakim Saoudi](https://github.com/saoudi-h):

- [Postdot](https://postdot.app/?utm_source=github&utm_medium=readme&utm_campaign=ratelock): self-hosted social publishing for you and your agents
- [Solar Icons](https://solar-icons.dev/?utm_source=github&utm_medium=readme&utm_campaign=ratelock): an icon catalogue in six styles, with packages for major frameworks
- [tw-screens](https://github.com/saoudi-h/tw-screens): responsive breakpoint hooks inspired by Tailwind CSS
- [Autonomos](https://github.com/saoudi-h/autonomos): a protocol that gives AI coding agents structured project context
- [Tala Tools](https://github.com/saoudi-h/tala-tools): shared lint, format, TypeScript and build configurations

## License

[MIT](./LICENSE) — Hakim Saoudi
