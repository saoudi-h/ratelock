---
name: "ratelock"
type: "project"
status: "active"
---
# AGENT CONTEXT: ratelock

## 🧠 Context & Objectives

RateLock is a high-performance, extensible rate limiting library for Node.js, Bun, and serverless/Edge HTTP runtimes (same contracts, transport-specific adapters). Monorepo publishing `@ratelock/core`, `@ratelock/local`, `@ratelock/redis`, `@ratelock/upstash`, `@ratelock/postgres`; plus private tooling (`@ratelock/redis-common`, `@ratelock/test-utils`, `@ratelock/vitest`, `@ratelock/bench`) and a docs app.

**Architecture:** core holds only contracts + composable resilience decorators (`withCache`, `withRetry`, `withCircuitBreaker`, `withFallback`) around the `Limiter<T>` interface (`check` / `checkBatch` / optional `destroy`). Each engine package exports one async factory per strategy (`fixedWindow`, `slidingWindow`, `tokenBucket`, `individualFixedWindow`) returning a decorated `Limiter<T>`. Cross-engine behavioral parity is enforced by contract tests in `packages/test-utils/src/contracts/*`, run against every engine. Users never install `@ratelock/core` directly; engines re-export its decorators.

## ⚙️ Workflow & Preferences

- **Commits:** Conventional Commits, enforced by husky `commit-msg` (commitlint). Allowed types: build, chore, ci, docs, feat, fix, perf, refactor, revert, style, test.
- **Versioning:** pre-1.0 policy: the second digit is the effective major. Features ship as **patch** changesets by default; never bump the minor without an explicit maintainer decision. Breaking changes wait for the 1.0 train.
- **Changesets:** required for user-facing changes. No root `changeset` script; use `pnpm exec changeset`. Tooling-only migrations (lint/format/build/typecheck tooling) get NO changeset unless the built output observably changes — dist is bundler-generated and regenerates declarations, so source formatting never reaches consumers. Verify before bumping, don't bump on principle.
- **Definition of done (per CONTRIBUTING.md):** `pnpm build && pnpm lint && pnpm typecheck && pnpm test` all pass.
- **Cross-runtime policy:** a test passing on Node but failing on Bun is a real bug, not a flake.
- **Integration tests** (Redis/Postgres via Docker/testcontainers) run Node-only; Bun CI runs mock suites only.
- **Language:** English in code and protocol artifacts.
- **Project voice:** read `PERSONA.md` before drafting or revising prose for people: docs, README files, issues, replies, and pull request descriptions.

## 🏗 Stack & Architecture

- **Tooling:** Node 26 LTS (`.nvmrc`), pnpm@12 workspaces + Turborepo; TypeScript strict via `@tala-tools/tsconfig`, typechecked with the native `tsc` from **TypeScript 7** (maintainer-approved migration; tsdown dts + full DoD verified on TS 7.0.2). Builds via tsdown (ESM+CJS dual, publint on build); lint/format via **oxlint + oxfmt** through shared `@tala-tools/oxlint` / `@tala-tools/oxfmt` presets (root configs; `apps/docs` overrides with tailwind). Canonical pipeline order is **format first, lint last** (`oxfmt --write` → `oxlint --fix`): better-tailwindcss owns the final className shape in docs, so a couple of docs files intentionally keep the plugin's wrapping and are reported by `oxfmt --check`; lint is the gated tool and stays green. Vitest 5 with workspace projects composed from `@ratelock/vitest`; husky + lint-staged on pre-commit; Changesets v3 + GitHub Actions publish from main.
- **Docs app:** TanStack Start + Fumadocs MDX (full prerender + Nitro Vercel output), deployed on Vercel as `ratelock-docs.vercel.app`.
- **CI gates (`.github/workflows/ci.yml`):** unit tests on Node + Bun matrix; then build → lint → typecheck → publint over the published packages (`packages/{core,local,redis,upstash,postgres}`). cspell is not in CI. Upstash real-service integration remains opt-in and is not a PR gate.

## 📁 Key Directories

| Path | Description |
|------|-------------|
| `packages/core` | Contracts (`Limiter<T>`, result/option types), decorators, errors, validators |
| `packages/local` | In-memory engine (zero deps, browser-safe) |
| `packages/redis` | Redis engine, Lua scripts, dual driver (node-redis / ioredis) |
| `packages/redis-common` | Private transport-neutral Lua strategy implementation shared by Redis adapters |
| `packages/upstash` | Edge/serverless Upstash Redis REST adapter |
| `packages/postgres` | Postgres engine, UPSERTs, drivers under `src/drivers/`, `migrations.ts`, `cleanup.ts` |
| `packages/test-utils` | Contract test suites asserting parity across engines |
| `packages/vitest` | Shared Vitest configs (base preset, workspace project globs) |
| `packages/bench` | Benchmark harness vs `rate-limiter-flexible`, docker compose for full runs |
| `apps/docs` | Documentation site (Fumadocs MDX content in `content/docs/`) |
| `.autonomos/` | Agent Protocol files |

## ⚠️ Known Constraints

- Root `pnpm test` starts Vitest in **watch mode**; use `vitest run` or `pnpm test:coverage` for one-shot. Turbo `test` has no `dependsOn: build`; build before testing.
- Docs app needs `VITE_*` / `GITHUB_APP_*` values locally (`.env.local`, see `apps/docs/.env.example`); builds without them succeed but ship without analytics and feedback.
- Non-default ports for integration infra: Redis **6380**, PostgreSQL **5434** (docker-compose inside package dirs). Intentional, test-only: avoids conflicts with other projects running on the maintainer's machine; do not "normalize" back to 6379/5432.
- Published packages use Changesets (`release.yml` on main); private shared packages are never published. Keep changesets flowing for user-facing changes.
- Untracked stale `dist/` and `coverage/` dirs may exist in packages; do not trust them as current state.
