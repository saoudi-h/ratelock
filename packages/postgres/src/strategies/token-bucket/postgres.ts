import { resolveCosts, validateCost } from '@ratelock/core'

import { TABLE, buildKey, buildResult, parseTokenRow } from './shared'

// The refill clock is the database server (`clock_timestamp()`), matching
// Redis `TIME`: a skewed application clock cannot distort refill rates.
export function createPostgresCheck(
    sql: any,
    prefix: string,
    capacity: number,
    refillRate: number
) {
    // Expire once the bucket would have refilled completely (see redis-common).
    const ttlSeconds = Math.ceil(capacity / refillRate)

    return async function check(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        // Empty result: another transaction won the insert race and this one
        // inserted nothing (ON CONFLICT DO NOTHING). Retry reads the winner's row.
        for (let attempt = 0; attempt < 3; attempt++) {
            const rows = await sql`
            WITH clock AS (
              SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
            ),
            existing AS (
              SELECT key, tokens, capacity, refill_rate, last_refill,
                (LEAST(capacity, tokens + ((SELECT now_s FROM clock) - last_refill) * refill_rate) >= ${cost}::double precision) as allowed
              FROM ${sql(TABLE)} WHERE key = ${key} FOR UPDATE
            ),
            inserted AS (
              INSERT INTO ${sql(TABLE)} (key, tokens, last_refill, capacity, refill_rate, expires_at)
              SELECT ${key}, (${capacity}::double precision - ${cost}::double precision), (SELECT now_s FROM clock), ${capacity}, ${refillRate}, TO_TIMESTAMP((SELECT now_s FROM clock)) + (${ttlSeconds} * interval '1 second')
              WHERE NOT EXISTS (SELECT 1 FROM existing) AND ${cost} <= ${capacity}
              ON CONFLICT (key) DO NOTHING
              RETURNING tokens, capacity, refill_rate, last_refill, true as allowed
            ),
            updates AS (
              UPDATE ${sql(TABLE)} t
              SET
                tokens = CASE WHEN e.allowed THEN LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) - ${cost}::double precision ELSE LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) END,
                last_refill = (SELECT now_s FROM clock),
                expires_at = TO_TIMESTAMP((SELECT now_s FROM clock)) + (${ttlSeconds} * interval '1 second')
              FROM existing e
              WHERE t.key = ${key}
              RETURNING t.tokens, t.capacity, t.refill_rate, t.last_refill, e.allowed
            ),
            virtual AS (
              SELECT ${capacity}::double precision AS tokens, ${capacity}::int AS capacity, ${refillRate}::double precision AS refill_rate,
                (SELECT now_s FROM clock) AS last_refill, false AS allowed
              WHERE NOT EXISTS (SELECT 1 FROM existing)
                AND NOT EXISTS (SELECT 1 FROM inserted)
                AND ${cost}::int > ${capacity}::int
            )
            SELECT * FROM inserted UNION ALL SELECT * FROM updates UNION ALL SELECT * FROM virtual
        `

            if (rows[0]) {
                const { tokens, rate, allowed } = parseTokenRow(rows[0])
                return buildResult(tokens, rate, allowed, cost)
            }
        }
        throw new Error(`token bucket check for key ${key} returned no row after 3 attempts`)
    }
}

export function createPostgresCheckBatch(
    sql: any,
    prefix: string,
    capacity: number,
    refillRate: number
) {
    const ttlSeconds = Math.ceil(capacity / refillRate)

    return async function checkBatch(ids: string[], costs?: number[]) {
        const resolved = resolveCosts(ids.length, costs)
        if (ids.length === 0) return []
        const keys = ids.map(id => buildKey(prefix, id))
        if (new Set(keys).size !== keys.length) {
            // Sequential on purpose: concurrent same-key upserts resolve against
            // different row snapshots depending on lock order, which scrambles
            // per-position results. Sequential keeps single-check semantics.
            const check = createPostgresCheck(sql, prefix, capacity, refillRate)
            const results: Awaited<ReturnType<typeof check>>[] = []
            for (let i = 0; i < ids.length; i++) results.push(await check(ids[i]!, resolved[i]))
            return results
        }

        const rows = await sql`
            WITH clock AS (
              SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
            ),
            input AS (
              SELECT * FROM unnest(${keys}::text[], ${resolved}::int[]) AS t(key, cost)
            ),
            existing AS (
              SELECT t.key, t.tokens, t.capacity, t.refill_rate, t.last_refill,
                (LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) >= i.cost) as allowed
              FROM ${sql(TABLE)} t JOIN input i ON t.key = i.key
              FOR UPDATE
            ),
            inserted AS (
              INSERT INTO ${sql(TABLE)} (key, tokens, last_refill, capacity, refill_rate, expires_at)
              SELECT i.key, (${capacity}::double precision - i.cost), (SELECT now_s FROM clock), ${capacity}, ${refillRate}, TO_TIMESTAMP((SELECT now_s FROM clock)) + (${ttlSeconds} * interval '1 second')
              FROM input i
              WHERE NOT EXISTS (SELECT 1 FROM existing e WHERE e.key = i.key) AND i.cost <= ${capacity}
              ON CONFLICT (key) DO NOTHING
              RETURNING key, tokens, capacity, refill_rate, last_refill, true as allowed
            ),
            updates AS (
              UPDATE ${sql(TABLE)} t
              SET
                tokens = CASE WHEN e.allowed THEN LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) - i.cost ELSE LEAST(t.capacity, t.tokens + ((SELECT now_s FROM clock) - t.last_refill) * t.refill_rate) END,
                last_refill = (SELECT now_s FROM clock),
                expires_at = TO_TIMESTAMP((SELECT now_s FROM clock)) + (${ttlSeconds} * interval '1 second')
              FROM existing e JOIN input i ON i.key = e.key
              WHERE t.key = e.key
              RETURNING t.key, t.tokens, t.capacity, t.refill_rate, t.last_refill, e.allowed
            ),
            virtual AS (
              SELECT i.key, ${capacity}::double precision AS tokens, ${capacity}::int AS capacity, ${refillRate}::double precision AS refill_rate,
                (SELECT now_s FROM clock) AS last_refill, false AS allowed
              FROM input i
              WHERE NOT EXISTS (SELECT 1 FROM existing e WHERE e.key = i.key)
                AND NOT EXISTS (SELECT 1 FROM inserted ins WHERE ins.key = i.key)
                AND i.cost > ${capacity}
            )
            SELECT * FROM inserted UNION ALL SELECT * FROM updates UNION ALL SELECT * FROM virtual
        `

        type BatchRow = {
            key: string
            tokens: number
            capacity: number
            refill_rate: number
            last_refill: number
            allowed: boolean | number
        }
        const rowMap = new Map<string, BatchRow>(rows.map((r: any) => [r.key, r]))
        // Keys missing here lost the insert race; resolve them via single checks.
        const single = createPostgresCheck(sql, prefix, capacity, refillRate)
        const results: ReturnType<typeof buildResult>[] = []
        for (let i = 0; i < keys.length; i++) {
            const r = rowMap.get(keys[i]!)
            if (r) {
                const { tokens, rate, allowed } = parseTokenRow(r)
                results.push(buildResult(tokens, rate, allowed, resolved[i]))
            } else {
                results.push(await single(ids[i]!, resolved[i]))
            }
        }
        return results
    }
}

export function createPostgresPeek(sql: any, prefix: string, capacity: number, refillRate: number) {
    return async function peek(id: string, cost = 1) {
        validateCost(cost)
        const key = buildKey(prefix, id)
        const rows = await sql`
            WITH clock AS (
              SELECT EXTRACT(EPOCH FROM clock_timestamp()) AS now_s
            )
            SELECT t.tokens, t.capacity, t.refill_rate, t.last_refill,
                   (SELECT now_s FROM clock) AS now_s
            FROM clock
            LEFT JOIN ${sql(TABLE)} t ON t.key = ${key} -- ratelock-peek
        `
        const row = rows[0]!
        if (row.tokens == null) {
            return buildResult(capacity, refillRate, cost <= capacity, cost)
        }
        const cap = Number(row.capacity)
        const rate = Number(row.refill_rate)
        const refilled = Math.min(
            cap,
            Number(row.tokens) + (Number(row.now_s) - Number(row.last_refill)) * rate
        )
        return buildResult(refilled, rate, refilled >= cost, cost)
    }
}

export function createPostgresDelete(sql: any, prefix: string) {
    return async function del(id: string): Promise<void> {
        const key = buildKey(prefix, id)
        await sql`DELETE FROM ${sql(TABLE)} WHERE key = ${key} -- ratelock-delete`
    }
}
