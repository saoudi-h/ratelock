import { TABLE, buildKey, buildResult, parseIndividualRow } from './shared'

export function createPostgresCheck(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string) {
        const key = buildKey(prefix, id)
        const interval = `${windowMs} milliseconds`

        const rows = await sql`
            INSERT INTO ${sql(TABLE)} (key, count, window_start, expires_at)
            VALUES (${key}, 1, NOW(), NOW() + ${interval}::interval)
            ON CONFLICT (key) DO UPDATE SET
              window_start = CASE
                WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                THEN NOW() ELSE ${sql(TABLE)}.window_start
              END,
              count = CASE
                WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                THEN 1
                WHEN ${sql(TABLE)}.count <= ${limit} THEN ${sql(TABLE)}.count + 1
                ELSE ${sql(TABLE)}.count
              END,
              expires_at = CASE
                WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                THEN NOW() + ${interval}::interval
                ELSE ${sql(TABLE)}.expires_at
              END
            RETURNING count, window_start, expires_at
        `
        const { count, windowStartMs } = parseIndividualRow(rows[0]!)
        return buildResult(count, windowStartMs, windowMs, limit)
    }
}

export function createPostgresCheckBatch(
    sql: any,
    prefix: string,
    windowMs: number,
    limit: number
) {
    return async function checkBatch(ids: string[]) {
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPostgresCheck(sql, prefix, windowMs, limit)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (const id of ids) results.push(await check(id))
            return results
        }
        const interval = `${windowMs} milliseconds`

        const rows = await sql`
            WITH input AS (
              SELECT unnest(${keys}::text[]) AS key
            ),
            upserts AS (
              INSERT INTO ${sql(TABLE)} (key, count, window_start, expires_at)
              SELECT key, 1, NOW(), NOW() + ${interval}::interval
              FROM input
              ON CONFLICT (key) DO UPDATE SET
                window_start = CASE
                  WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                  THEN NOW() ELSE ${sql(TABLE)}.window_start
                END,
                count = CASE
                  WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                  THEN 1
                  WHEN ${sql(TABLE)}.count <= ${limit} THEN ${sql(TABLE)}.count + 1
                  ELSE ${sql(TABLE)}.count
                END,
                expires_at = CASE
                  WHEN ${sql(TABLE)}.window_start <= NOW() - ${interval}::interval
                  THEN NOW() + ${interval}::interval
                  ELSE ${sql(TABLE)}.expires_at
                END
              RETURNING key, count, window_start, expires_at
            )
            SELECT * FROM upserts
        `
        type BatchRow = { key: string; count: number; window_start: string; expires_at: string }
        const rowMap = new Map<string, BatchRow>(rows.map((r: any) => [r.key, r]))
        return keys.map(key => {
            const { count, windowStartMs } = parseIndividualRow(rowMap.get(key)!)
            return buildResult(count, windowStartMs, windowMs, limit)
        })
    }
}

export function createPostgresPeek(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string) {
        const key = buildKey(prefix, id)
        const rows = await sql`
            SELECT t.count, t.window_start,
                   (extract(epoch from NOW()) * 1000)::bigint as now_ms
            FROM (SELECT NOW() AS now_ts) c
            LEFT JOIN ${sql(TABLE)} t ON t.key = ${key} -- ratelock-peek
        `
        const row = rows[0]!
        const nowMs = Number(row.now_ms)
        const fresh = { allowed: true, remaining: limit, reset: nowMs + windowMs }
        if (row.count == null || row.window_start == null) return fresh
        const windowStartMs = new Date(row.window_start).getTime()
        if (windowStartMs + windowMs <= nowMs) return fresh
        const count = Number(row.count)
        return {
            allowed: count < limit,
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
