import { resolveCosts, validateCost } from '@ratelock/core'

import { TABLE, buildKey, buildResult, parseIndividualRow } from './shared'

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

// Fit-or-nothing like pg.ts: SELECT ... FOR UPDATE, then the upsert, inside
// one transaction so the row lock serializes concurrent checks on the key.
export function createPostgresCheck(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const interval = `${windowMs} milliseconds`

        return sql.begin(async (tx: any) => {
            const prevRows = await tx`
                SELECT count, window_start FROM ${sql(TABLE)} WHERE key = ${key} FOR UPDATE
            `
            const rows = await tx`
                INSERT INTO ${sql(TABLE)} (key, count, window_start, expires_at)
                VALUES (${key}, CASE WHEN ${cost}::int <= ${limit}::int THEN ${cost}::int ELSE 0 END, NOW(), NOW() + ${interval}::interval)
                ON CONFLICT (key) DO UPDATE SET
                  window_start = CASE
                    WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                    THEN NOW() ELSE ${sql(TABLE)}.window_start
                  END,
                  count = CASE
                    WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                    THEN (CASE WHEN ${cost}::int <= ${limit}::int THEN ${cost}::int ELSE 0 END)
                    WHEN ${sql(TABLE)}.count + ${cost}::int <= ${limit}::int THEN ${sql(TABLE)}.count + ${cost}::int
                    ELSE ${sql(TABLE)}.count
                  END,
                  expires_at = CASE
                    WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                    THEN NOW() + ${interval}::interval
                    ELSE ${sql(TABLE)}.expires_at
                  END
                RETURNING count, window_start, expires_at,
                  (extract(epoch from NOW()) * 1000)::bigint as now_ms
            `
            const row = rows[0]!
            const { count, windowStartMs } = parseIndividualRow(row)
            const allowed = deriveAllowed(prevRows[0], Number(row.now_ms), windowMs, limit, cost)
            return buildResult(count, windowStartMs, windowMs, limit, allowed)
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
        const interval = `${windowMs} milliseconds`

        return sql.begin(async (tx: any) => {
            const prevRows = await tx`
                SELECT t.key, t.count, t.window_start
                FROM ${sql(TABLE)} t JOIN unnest(${keys}::text[]) AS k(key) ON t.key = k.key
                FOR UPDATE OF t
            `
            const rows = await tx`
                WITH input AS (
                  SELECT * FROM unnest(${keys}::text[], ${resolved}::int[]) AS t(key, cost)
                ),
                upserts AS (
                  INSERT INTO ${sql(TABLE)} (key, count, window_start, expires_at)
                  SELECT i.key, CASE WHEN i.cost <= ${limit} THEN i.cost ELSE 0 END, NOW(), NOW() + ${interval}::interval
                  FROM input i
                  ON CONFLICT (key) DO UPDATE SET
                    window_start = CASE
                      WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                      THEN NOW() ELSE ${sql(TABLE)}.window_start
                    END,
                    count = CASE
                      WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                      THEN EXCLUDED.count
                      WHEN ${sql(TABLE)}.count + EXCLUDED.count <= ${limit} THEN ${sql(TABLE)}.count + EXCLUDED.count
                      ELSE ${sql(TABLE)}.count
                    END,
                    expires_at = CASE
                      WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                      THEN NOW() + ${interval}::interval
                      ELSE ${sql(TABLE)}.expires_at
                    END
                  RETURNING key, count, window_start, expires_at,
                    (extract(epoch from NOW()) * 1000)::bigint as now_ms
                )
                SELECT * FROM upserts
            `
            const prevMap = new Map<string, any>(prevRows.map((r: any) => [r.key, r]))
            const rowMap = new Map<string, any>(rows.map((r: any) => [r.key, r]))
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
        })
    }
}

export function createPostgresPeek(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await sql`
            SELECT t.count, t.window_start,
                   (extract(epoch from NOW()) * 1000)::bigint as now_ms
            FROM (SELECT NOW() AS now_ts) c
            LEFT JOIN ${sql(TABLE)} t ON t.key = ${key} -- ratelock-peek
        `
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

export function createPostgresDelete(sql: any, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await sql`DELETE FROM ${sql(TABLE)} WHERE key = ${key} -- ratelock-delete`
    }
}
