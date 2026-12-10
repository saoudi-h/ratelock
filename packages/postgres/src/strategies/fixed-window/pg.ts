import type { PgDriver } from '../../drivers/types'
import { TABLE, buildKey, parseBatchRow, parseRow } from './shared'

// Next epoch-aligned window start, computed on the database server clock
// (`date_bin` from the epoch origin mirrors floor(now / windowMs) * windowMs
// in JS, matching the other engines). Params: $1 key(s), $2 windowMs, $3 limit.
const NEXT_WINDOW_START = `date_bin($2::double precision * interval '1 millisecond', clock_timestamp(), TIMESTAMPTZ 'epoch') + ($2::double precision * interval '1 millisecond')`

const sqlCheck = `INSERT INTO ${TABLE} (key, count, expires_at)
             VALUES ($1, 1, ${NEXT_WINDOW_START})
             ON CONFLICT (key) DO UPDATE SET
               count = CASE
                 WHEN ${TABLE}.expires_at <= clock_timestamp() THEN 1
                 WHEN ${TABLE}.count <= $3 THEN ${TABLE}.count + 1
                 ELSE ${TABLE}.count
               END,
               expires_at = CASE
                 WHEN ${TABLE}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START}
                 ELSE ${TABLE}.expires_at
               END
             RETURNING count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms`

const sqlCheckBatch = `WITH input AS (
                   SELECT unnest($1::text[]) AS key
                 ),
                 upserts AS (
                   INSERT INTO ${TABLE} (key, count, expires_at)
                   SELECT key, 1, ${NEXT_WINDOW_START}
                   FROM input
                   ON CONFLICT (key) DO UPDATE SET
                     count = CASE
                       WHEN ${TABLE}.expires_at <= clock_timestamp() THEN 1
                       WHEN ${TABLE}.count <= $3 THEN ${TABLE}.count + 1
                       ELSE ${TABLE}.count
                     END,
                     expires_at = CASE
                       WHEN ${TABLE}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START}
                       ELSE ${TABLE}.expires_at
                     END
                   RETURNING key, count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms
                 )
                 SELECT * FROM upserts`

export function createPgCheck(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string) {
        const key = buildKey(prefix, id)
        const rows = await drv.query<{ count: number; reset_ms: string | number }>(sqlCheck, [
            key,
            windowMs,
            limit,
        ])
        const { count, resetMs } = parseRow(rows[0]!)
        return {
            allowed: count <= limit,
            remaining: Math.max(0, limit - count),
            reset: resetMs,
        }
    }
}

export function createPgCheckBatch(drv: PgDriver, prefix: string, windowMs: number, limit: number) {
    return async function checkBatch(ids: string[]) {
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPgCheck(drv, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (const id of ids) results.push(await check(id))
            return results
        }
        const rows = await drv.query<{
            key: string
            count: number
            reset_ms: string | number
        }>(sqlCheckBatch, [keys, windowMs, limit])
        const rowMap = new Map(rows.map(r => [r.key, parseBatchRow(r)]))
        return keys.map(key => {
            const row = rowMap.get(key)!
            return {
                allowed: row.count <= limit,
                remaining: Math.max(0, limit - row.count),
                reset: row.resetMs,
            }
        })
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
    return async function peek(id: string) {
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
            allowed: count < limit,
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
