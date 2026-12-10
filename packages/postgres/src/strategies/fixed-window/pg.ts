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
