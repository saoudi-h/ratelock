import type { PgDriver } from '../src/drivers/types'

type Row = Record<string, unknown>

export class MockPgDriver implements PgDriver {
    private tables = new Map<string, Map<string, Row>>()
    private nextId = 0

    getTable(name: string): Map<string, Row> {
        if (!this.tables.has(name)) this.tables.set(name, new Map())
        return this.tables.get(name)!
    }

    async transaction<T>(work: (driver: PgDriver) => Promise<T>): Promise<T> {
        return work(this)
    }

    async query<T = Row>(sql: string, params?: unknown[]): Promise<T[]> {
        const normalized = sql.replace(/\s+/g, ' ').trim()

        if (normalized.includes('CREATE SCHEMA')) return [] as T[]
        if (normalized.includes('CREATE TABLE')) return [] as T[]
        if (normalized.includes('CREATE INDEX')) return [] as T[]
        if (normalized.includes('DROP TABLE')) return [] as T[]
        if (normalized.includes('DROP INDEX')) return [] as T[]

        // Peek SELECTs (read-only; LEFT JOIN always yields one row).
        if (normalized.includes('ratelock-peek')) {
            return this.handlePeek(normalized, params ?? []) as T[]
        }

        // Single-key delete (limiter.delete).
        if (normalized.startsWith('DELETE FROM') && normalized.includes('ratelock-delete')) {
            return this.handleSingleDelete(normalized, params ?? []) as T[]
        }

        // Pre-read SELECT ... FOR UPDATE (fixed/individual check first statement).
        if (normalized.startsWith('SELECT') && normalized.includes('FOR UPDATE')) {
            return this.handlePrev(normalized, params ?? []) as T[]
        }

        // Async prune (cleanup.ts): DELETE FROM ratelock.sliding_window WHERE ts < cutoff
        if (normalized.startsWith('DELETE FROM') && !normalized.includes('WITH')) {
            return this.handlePrune(normalized, params ?? []) as T[]
        }

        // Log-based sliding window: single-key check (CTE with remain + oldest + ins).
        if (
            normalized.includes('remain AS') &&
            normalized.includes('sliding_window') &&
            !normalized.includes('input AS')
        ) {
            return this.handleSlidingLogCheck(normalized, params ?? []) as T[]
        }

        // Log-based sliding window: batch check via unnest WITH ORDINALITY.
        if (normalized.includes('input AS') && normalized.includes('sliding_window')) {
            return this.handleSlidingLogBatch(normalized, params ?? []) as T[]
        }

        // Counter-based batch upserts (fixed_window, individual_fixed_window, token_bucket).
        if (normalized.includes('WITH input AS')) {
            return this.handleBatchUpsert(normalized, params ?? []) as T[]
        }

        // Counter-based single upserts.
        if (normalized.includes('INSERT INTO') && normalized.includes('ON CONFLICT')) {
            return this.handleUpsert(normalized, params ?? []) as T[]
        }

        if (normalized.startsWith('UPDATE') && normalized.includes('RETURNING')) {
            return this.handleUpdate(normalized, params ?? []) as T[]
        }

        return [] as T[]
    }

    private handlePeek(sql: string, params: unknown[]): Row[] {
        const key = params[0] as string
        const now = Date.now()

        if (sql.includes('sliding_window')) {
            const windowMs = params[1] as number
            const table = this.getTable('sliding_window_log')
            const entries: Row[] = []
            for (const row of table.values()) {
                if ((row.key as string) === key && (row.ts as number) > now - windowMs) {
                    entries.push(row)
                }
            }
            return [
                {
                    cnt: entries.length,
                    oldest_ts_ms:
                        entries.length > 0 ? Math.min(...entries.map(r => r.ts as number)) : 0,
                    now_ms: now,
                },
            ]
        }
        if (sql.includes('token_bucket')) {
            const row = this.getTable('token_bucket').get(key)
            if (!row) {
                return [
                    {
                        tokens: null,
                        capacity: null,
                        refill_rate: null,
                        last_refill: null,
                        now_s: now / 1000,
                    },
                ]
            }
            return [
                {
                    tokens: row.tokens,
                    capacity: row.capacity,
                    refill_rate: row.refill_rate,
                    // Stored in ms here; the real column is epoch seconds.
                    last_refill: (row.last_refill as number) / 1000,
                    now_s: now / 1000,
                },
            ]
        }
        if (sql.includes('individual_fixed_window')) {
            const row = this.getTable('individual_fixed_window').get(key)
            if (!row) return [{ count: null, window_start: null, now_ms: now }]
            return [
                {
                    count: row.count,
                    window_start: new Date(row.window_start as number).toISOString(),
                    now_ms: now,
                },
            ]
        }
        // fixed_window
        const row = this.getTable('fixed_window').get(key)
        if (!row) return [{ count: null, reset_ms: null, now_ms: now }]
        return [{ count: row.count, reset_ms: row.expires_at, now_ms: now }]
    }

    private handleSingleDelete(sql: string, params: unknown[]): Row[] {
        const key = params[0] as string

        if (sql.includes('sliding_window')) {
            const table = this.getTable('sliding_window_log')
            for (const [k, row] of table) {
                if ((row.key as string) === key) table.delete(k)
            }
            return []
        }
        if (sql.includes('individual_fixed_window')) {
            this.getTable('individual_fixed_window').delete(key)
            return []
        }
        if (sql.includes('token_bucket')) {
            this.getTable('token_bucket').delete(key)
            return []
        }
        this.getTable('fixed_window').delete(key)
        return []
    }

    private handlePrev(sql: string, params: unknown[]): Row[] {
        const keys = Array.isArray(params[0]) ? (params[0] as string[]) : [params[0] as string]
        const out: Row[] = []
        if (sql.includes('individual_fixed_window')) {
            const table = this.getTable('individual_fixed_window')
            for (const key of keys) {
                const row = table.get(key)
                if (row) out.push({ key, count: row.count, window_start: row.window_start })
            }
            return out
        }
        if (sql.includes('fixed_window')) {
            const table = this.getTable('fixed_window')
            for (const key of keys) {
                const row = table.get(key)
                if (row) out.push({ key, count: row.count, expires_at: row.expires_at })
            }
            return out
        }
        return []
    }

    private handlePrune(sql: string, params: unknown[]): Row[] {
        if (sql.includes('sliding_window')) {
            const table = this.getTable('sliding_window_log')
            if (sql.includes('expires_at')) {
                const now = Date.now()
                for (const [k, row] of table) {
                    if ((row.expires_at as number) < now) table.delete(k)
                }
            } else {
                const cutoffMs = typeof params[0] === 'number' ? (params[0] as number) : Date.now()
                for (const [k, row] of table) {
                    if ((row.ts as number) < cutoffMs) table.delete(k)
                }
            }
        }
        return []
    }

    /** Log-based check: params = [key, windowMs, limit, cost] (server clock simulated with Date.now()) */
    private handleSlidingLogCheck(_sql: string, params: unknown[]): Row[] {
        const key = params[0] as string
        const windowMs = params[1] as number
        const nowMs = Date.now()
        const cutoffMs = nowMs - windowMs
        const expiresAtMs = nowMs + windowMs * 2
        const limit = params[2] as number
        const cost = (params[3] as number) ?? 1

        const table = this.getTable('sliding_window_log')
        const entries: Row[] = []
        for (const row of table.values()) {
            if ((row.key as string) === key && (row.ts as number) > cutoffMs) {
                entries.push(row)
            }
        }
        const count = entries.length
        const allowed = count + cost <= limit
        const oldestTs =
            entries.length > 0
                ? Math.min(...entries.map(r => r.ts as number))
                : allowed
                  ? nowMs
                  : cutoffMs
        if (allowed) {
            for (let i = 0; i < cost; i++) {
                const newId = this.nextId++
                table.set(`${key}:${newId}`, { key, ts: nowMs, expires_at: expiresAtMs })
            }
        }
        return [
            {
                allowed,
                remaining: Math.max(0, limit - count - (allowed ? cost : 0)),
                oldest_ts_ms: oldestTs,
                now_ms: nowMs,
            },
        ]
    }

    /** Log-based batch: params = [keys[], windowMs, limit, costs[]] (server clock simulated with Date.now()) */
    private handleSlidingLogBatch(_sql: string, params: unknown[]): Row[] {
        const keys = params[0] as string[]
        const windowMs = params[1] as number
        const nowMs = Date.now()
        const cutoffMs = nowMs - windowMs
        const expiresAtMs = nowMs + windowMs * 2
        const limit = params[2] as number
        const costs = params[3] as number[] | undefined

        const table = this.getTable('sliding_window_log')
        return keys.map((key, ord) => {
            const cost = costs?.[ord] ?? 1
            const entries: Row[] = []
            for (const row of table.values()) {
                if ((row.key as string) === key && (row.ts as number) > cutoffMs) {
                    entries.push(row)
                }
            }
            const count = entries.length
            const allowed = count + cost <= limit
            const oldestTs =
                entries.length > 0
                    ? Math.min(...entries.map(r => r.ts as number))
                    : allowed
                      ? nowMs
                      : cutoffMs
            if (allowed) {
                for (let i = 0; i < cost; i++) {
                    const newId = this.nextId++
                    table.set(`${key}:${newId}`, { key, ts: nowMs, expires_at: expiresAtMs })
                }
            }
            return {
                ord: ord + 1,
                allowed,
                remaining: Math.max(0, limit - count - (allowed ? cost : 0)),
                oldest_ts_ms: oldestTs,
                now_ms: nowMs,
            }
        })
    }

    private handleUpdate(sql: string, params: unknown[]): Row[] {
        const normalized = sql.replace(/\s+/g, ' ').trim()
        const key = params[0] as string

        if (normalized.includes('token_bucket')) {
            const table = this.getTable('token_bucket')
            const existing = table.get(key)
            if (!existing) return []

            const now = Date.now()
            const elapsed = (now - (existing.last_refill as number)) / 1000
            const capacity = existing.capacity as number
            const refill_rate = existing.refill_rate as number
            const refilled = Math.min(capacity, (existing.tokens as number) + elapsed * refill_rate)
            const allowed = refilled >= 1

            const tokens = allowed ? refilled - 1 : refilled
            const last_refill = now

            table.set(key, { ...existing, tokens, last_refill })
            return [
                {
                    tokens,
                    capacity,
                    refill_rate,
                    last_refill,
                    allowed,
                },
            ]
        }

        return []
    }

    private handleBatchUpsert(sql: string, params: unknown[]): Row[] {
        const keys = params[0] as string[]

        if (sql.includes('individual_fixed_window')) {
            const intervalStr = params[1] as string
            const windowMs =
                typeof intervalStr === 'string' ? parseInt(intervalStr.split(' ')[0]!, 10) : 60000
            const limit = params[2] as number
            const costs = params[3] as number[] | undefined
            return keys.flatMap((key, i) => {
                const res = this.individualFixedWindowUpsert(key, windowMs, limit, costs?.[i] ?? 1)
                return res.map(r => ({ ...r, key }))
            })
        }
        if (sql.includes('fixed_window')) {
            const windowMs = 500
            const limit = params[2] as number
            const costs = params[3] as number[] | undefined
            return keys.flatMap((key, i) => {
                const res = this.fixedWindowUpsert(key, windowMs, limit, costs?.[i] ?? 1)
                return res.map(r => ({ ...r, key }))
            })
        }
        if (sql.includes('token_bucket')) {
            const capacity = params[1] as number
            const refillRate = params[2] as number
            const costs = params[4] as number[] | undefined
            return keys.flatMap((key, i) => {
                const res = this.tokenBucketUpsert(key, capacity, refillRate, costs?.[i] ?? 1)
                return res.map(r => ({ ...r, key }))
            })
        }

        return []
    }

    private handleUpsert(sql: string, params: unknown[]): Row[] {
        const key = params[0] as string

        if (sql.includes('individual_fixed_window')) {
            const intervalStr = params[1] as string
            const windowMs =
                typeof intervalStr === 'string' ? parseInt(intervalStr.split(' ')[0]!, 10) : 60000
            return this.individualFixedWindowUpsert(
                key,
                windowMs,
                params[2] as number,
                (params[3] as number) ?? 1
            )
        }
        if (sql.includes('fixed_window')) {
            const windowMs = 500
            return this.fixedWindowUpsert(
                key,
                windowMs,
                params[2] as number,
                (params[3] as number) ?? 1
            )
        }
        if (sql.includes('token_bucket')) {
            const capacity = params[1] as number
            const refillRate = params[2] as number
            return this.tokenBucketUpsert(key, capacity, refillRate, (params[4] as number) ?? 1)
        }

        return []
    }

    private fixedWindowUpsert(key: string, windowMs: number, limit: number, cost = 1): Row[] {
        const table = this.getTable('fixed_window')
        const now = Date.now()
        const windowStart = Math.floor(now / windowMs) * windowMs
        const expiresAt = windowStart + windowMs
        const existing = table.get(key)

        if (!existing || (existing.expires_at as number) <= now) {
            const count = cost <= limit ? cost : 0
            table.set(key, { count, expires_at: expiresAt })
            return [{ count, reset_ms: expiresAt, allowed: cost <= limit, now_ms: now }]
        }

        const current = existing.count as number
        const allowed = current + cost <= limit
        const count = allowed ? current + cost : current
        if (allowed) table.set(key, { ...existing, count })
        return [{ count, reset_ms: existing.expires_at as number, allowed, now_ms: now }]
    }

    private tokenBucketUpsert(key: string, capacity: number, refillRate: number, cost = 1): Row[] {
        const table = this.getTable('token_bucket')
        const now = Date.now()
        const existing = table.get(key)

        if (!existing) {
            if (cost > capacity) {
                return [
                    {
                        tokens: capacity,
                        capacity,
                        refill_rate: refillRate,
                        last_refill: now,
                        allowed: false,
                    },
                ]
            }
            table.set(key, {
                tokens: capacity - cost,
                last_refill: now,
                capacity,
                refill_rate: refillRate,
            })
            return [
                {
                    tokens: capacity - cost,
                    capacity,
                    refill_rate: refillRate,
                    last_refill: now,
                    allowed: true,
                },
            ]
        }

        const elapsed = (now - (existing.last_refill as number)) / 1000
        const refilled = Math.min(
            capacity,
            (existing.tokens as number) + elapsed * (existing.refill_rate as number)
        )

        if (refilled >= cost) {
            const consumed = this.tokenBucketConsume(key, cost)
            return [
                {
                    ...consumed,
                    capacity,
                    refill_rate: refillRate,
                    last_refill: table.get(key)!.last_refill,
                    allowed: true,
                },
            ]
        }

        return [
            {
                tokens: refilled,
                capacity,
                refill_rate: refillRate,
                last_refill: existing.last_refill,
                allowed: false,
            },
        ]
    }

    private tokenBucketConsume(key: string, cost = 1): Row {
        const table = this.getTable('token_bucket')
        const existing = table.get(key)!
        const now = Date.now()
        const elapsed = (now - (existing.last_refill as number)) / 1000
        const refilled = Math.min(
            existing.capacity as number,
            (existing.tokens as number) + elapsed * (existing.refill_rate as number)
        )
        const tokens = Math.max(0, refilled - cost)

        table.set(key, { ...existing, tokens, last_refill: now })
        return { tokens }
    }

    private individualFixedWindowUpsert(
        key: string,
        windowMs: number,
        limit: number,
        cost = 1
    ): Row[] {
        const table = this.getTable('individual_fixed_window')
        const now = Date.now()
        const existing = table.get(key)
        const expired = existing && (existing.window_start as number) + windowMs <= now

        if (!existing || expired) {
            const windowStart = now
            const count = cost <= limit ? cost : 0
            table.set(key, { count, window_start: windowStart, expires_at: now + windowMs })
            return [
                {
                    count,
                    window_start: new Date(windowStart).toISOString(),
                    expires_at: new Date(now + windowMs).toISOString(),
                    allowed: cost <= limit,
                    now_ms: now,
                },
            ]
        }

        const current = existing.count as number
        const allowed = current + cost <= limit
        const count = allowed ? current + cost : current
        if (allowed) table.set(key, { ...existing, count })
        return [
            {
                count,
                window_start: new Date(existing.window_start as number).toISOString(),
                expires_at: new Date(existing.expires_at as number).toISOString(),
                allowed,
                now_ms: now,
            },
        ]
    }

    async end(): Promise<void> {
        this.tables.clear()
    }
}
