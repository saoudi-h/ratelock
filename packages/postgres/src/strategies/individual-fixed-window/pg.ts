import { resolveCosts, validateCost } from '@ratelock/core'

import type { PgDriver } from '../../drivers/types'
import { TABLE, buildKey, buildResult, parseIndividualRow } from './shared'

// Params: $1 key(s), $2 interval, $3 limit, $4 cost (single) / costs (batch).
// Fit-or-nothing like fixed-window: read the row FOR UPDATE first, then
// upsert, in one transaction when the driver supports it, so the lock
// serializes concurrent checks. `allowed` derives from the pre-upsert count
// because RETURNING only sees post-update values.
const sqlPrev = `SELECT count, window_start FROM ${TABLE} WHERE key = $1 FOR UPDATE`

const sqlCheck = `INSERT INTO ${TABLE} (key, count, window_start, expires_at)
             VALUES ($1, CASE WHEN $4::int <= $3::int THEN $4::int ELSE 0 END, NOW(), NOW() + $2::interval)
             ON CONFLICT (key) DO UPDATE SET
               window_start = CASE
                 WHEN ${TABLE}.window_start <= NOW() - $2::interval
                 THEN NOW() ELSE ${TABLE}.window_start
               END,
               count = CASE
                 WHEN ${TABLE}.window_start <= NOW() - $2::interval
                 THEN (CASE WHEN $4::int <= $3::int THEN $4::int ELSE 0 END)
                 WHEN ${TABLE}.count + $4::int <= $3::int THEN ${TABLE}.count + $4::int
                 ELSE ${TABLE}.count
               END,
               expires_at = CASE
                 WHEN ${TABLE}.window_start <= NOW() - $2::interval
                 THEN NOW() + $2::interval
                 ELSE ${TABLE}.expires_at
               END
             RETURNING count, window_start, expires_at,
               (extract(epoch from NOW()) * 1000)::bigint as now_ms`

const sqlPrevBatch = `SELECT t.key, t.count, t.window_start FROM ${TABLE} t WHERE t.key = ANY($1) FOR UPDATE`

const sqlCheckBatch = `WITH input AS (
                   SELECT * FROM unnest($1::text[], $4::int[]) AS t(key, cost)
                 ),
                 upserts AS (
                   INSERT INTO ${TABLE} (key, count, window_start, expires_at)
                   SELECT i.key, CASE WHEN i.cost <= $3 THEN i.cost ELSE 0 END, NOW(), NOW() + $2::interval
                   FROM input i
                   ON CONFLICT (key) DO UPDATE SET
                     window_start = CASE
                       WHEN ${TABLE}.window_start <= NOW() - $2::interval
                       THEN NOW() ELSE ${TABLE}.window_start
                     END,
                     count = CASE
                       WHEN ${TABLE}.window_start <= NOW() - $2::interval
                       THEN EXCLUDED.count
                       WHEN ${TABLE}.count + EXCLUDED.count <= $3 THEN ${TABLE}.count + EXCLUDED.count
                       ELSE ${TABLE}.count
                     END,
                     expires_at = CASE
                       WHEN ${TABLE}.window_start <= NOW() - $2::interval
                       THEN NOW() + $2::interval
                       ELSE ${TABLE}.expires_at
                     END
                   RETURNING key, count, window_start, expires_at,
                     (extract(epoch from NOW()) * 1000)::bigint as now_ms
                 )
                 SELECT * FROM upserts`

function deriveAllowed(
    prev: { count: number; window_start: string } | undefined,
    nowMs: number,
    windowMs: number,
    limit: number,
    cost: number
): boolean {
    if (!prev) return cost <= limit
    const windowStartMs = new Date(prev.window_start).getTime()
    if (windowStartMs + windowMs <= nowMs) return cost <= limit
    return Number(prev.count) + cost <= limit
}

export function createPgCheck(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const run = async (q: PgDriver) => {
            const prevRows = await q.query<{ count: number; window_start: string }>(sqlPrev, [key])
            const rows = await q.query<{
                count: number
                window_start: string
                expires_at: string
                now_ms: string | number
            }>(sqlCheck, [key, `${windowMs} milliseconds`, limit, cost])
            const row = rows[0]!
            const { count, windowStartMs } = parseIndividualRow(row)
            const allowed = deriveAllowed(prevRows[0], Number(row.now_ms), windowMs, limit, cost)
            return buildResult(count, windowStartMs, windowMs, limit, allowed)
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
                window_start: string
            }>(sqlPrevBatch, [keys])
            const rows = await q.query<{
                key: string
                count: number
                window_start: string
                expires_at: string
                now_ms: string | number
            }>(sqlCheckBatch, [keys, `${windowMs} milliseconds`, limit, resolved])
            const prevMap = new Map(prevRows.map(r => [r.key, r]))
            const rowMap = new Map(rows.map(r => [r.key, r]))
            return keys.map((key, i) => {
                const row = rowMap.get(key)!
                const { count, windowStartMs } = parseIndividualRow(row)
                const allowed = deriveAllowed(
                    prevMap.get(key),
                    Number(row.now_ms),
                    windowMs,
                    limit,
                    resolved[i]!
                )
                return buildResult(count, windowStartMs, windowMs, limit, allowed)
            })
        }
        return drv.transaction ? drv.transaction(run) : run(drv)
    }
}

const sqlPeek = `SELECT t.count, t.window_start,
                        (extract(epoch from NOW()) * 1000)::bigint as now_ms
                 FROM (SELECT NOW() AS now_ts) c
                 LEFT JOIN ${TABLE} t ON t.key = $1 -- ratelock-peek`

export function createPgPeek(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await drv.query<{
            count: number | null
            window_start: string | null
            now_ms: string | number
        }>(sqlPeek, [key])
        const row = rows[0]!
        const nowMs = Number(row.now_ms)
        const fresh = {
            allowed: cost <= limit,
            remaining: limit,
            reset: nowMs + windowMs,
        }
        if (row.count == null || row.window_start == null) return fresh
        const windowStartMs = new Date(row.window_start).getTime()
        if (windowStartMs + windowMs <= nowMs) return fresh
        const count = Number(row.count)
        return {
            allowed: count + cost <= limit,
            remaining: Math.max(0, limit - count),
            reset: windowStartMs + windowMs,
        }
    }
}

export function createPgDelete(drv: PgDriver, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await drv.query(`DELETE FROM ${TABLE} WHERE key = $1 -- ratelock-delete`, [key])
    }
}
