import { resolveCosts, validateCost } from '@ratelock/core'

import { TABLE, buildKey, parseRow } from './shared'

// Next epoch-aligned window start, computed on the database server clock
// (`date_bin` from the epoch origin mirrors floor(now / windowMs) * windowMs
// in JS, matching the other engines).
const NEXT_WINDOW_START = (windowMs: number, sql: any) =>
    sql`date_bin(${windowMs}::double precision * interval '1 millisecond', clock_timestamp(), TIMESTAMPTZ 'epoch') + (${windowMs}::double precision * interval '1 millisecond')`

// Fit-or-nothing, same shape as pg.ts: read the row FOR UPDATE first, then
// upsert, both inside one transaction so the lock serializes concurrent
// checks on the key. `allowed` is derived from the pre-upsert count.
export function createPostgresCheck(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)

        return sql.begin(async (tx: any) => {
            const prevRows = await tx`
                SELECT count, expires_at FROM ${sql(TABLE)} WHERE key = ${key} FOR UPDATE
            `
            const rows = await tx`
                INSERT INTO ${sql(TABLE)} (key, count, expires_at)
                VALUES (${key}, CASE WHEN ${cost}::int <= ${limit}::int THEN ${cost}::int ELSE 0 END, ${NEXT_WINDOW_START(windowMs, sql)})
                ON CONFLICT (key) DO UPDATE SET
                  count = CASE
                    WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN (CASE WHEN ${cost}::int <= ${limit}::int THEN ${cost}::int ELSE 0 END)
                    WHEN ${sql(TABLE)}.count + ${cost}::int <= ${limit}::int THEN ${sql(TABLE)}.count + ${cost}::int
                    ELSE ${sql(TABLE)}.count
                  END,
                  expires_at = CASE
                    WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START(windowMs, sql)}
                    ELSE ${sql(TABLE)}.expires_at
                  END
                RETURNING count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms,
                  (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms
            `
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
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPostgresCheck(sql, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (let i = 0; i < ids.length; i++) results.push(await check(ids[i]!, resolved[i]))
            return results
        }

        return sql.begin(async (tx: any) => {
            const prevRows = await tx`
                SELECT t.key, t.count, t.expires_at
                FROM ${sql(TABLE)} t JOIN unnest(${keys}::text[]) AS k(key) ON t.key = k.key
                FOR UPDATE OF t
            `
            const rows = await tx`
                WITH input AS (
                  SELECT * FROM unnest(${keys}::text[], ${resolved}::int[]) AS t(key, cost)
                ),
                upserts AS (
                  INSERT INTO ${sql(TABLE)} (key, count, expires_at)
                  SELECT i.key, CASE WHEN i.cost <= ${limit} THEN i.cost ELSE 0 END, ${NEXT_WINDOW_START(windowMs, sql)}
                  FROM input i
                  ON CONFLICT (key) DO UPDATE SET
                    count = CASE
                      WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN EXCLUDED.count
                      WHEN ${sql(TABLE)}.count + EXCLUDED.count <= ${limit} THEN ${sql(TABLE)}.count + EXCLUDED.count
                      ELSE ${sql(TABLE)}.count
                    END,
                    expires_at = CASE
                      WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START(windowMs, sql)}
                      ELSE ${sql(TABLE)}.expires_at
                    END
                  RETURNING key, count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms,
                    (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms
                )
                SELECT * FROM upserts
            `
            const prevMap = new Map<string, any>(prevRows.map((r: any) => [r.key, r]))
            const rowMap = new Map<string, any>(rows.map((r: any) => [r.key, r]))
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
        })
    }
}

export function createPostgresPeek(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await sql`
            SELECT t.count,
                   (extract(epoch from t.expires_at) * 1000)::bigint as reset_ms,
                   (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms
            FROM (SELECT clock_timestamp() AS now_ts) c
            LEFT JOIN ${sql(TABLE)} t ON t.key = ${key} -- ratelock-peek
        `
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

export function createPostgresDelete(sql: any, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await sql`DELETE FROM ${sql(TABLE)} WHERE key = ${key} -- ratelock-delete`
    }
}
