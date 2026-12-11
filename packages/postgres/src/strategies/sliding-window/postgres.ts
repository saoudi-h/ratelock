import { resolveCosts, validateCost } from '@ratelock/core'

import { TABLE, buildKey, buildPeekResult, buildResult } from './shared'

type LogRow = {
    allowed: boolean
    remaining: number
    oldest_ts_ms: string | number
    now_ms: string | number
}

/** Normalise the `allowed` column across pg drivers (boolean / 't' / 1). */
function isAllowed(v: unknown): boolean {
    return (
        v === true || v === 't' || v === 1 || (typeof v === 'string' && v.toLowerCase() === 'true')
    )
}

/**
 * Single atomic CTE for postgres.js (tagged-template style — every runtime
 * value is sent as a parameter automatically by the driver).
 *
 * Semantics are identical to pg.ts: count in-window entries, conditional
 * INSERT, return oldest timestamp + whether the INSERT happened. The window
 * clock is the database server (`clock_timestamp()`), matching Redis `TIME`.
 */
const SQL_CHECK = (sql: any, key: string, windowMs: number, limit: number, cost: number) => sql`
WITH clock AS (
  SELECT clock_timestamp() AS now_ts
),
remain AS (
  SELECT count(*)::int AS cnt
  FROM ${sql(TABLE)}
  WHERE key = ${key} AND ts > (SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond')
),
oldest AS (
  SELECT ts FROM ${sql(TABLE)}
  WHERE key = ${key} AND ts > (SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond')
  ORDER BY ts ASC
  LIMIT 1
),
ins AS (
  INSERT INTO ${sql(TABLE)} (key, ts, expires_at)
  SELECT ${key}, (SELECT now_ts FROM clock), (SELECT now_ts FROM clock) + (${windowMs}::double precision * interval '1 millisecond') * 2
  FROM generate_series(1, ${cost}::int)
  WHERE (SELECT cnt FROM remain) + ${cost}::int <= ${limit}::int
  RETURNING 1
)
SELECT
  EXISTS (SELECT 1 FROM ins) AS allowed,
  GREATEST(0, ${limit} - (SELECT cnt FROM remain)
    - (CASE WHEN EXISTS (SELECT 1 FROM ins) THEN ${cost}::int ELSE 0 END))::int AS remaining,
  COALESCE(
    (extract(epoch FROM (SELECT ts FROM oldest)) * 1000)::bigint,
    CASE WHEN EXISTS (SELECT 1 FROM ins)
      THEN (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint
      ELSE (extract(epoch FROM ((SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond'))) * 1000)::bigint
    END
  )::bigint AS oldest_ts_ms,
  (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
`

/** Batch variant: one round-trip for N ids via unnest with ordinality. */
const SQL_CHECK_BATCH = (
    sql: any,
    keys: string[],
    windowMs: number,
    limit: number,
    costs: number[]
) => sql`
WITH clock AS (
  SELECT clock_timestamp() AS now_ts
),
input AS (
  SELECT * FROM unnest(${keys}::text[], ${costs}::int[]) WITH ORDINALITY AS t(key, cost, ord)
),
remain AS (
  SELECT i.ord, count(s.ts)::int AS cnt
  FROM input i
  LEFT JOIN ${sql(TABLE)} s
    ON s.key = i.key AND s.ts > (SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond')
  GROUP BY i.ord
),
oldest AS (
  SELECT i.ord, min(extract(epoch FROM s.ts) * 1000)::bigint AS oldest_ts_ms
  FROM input i
  LEFT JOIN ${sql(TABLE)} s
    ON s.key = i.key AND s.ts > (SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond')
  GROUP BY i.ord
),
ins AS (
  INSERT INTO ${sql(TABLE)} (key, ts, expires_at)
  SELECT i.key, (SELECT now_ts FROM clock), (SELECT now_ts FROM clock) + (${windowMs}::double precision * interval '1 millisecond') * 2
  FROM input i, generate_series(1, i.cost)
  WHERE (SELECT cnt FROM remain r WHERE r.ord = i.ord) + i.cost <= ${limit}
  RETURNING key
)
SELECT
  i.ord,
  EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key) AS allowed,
  GREATEST(0, ${limit} - COALESCE((SELECT cnt FROM remain r WHERE r.ord = i.ord), 0)
    - (CASE WHEN EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key) THEN i.cost ELSE 0 END))::int AS remaining,
  COALESCE(
    (SELECT oldest_ts_ms FROM oldest o WHERE o.ord = i.ord),
    CASE WHEN EXISTS (SELECT 1 FROM ins WHERE ins.key = i.key)
      THEN (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint
      ELSE (extract(epoch FROM ((SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond'))) * 1000)::bigint
    END
  )::bigint AS oldest_ts_ms,
  (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
FROM input i
ORDER BY i.ord
`

export function createPostgresCheck(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        // Serialize count+insert per key inside a transaction: concurrent
        // READ COMMITTED statements would otherwise both read count < limit
        // from the same snapshot and both insert.
        return sql.begin(async (tx: any) => {
            await tx`SELECT pg_advisory_xact_lock(hashtext(${key}))`
            const rows: LogRow[] = await SQL_CHECK(tx, key, windowMs, limit, cost)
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
        })
    }
}

export function createPostgresCheckBatch(
    sql: any,
    prefix: string,
    windowMs: number,
    limit: number
) {
    return async function checkBatch(ids: string[], costs?: number[]) {
        const resolved = resolveCosts(ids.length, costs)
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: the batch CTE inserts every input row in
            // one statement, so duplicate ids would all resolve against the
            // same pre-insert snapshot instead of accumulating per occurrence.
            const check = createPostgresCheck(sql, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (let i = 0; i < ids.length; i++) results.push(await check(ids[i]!, resolved[i]))
            return results
        }
        return sql.begin(async (tx: any) => {
            // Lock in sorted key order so concurrent batches cannot deadlock.
            for (const k of [...new Set(keys)].sort()) {
                await tx`SELECT pg_advisory_xact_lock(hashtext(${k}))`
            }
            const rows: (LogRow & { ord: number })[] = await SQL_CHECK_BATCH(
                tx,
                keys,
                windowMs,
                limit,
                resolved
            )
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
        })
    }
}

export function createPostgresPeek(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await sql`
            WITH clock AS (
              SELECT clock_timestamp() AS now_ts
            )
            SELECT
              count(*)::int AS cnt,
              COALESCE((extract(epoch FROM min(ts)) * 1000)::bigint, 0) AS oldest_ts_ms,
              (extract(epoch FROM (SELECT now_ts FROM clock)) * 1000)::bigint AS now_ms
            FROM ${sql(TABLE)}
            WHERE key = ${key} AND ts > (SELECT now_ts FROM clock) - (${windowMs}::double precision * interval '1 millisecond')
            -- ratelock-peek
        `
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

export function createPostgresDelete(sql: any, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await sql`DELETE FROM ${sql(TABLE)} WHERE key = ${key} -- ratelock-delete`
    }
}
