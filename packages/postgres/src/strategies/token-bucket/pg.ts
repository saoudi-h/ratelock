import type { PgDriver } from '../../drivers/types'
import { TABLE, buildKey, buildResult, parseTokenRow } from './shared'

// The refill clock is the database server (`clock_timestamp()`), matching
// Redis `TIME`: a skewed application clock cannot distort refill rates.
// Params: $1 key, $2 capacity, $3 refillRate, $4 ttlSeconds.
const sqlCheck = `WITH clock AS (
                   SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
                 ),
                 existing AS (
                   SELECT key, tokens, capacity, refill_rate, last_refill,
                     (LEAST(capacity, tokens + ((SELECT now_s FROM clock) - last_refill) * refill_rate) >= 1) as allowed
                   FROM ${TABLE} WHERE key = $1 FOR UPDATE
                 ),
                 inserted AS (
                   INSERT INTO ${TABLE} (key, tokens, last_refill, capacity, refill_rate, expires_at)
                   SELECT $1, $2 - 1, (SELECT now_s FROM clock), $2, $3, TO_TIMESTAMP((SELECT now_s FROM clock)) + ($4::int * interval '1 second')
                   WHERE NOT EXISTS (SELECT 1 FROM existing)
                   ON CONFLICT (key) DO NOTHING
                   RETURNING tokens, capacity, refill_rate, last_refill, true as allowed
                 ),
                 updates AS (
                   UPDATE ${TABLE} t
                   SET
                     tokens = CASE WHEN e.allowed THEN LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) - 1 ELSE LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) END,
                     last_refill = (SELECT now_s FROM clock),
                     expires_at = TO_TIMESTAMP((SELECT now_s FROM clock)) + ($4::int * interval '1 second')
                   FROM existing e
                   WHERE t.key = $1
                   RETURNING t.tokens, t.capacity, t.refill_rate, t.last_refill, e.allowed
                 )
                 SELECT * FROM inserted UNION ALL SELECT * FROM updates`

// Params: $1 keys, $2 capacity, $3 refillRate, $4 ttlSeconds.
const sqlCheckBatch = `WITH clock AS (
                   SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
                 ),
                 input AS (
                   SELECT unnest($1::text[]) AS key
                 ),
                 existing AS (
                   SELECT t.key, t.tokens, t.capacity, t.refill_rate, t.last_refill,
                     (LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) >= 1) as allowed
                   FROM ${TABLE} t JOIN input i ON t.key = i.key
                   FOR UPDATE
                 ),
                 inserted AS (
                   INSERT INTO ${TABLE} (key, tokens, last_refill, capacity, refill_rate, expires_at)
                   SELECT i.key, $2 - 1, (SELECT now_s FROM clock), $2, $3, TO_TIMESTAMP((SELECT now_s FROM clock)) + ($4::int * interval '1 second')
                   FROM input i
                   WHERE NOT EXISTS (SELECT 1 FROM existing e WHERE e.key = i.key)
                   ON CONFLICT (key) DO NOTHING
                   RETURNING key, tokens, capacity, refill_rate, last_refill, true as allowed
                 ),
                 updates AS (
                   UPDATE ${TABLE} t
                   SET
                     tokens = CASE WHEN e.allowed THEN LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) - 1 ELSE LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) END,
                     last_refill = (SELECT now_s FROM clock),
                     expires_at = TO_TIMESTAMP((SELECT now_s FROM clock)) + ($4::int * interval '1 second')
                   FROM existing e
                   WHERE t.key = e.key
                   RETURNING t.key, t.tokens, t.capacity, t.refill_rate, t.last_refill, e.allowed
                 )
                 SELECT * FROM inserted UNION ALL SELECT * FROM updates`

export function createPgCheck(drv: PgDriver, prefix: string, capacity: number, refillRate: number) {
    // Expire once the bucket would have refilled completely (see redis-common).
    const ttlSeconds = Math.ceil(capacity / refillRate)
    return async function check(id: string) {
        const key = buildKey(prefix, id)
        // Empty result: another transaction won the insert race and this one
        // inserted nothing (ON CONFLICT DO NOTHING). Retry reads the winner's row.
        for (let attempt = 0; attempt < 3; attempt++) {
            const rows = await drv.query<{
                tokens: number
                capacity: number
                refill_rate: number
                last_refill: number
                allowed: boolean | number
            }>(sqlCheck, [key, capacity, refillRate, ttlSeconds])
            if (rows[0]) {
                const { tokens, rate, allowed } = parseTokenRow(rows[0])
                return buildResult(tokens, rate, allowed)
            }
        }
        throw new Error(`token bucket check for key ${key} returned no row after 3 attempts`)
    }
}

export function createPgCheckBatch(
    drv: PgDriver,
    prefix: string,
    capacity: number,
    refillRate: number
) {
    const ttlSeconds = Math.ceil(capacity / refillRate)

    return async function checkBatch(ids: string[]) {
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPgCheck(drv, prefix, capacity, refillRate)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (const id of ids) results.push(await check(id))
            return results
        }
        const rows = await drv.query<{
            key: string
            tokens: number
            capacity: number
            refill_rate: number
            last_refill: number
            allowed: boolean | number
        }>(sqlCheckBatch, [keys, capacity, refillRate, ttlSeconds])
        const rowMap = new Map(rows.map(r => [r.key, parseTokenRow(r)]))
        // Keys missing here lost the insert race; resolve them via single checks.
        const single = createPgCheck(drv, prefix, capacity, refillRate)
        const results: ReturnType<typeof buildResult>[] = []
        for (let i = 0; i < keys.length; i++) {
            const parsed = rowMap.get(keys[i]!)
            if (parsed) {
                results.push(buildResult(parsed.tokens, parsed.rate, parsed.allowed))
            } else {
                results.push(await single(ids[i]!))
            }
        }
        return results
    }
}

const sqlPeek = `WITH clock AS (
                   SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
                 )
                 SELECT t.tokens, t.capacity, t.refill_rate, t.last_refill,
                        (SELECT now_s FROM clock) AS now_s
                 FROM clock
                 LEFT JOIN ${TABLE} t ON t.key = $1 -- ratelock-peek`

export function createPgPeek(drv: PgDriver, prefix: string, capacity: number, refillRate: number) {
    return async function peek(id: string) {
        const key = buildKey(prefix, id)
        const rows = await drv.query<{
            tokens: number | null
            capacity: number | null
            refill_rate: number | null
            last_refill: number | null
            now_s: number | string
        }>(sqlPeek, [key])
        const row = rows[0]!
        if (row.tokens == null) {
            return buildResult(capacity, refillRate, true)
        }
        const cap = Number(row.capacity)
        const rate = Number(row.refill_rate)
        const refilled = Math.min(
            cap,
            Number(row.tokens) + (Number(row.now_s) - Number(row.last_refill)) * rate
        )
        return buildResult(refilled, rate, refilled >= 1)
    }
}

export function createPgDelete(drv: PgDriver, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await drv.query(`DELETE FROM ${TABLE} WHERE key = $1 -- ratelock-delete`, [key])
    }
}
