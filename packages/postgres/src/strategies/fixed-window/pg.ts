import { resolveCosts, validateCost } from '@ratelock/core'

import type { PgDriver } from '../../drivers/types'
import { TABLE, buildKey, parseRow } from './shared'

// Next epoch-aligned window start, computed on the database server clock
// (`date_bin` from the epoch origin mirrors floor(now / windowMs) * windowMs
// in JS, matching the other engines). Params: $1 key(s), $2 windowMs,
// $3 limit, $4 cost (single) / $4 costs (batch).
const NEXT_WINDOW_START = `date_bin($2::double precision * interval '1 millisecond', clock_timestamp(), TIMESTAMPTZ 'epoch') + ($2::double precision * interval '1 millisecond')`
const NEXT_WINDOW_START_BATCH = `date_bin($2::double precision * interval '1 millisecond', clock_timestamp(), TIMESTAMPTZ 'epoch') + ($2::double precision * interval '1 millisecond')`

// Fit-or-nothing: the cost is added only when it fits entirely, so the count
// never exceeds the limit and a denial consumes nothing. `allowed` depends
// on the pre-upsert count, which RETURNING cannot see, so check reads the
// row first with SELECT ... FOR UPDATE. The two statements must share a
// transaction for the lock to serialize concurrent checks: a locking SELECT
// inside the same statement as the modifying CTE returns no rows at all
// (Postgres executes data-modifying CTEs against a snapshot the locking
// read cannot lock against), which is why this is two statements.
const sqlPrev = `SELECT count, expires_at FROM ${TABLE} WHERE key = $1 FOR UPDATE`

const sqlCheck = `INSERT INTO ${TABLE} (key, count, expires_at)
             VALUES ($1, CASE WHEN $4::int <= $3::int THEN $4::int ELSE 0 END, ${NEXT_WINDOW_START})
             ON CONFLICT (key) DO UPDATE SET
               count = CASE
                 WHEN ${TABLE}.expires_at <= clock_timestamp() THEN (CASE WHEN $4::int <= $3::int THEN $4::int ELSE 0 END)
                 WHEN ${TABLE}.count + $4::int <= $3::int THEN ${TABLE}.count + $4::int
                 ELSE ${TABLE}.count
               END,
               expires_at = CASE
                 WHEN ${TABLE}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START}
                 ELSE ${TABLE}.expires_at
               END
             RETURNING count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms,
               (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms`

const sqlPrevBatch = `SELECT t.key, t.count, t.expires_at FROM ${TABLE} t WHERE t.key = ANY($1) FOR UPDATE`

// EXCLUDED.count carries the proposed count: the cost when it fits a fresh
// window, 0 when it does not. The in-window branch can therefore add
// EXCLUDED.count unconditionally when the sum fits: with an oversized cost
// it adds 0, leaving the count unchanged, exactly like a denial.
const sqlCheckBatch = `WITH input AS (
                   SELECT * FROM unnest($1::text[], $4::int[]) AS t(key, cost)
                 ),
                 upserts AS (
                   INSERT INTO ${TABLE} (key, count, expires_at)
                   SELECT i.key, CASE WHEN i.cost <= $3 THEN i.cost ELSE 0 END, ${NEXT_WINDOW_START_BATCH}
                   FROM input i
                   ON CONFLICT (key) DO UPDATE SET
                     count = CASE
                       WHEN ${TABLE}.expires_at <= clock_timestamp() THEN EXCLUDED.count
                       WHEN ${TABLE}.count + EXCLUDED.count <= $3 THEN ${TABLE}.count + EXCLUDED.count
                       ELSE ${TABLE}.count
                     END,
                     expires_at = CASE
                       WHEN ${TABLE}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START_BATCH}
                       ELSE ${TABLE}.expires_at
                     END
                   RETURNING key, count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms,
                     (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms
                 )
                 SELECT * FROM upserts`

export function createPgCheck(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const run = async (q: PgDriver) => {
            const prevRows = await q.query<{ count: number; expires_at: string }>(sqlPrev, [key])
            const rows = await q.query<{
                count: number
                reset_ms: string | number
                now_ms: string | number
            }>(sqlCheck, [key, windowMs, limit, cost])
            const row = rows[0]!
            const { count, resetMs } = parseRow(row)
            const prev = prevRows[0]
            const allowed =
                !prev || new Date(prev.expires_at).getTime() <= Number(row.now_ms)
                    ? cost <= limit
                    : Number(prev.count) + cost <= limit
            return {
                allowed,
                remaining: Math.max(0, limit - count),
                reset: resetMs,
            }
        }
        // Without transaction support the lock only spans the SELECT, so
        // concurrent checks on one key can both pass the pre-read; the
        // stored count still never exceeds the limit (upsert-side CASE),
        // only the reported `allowed` can lag. Same fallback posture as
        // the sliding-window advisory lock.
        return drv.transaction ? drv.transaction(run) : run(drv)
    }
}

export function createPgCheckBatch(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function checkBatch(ids: string[], costs?: number[]) {
        const resolved = resolveCosts(ids.length, costs)
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPgCheck(drv, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (let i = 0; i < ids.length; i++) results.push(await check(ids[i]!, resolved[i]))
            return results
        }
        const run = async (q: PgDriver) => {
            const prevRows = await q.query<{
                key: string
                count: number
                expires_at: string
            }>(sqlPrevBatch, [keys])
            const rows = await q.query<{
                key: string
                count: number
                reset_ms: string | number
                now_ms: string | number
            }>(sqlCheckBatch, [keys, windowMs, limit, resolved])
            const prevMap = new Map(prevRows.map(r => [r.key, r]))
            const rowMap = new Map(rows.map(r => [r.key, r]))
            return keys.map((key, i) => {
                const row = rowMap.get(key)!
                const { count, resetMs } = parseRow(row)
                const prev = prevMap.get(key)
                const cost = resolved[i]!
                const allowed =
                    !prev || new Date(prev.expires_at).getTime() <= Number(row.now_ms)
                        ? cost <= limit
                        : Number(prev.count) + cost <= limit
                return {
                    allowed,
                    remaining: Math.max(0, limit - count),
                    reset: resetMs,
                }
            })
        }
        return drv.transaction ? drv.transaction(run) : run(drv)
    }
}

// Read-only: the LEFT JOIN always returns one row so `now_ms` comes from the
// server clock even for a missing key. A stale row (expires_at <= now) reads
// as a fresh window, exactly like the upsert in check.
const sqlPeek = `SELECT t.count,
                        (extract(epoch from t.expires_at) * 1000)::bigint as reset_ms,
                        (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms
                 FROM (SELECT clock_timestamp() AS now_ts) c
                 LEFT JOIN ${TABLE} t ON t.key = $1 -- ratelock-peek`

export function createPgPeek(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await drv.query<{
            count: number | null
            reset_ms: string | number | null
            now_ms: string | number
        }>(sqlPeek, [key])
        const row = rows[0]!
        const nowMs = Number(row.now_ms)
        const fresh = row.count != null && row.reset_ms != null && Number(row.reset_ms) > nowMs
        const count = fresh ? Number(row.count) : 0
        const reset = fresh
            ? Number(row.reset_ms)
            : Math.floor(nowMs / windowMs) * windowMs + windowMs
        return {
            allowed: count + cost <= limit,
            remaining: Math.max(0, limit - count),
            reset,
        }
    }
}

export function createPgDelete(drv: PgDriver, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await drv.query(`DELETE FROM ${TABLE} WHERE key = $1 -- ratelock-delete`, [key])
    }
}
