import { resolveCosts, validateCost } from '@ratelock/core'

import type { PgDriver } from '../../drivers/types'
import { TABLE, buildKey, buildPeekResult, buildResult } from './shared'

type LogRow = {
    allowed: boolean
    remaining: number
    oldest_ts_ms: string | number
    now_ms: string | number
}

/**
 * The `pg` driver returns booleans as `false`/`true`, but some Postgres
 * configurations and the postgres.js driver can return the text `'t'`/`'f'`
 * or the integer `0`/`1`. Normalise to a JS boolean.
 */
function isAllowed(v: unknown): boolean {
    return (
        v === true || v === 't' || v === 1 || (typeof v === 'string' && v.toLowerCase() === 'true')
    )
}

/**
 * Single atomic CTE. Mirrors what the Redis Lua script does:
 *   1. ZREMRANGEBYSCORE (prune) — delegated to the async cleanup timer
 *      (cleanup.ts), NOT inlined. This is what makes our implementation
 *      cheaper than a naive SQL port of the ZSET script: under load, the
 *      cheaper per-op path matters more than instant stale-row eviction.
 *   2. ZCARD key (count entries in window) — done via index range scan.
 *   3. ZADD (conditional INSERT if count < limit).
 *   4. ZRANGE 0 0 WITHSCORES (oldest timestamp) — returned for windowStart.
 *
 * The window clock is the database server (`clock_timestamp()`), matching
 * Redis `TIME`: a skewed application clock cannot shift window boundaries.
 *
 * Parameters:
 *   $1 = key
 *   $2 = windowMs
 *   $3 = limit
 *   $4 = cost (number of log entries to add when the cost fits entirely)
 */
const SQL_CHECK = `
WITH clock AS (
  SELECT clock_timestamp() AS now_ts
),
remain AS (
  SELECT count(*)::int AS cnt
  FROM ${TABLE}
  WHERE key = $1 AND ts > (SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond')
),
oldest AS (
  SELECT ts FROM ${TABLE}
  WHERE key = $1 AND ts > (SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond')
  ORDER BY ts ASC
  LIMIT 1
),
ins AS (
  INSERT INTO ${TABLE} (key, ts, expires_at)
  SELECT $1, (SELECT now_ts FROM clock), (SELECT now_ts FROM clock) + ($2::double precision * interval '1 millisecond') * 2
  FROM generate_series(1, $4::int)
  WHERE (SELECT cnt FROM remain) + $4::int <= $3::int
  RETURNING 1
)
SELECT
  EXISTS (SELECT 1 FROM ins) AS allowed,
  GREATEST(0, $3 - (SELECT cnt FROM remain)
    - (CASE WHEN EXISTS (SELECT 1 FROM ins) THEN $4::int ELSE 0 END))::int AS remaining,
  COALESCE(
    (extract(epoch FROM (SELECT ts FROM oldest)) * 1000)::bigint,
    CASE WHEN EXISTS (SELECT 1 FROM ins)
      THEN (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint
      ELSE (extract(epoch FROM ((SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond'))) * 1000)::bigint
    END
  )::bigint AS oldest_ts_ms,
  (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
`

/**
 * Batch variant — identical semantics, but operates on a list of keys in
 * a single round-trip via `unnest`. Mirrors the counter-based checkBatch
 * commitment: one network request for N ids.
 *
 * Each CTE reads/writes per-key independently (no key cross-contamination),
 * perfect ordering of (key, ts) within each per-key range scan.
 */
const SQL_CHECK_BATCH = `
WITH clock AS (
  SELECT clock_timestamp() AS now_ts
),
input AS (
  SELECT * FROM unnest($1::text[], $4::int[]) WITH ORDINALITY AS t(key, cost, ord)
),
remain AS (
  SELECT i.ord, count(s.ts)::int AS cnt
  FROM input i
  LEFT JOIN ${TABLE} s
    ON s.key = i.key AND s.ts > (SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond')
  GROUP BY i.ord
),
oldest AS (
  SELECT i.ord, min(extract(epoch FROM s.ts) * 1000)::bigint AS oldest_ts_ms
  FROM input i
  LEFT JOIN ${TABLE} s
    ON s.key = i.key AND s.ts > (SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond')
  GROUP BY i.ord
),
ins AS (
  INSERT INTO ${TABLE} (key, ts, expires_at)
  SELECT i.key, (SELECT now_ts FROM clock), (SELECT now_ts FROM clock) + ($2::double precision * interval '1 millisecond') * 2
  FROM input i, generate_series(1, i.cost)
  WHERE (SELECT cnt FROM remain r WHERE r.ord = i.ord) + i.cost <= $3
  RETURNING key
)
SELECT
  i.ord,
  EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key) AS allowed,
  GREATEST(0, $3 - COALESCE((SELECT cnt FROM remain r WHERE r.ord = i.ord), 0)
    - (CASE WHEN EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key) THEN i.cost ELSE 0 END))::int AS remaining,
  COALESCE(
    (SELECT oldest_ts_ms FROM oldest o WHERE o.ord = i.ord),
    CASE WHEN EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key)
      THEN (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint
      ELSE (extract(epoch FROM ((SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond'))) * 1000)::bigint
    END
  )::bigint AS oldest_ts_ms,
  (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
FROM input i
ORDER BY i.ord
`

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtext($1))'

export function createPgCheck(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const run = async (q: PgDriver) => {
            // Serialize count+insert per key: concurrent READ COMMITTED statements
            // would otherwise both read count < limit from the same snapshot.
            // Falls back to a plain query (no serialization) for custom drivers
            // without transaction support.
            await q.query(LOCK_SQL, [key])
            const rows = await q.query<LogRow>(SQL_CHECK, [key, windowMs, limit, cost])
            const row = rows[0]!
            const allowed = isAllowed(row.allowed)
            const remaining = Number(row.remaining)
            const oldestTs = Number(row.oldest_ts_ms)
            return buildResult(
                limit - remaining - (allowed ? cost : 0),
                oldestTs,
                Number(row.now_ms),
                windowMs,
                limit,
                allowed,
                cost
            )
        }
        return drv.transaction ? drv.transaction(run) : run(drv)
    }
}

export function createPgCheckBatch(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function checkBatch(ids: string[], costs?: number[]) {
        const resolved = resolveCosts(ids.length, costs)
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: the batch CTE inserts every input row in
            // one statement, so duplicate ids would all resolve against the
            // same pre-insert snapshot instead of accumulating per occurrence.
            const check = createPgCheck(drv, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (let i = 0; i < ids.length; i++) results.push(await check(ids[i]!, resolved[i]))
            return results
        }
        const run = async (q: PgDriver) => {
            // Lock in sorted key order so concurrent batches cannot deadlock.
            for (const k of [...new Set(keys)].sort()) {
                await q.query(LOCK_SQL, [k])
            }
            const rows = await q.query<LogRow & { ord: number }>(SQL_CHECK_BATCH, [
                keys,
                windowMs,
                limit,
                resolved,
            ])
            // rows are ordered by ord, so they map 1:1 to ids
            return rows.map((row, i) => {
                const allowed = isAllowed(row.allowed)
                const remaining = Number(row.remaining)
                const oldestTs = Number(row.oldest_ts_ms)
                const cost = resolved[i]!
                return buildResult(
                    limit - remaining - (allowed ? cost : 0),
                    oldestTs,
                    Number(row.now_ms),
                    windowMs,
                    limit,
                    allowed,
                    cost
                )
            })
        }
        return drv.transaction ? drv.transaction(run) : run(drv)
    }
}

// Read-only aggregate over in-window entries (ts > now - windowMs, same
// boundary as check). The aggregate always returns one row; oldest_ts_ms is
// 0 when the window is empty.
const SQL_PEEK = `
WITH clock AS (
  SELECT clock_timestamp() AS now_ts
)
SELECT
  count(*)::int AS cnt,
  COALESCE((extract(epoch FROM min(ts)) * 1000)::bigint, 0) AS oldest_ts_ms,
  (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
FROM ${TABLE}
WHERE key = $1 AND ts > (SELECT now_ts FROM clock) - ($2::double precision * interval '1 millisecond')
-- ratelock-peek
`

export function createPgPeek(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await drv.query<{
            cnt: number
            oldest_ts_ms: string | number
            now_ms: string | number
        }>(SQL_PEEK, [key, windowMs])
        const row = rows[0]!
        return buildPeekResult(
            Number(row.cnt),
            Number(row.oldest_ts_ms),
            Number(row.now_ms),
            windowMs,
            limit,
            cost
        )
    }
}

export function createPgDelete(drv: PgDriver, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await drv.query(`DELETE FROM ${TABLE} WHERE key = $1 -- ratelock-delete`, [key])
    }
}
