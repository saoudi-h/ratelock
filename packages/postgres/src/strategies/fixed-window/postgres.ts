import { TABLE, buildKey, parseBatchRow, parseRow } from './shared'

// Next epoch-aligned window start, computed on the database server clock
// (`date_bin` from the epoch origin mirrors floor(now / windowMs) * windowMs
// in JS, matching the other engines).
const NEXT_WINDOW_START = (windowMs: number, sql: any) =>
    sql`date_bin(${windowMs}::double precision * interval '1 millisecond', clock_timestamp(), TIMESTAMPTZ 'epoch') + (${windowMs}::double precision * interval '1 millisecond')`

export function createPostgresCheck(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function check(id: string) {
        const key = buildKey(prefix, id)

        const rows = await sql`
            INSERT INTO ${sql(TABLE)} (key, count, expires_at)
            VALUES (${key}, 1, ${NEXT_WINDOW_START(windowMs, sql)})
            ON CONFLICT (key) DO UPDATE SET
              count = CASE
                WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN 1
                WHEN ${sql(TABLE)}.count <= ${limit} THEN ${sql(TABLE)}.count + 1
                ELSE ${sql(TABLE)}.count
              END,
              expires_at = CASE
                WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START(windowMs, sql)}
                ELSE ${sql(TABLE)}.expires_at
              END
            RETURNING count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms
        `

        const { count, resetMs } = parseRow(rows[0]!)
        return {
            allowed: count <= limit,
            remaining: Math.max(0, limit - count),
            reset: resetMs,
        }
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

        const rows = await sql`
            WITH input AS (
              SELECT unnest(${keys}::text[]) AS key
            ),
            upserts AS (
              INSERT INTO ${sql(TABLE)} (key, count, expires_at)
              SELECT key, 1, ${NEXT_WINDOW_START(windowMs, sql)}
              FROM input
              ON CONFLICT (key) DO UPDATE SET
                count = CASE
                  WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN 1
                  WHEN ${sql(TABLE)}.count <= ${limit} THEN ${sql(TABLE)}.count + 1
                  ELSE ${sql(TABLE)}.count
                END,
                expires_at = CASE
                  WHEN ${sql(TABLE)}.expires_at <= clock_timestamp() THEN ${NEXT_WINDOW_START(windowMs, sql)}
                  ELSE ${sql(TABLE)}.expires_at
                END
              RETURNING key, count, (extract(epoch from expires_at) * 1000)::bigint as reset_ms
            )
            SELECT * FROM upserts
        `

        type BatchRow = { key: string; count: number; resetMs: number }
        const rowMap = new Map<string, BatchRow>(rows.map((r: any) => [r.key, parseBatchRow(r)]))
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

export function createPostgresPeek(sql: any, prefix: string, windowMs: number, limit: number) {
    return async function peek(id: string) {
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
            allowed: count < limit,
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
