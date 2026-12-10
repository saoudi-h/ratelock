# RateLock

> A high-performance, extensible, and resilient rate limiting library for Node.js, Bun, and beyond.

[![Build Status](https://img.shields.io/github/actions/workflow/status/saoudi-h/ratelock/release.yml?branch=main&label=build)](https://github.com/saoudi-h/ratelock/actions)
[![License](https://img.shields.io/github/license/saoudi-h/ratelock)](https://github.com/saoudi-h/ratelock/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/@ratelock/local.svg)](https://www.npmjs.com/package/@ratelock/local)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%20%7C%20Bun-4476A4)](https://github.com/saoudi-h/ratelock)

## What is RateLock?

RateLock is a modern rate limiting solution built for the real world. Whether you're running a single server or a distributed fleet, RateLock provides the tools to protect your APIs from abuse while keeping your code clean and maintainable.

### Why another rate limiter?

Most rate limiting libraries force you into a one-size-fits-all architecture. RateLock takes a different approach: **each storage adapter is a first-class citizen**, designed to leverage the unique strengths of its backend — Redis Lua scripts for atomicity, Upstash REST for Edge deployments, PostgreSQL UPSERTs for consistency, and in-memory Maps for zero-overhead single-process apps. The same contracts run on Node.js and Bun, while the HTTP adapter also targets fetch-based Edge runtimes without Node.js shims.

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
- **Native Bun Redis client**: `@ratelock/redis` auto-detects Bun's built-in RedisClient (>= 1.4) — zero extra dependency, fastest measured path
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
