import type { UpstashRedisClient } from '../src/types'

type Row = { value: string; expiresAt: number }
type ZSetElement = { member: string; score: number }
type ZSet = { elements: ZSetElement[]; expiresAt: number }
type Hash = { fields: Record<string, string>; expiresAt: number }
type PendingCall = { sha1: string; keys: string[]; args: string[] }

/** A small in-memory Redis script interpreter for fast Upstash contract tests. */
class MockRedisScriptEngine {
    private store = new Map<string, Row>()
    private zsets = new Map<string, ZSet>()
    private hashes = new Map<string, Hash>()
    private scripts = new Map<string, string>()

    scriptLoad(script: string): string {
        const hash = `mocksha1${Math.random().toString(36).substring(7)}`
        this.scripts.set(hash, script)
        return hash
    }

    async evalSha(sha1: string, keys: string[], args: string[]): Promise<unknown> {
        const script = this.scripts.get(sha1)
        if (!script) throw new Error('NOSCRIPT No matching script. Please use EVAL.')
        return this.eval(script, keys, args)
    }

    private cleanExpired(now: number): void {
        for (const [key, value] of this.store) {
            if (value.expiresAt <= now) this.store.delete(key)
        }
        for (const [key, value] of this.zsets) {
            if (value.expiresAt <= now) this.zsets.delete(key)
        }
        for (const [key, value] of this.hashes) {
            if (value.expiresAt <= now) this.hashes.delete(key)
        }
    }

    private eval(script: string, keys: string[], args: string[]): unknown {
        const normalized = script.replace(/\s+/g, ' ').trim()
        const now = Date.now()
        this.cleanExpired(now)

        // Delete script: `redis.call('DEL', KEYS[...])` as the whole script.
        if (normalized.startsWith(`redis.call('DEL', KEYS[`)) {
            let deleted = 0
            for (const key of keys) {
                if (this.store.delete(key)) deleted++
                if (this.zsets.delete(key)) deleted++
                if (this.hashes.delete(key)) deleted++
            }
            return deleted
        }

        // Peek scripts (read-only variants of the check scripts below).
        if (normalized.includes('ratelock-peek')) {
            if (normalized.includes('ZCARD')) {
                const key = keys[0]!
                const windowMs = Number(args[0])
                const limit = Number(args[1])
                const zset = this.zsets.get(key)
                const elements = zset ? zset.elements.filter(el => el.score > now - windowMs) : []
                if (zset) zset.elements = elements
                const cost = Number(args[2] ?? 1)
                const count = elements.length
                const oldestTs = elements.length > 0 ? elements[0]!.score : now - windowMs
                return [
                    count + cost <= limit ? 1 : 0,
                    count,
                    Math.max(0, limit - count),
                    0,
                    oldestTs,
                    now,
                ]
            }
            if (normalized.includes('HMGET')) {
                const key = keys[0]!
                const capacity = Number(args[0])
                const refillRate = Number(args[1])
                const hash = this.hashes.get(key)
                const tokens = hash ? Number(hash.fields['tokens']) : capacity
                const lastRefill = hash ? Number(hash.fields['last_refill']) : now
                const refilled = Math.min(
                    capacity,
                    tokens + ((now - lastRefill) / 1000) * refillRate
                )
                const cost = Number(args[2] ?? 1)
                const allowed = refilled >= cost ? 1 : 0
                const refillTime =
                    allowed === 1 ? 0 : Math.ceil(((cost - refilled) / refillRate) * 1000)
                return [allowed, Math.floor(refilled), refillTime]
            }
            if (normalized.includes('startKey')) {
                const windowMs = Number(args[0])
                const limit = Number(args[1])
                const cost = Number(args[2] ?? 1)
                const startRow = this.store.get(keys[0]!)
                const start = startRow ? Number(startRow.value) : NaN
                if (!startRow || now >= start + windowMs) {
                    return [cost <= limit ? 1 : 0, 0, limit, now + windowMs]
                }
                const countRow = this.store.get(keys[1]!)
                const current = countRow ? Number(countRow.value) : 0
                return [
                    current + cost <= limit ? 1 : 0,
                    current,
                    Math.max(0, limit - current),
                    start + windowMs,
                ]
            }
            const key = keys[0]!
            const windowMs = Number(args[0])
            const limit = Number(args[1])
            const windowStart = Math.floor(now / windowMs) * windowMs
            const ttl = windowStart + windowMs - now
            const cost = Number(args[2] ?? 1)
            const row = this.store.get(key)
            const current = row ? Number(row.value) : 0
            return [
                current + cost <= limit ? 1 : 0,
                current,
                Math.max(0, limit - current),
                ttl,
                now,
            ]
        }

        if (normalized.includes('math.floor(now / window) * window')) {
            const key = keys[0]!
            const windowMs = Number(args[0])
            const limit = Number(args[1])
            const windowStart = Math.floor(now / windowMs) * windowMs
            const ttl = windowStart + windowMs - now
            const cost = Number(args[2] ?? 1)
            const existing = this.store.get(key)
            let current = existing ? Number(existing.value) : 0
            const allowed = current + cost <= limit ? 1 : 0
            if (allowed === 1) {
                current += cost
                this.store.set(key, {
                    value: String(current),
                    expiresAt: existing?.expiresAt ?? now + ttl,
                })
            }
            return [allowed, current, Math.max(0, limit - current), ttl, now]
        }

        if (normalized.includes('ZREMRANGEBYSCORE')) {
            const key = keys[0]!
            const windowMs = Number(args[0])
            const limit = Number(args[1])
            const uid = args[2]!
            const zset = this.zsets.get(key) ?? { elements: [], expiresAt: now + windowMs }
            zset.elements = zset.elements.filter(element => element.score > now - windowMs)
            const cost = Number(args[3] ?? 1)
            const current = zset.elements.length
            const allowed = current + cost <= limit ? 1 : 0
            const remaining = Math.max(0, limit - current - (allowed === 1 ? cost : 0))
            if (allowed === 1) {
                for (let i = 1; i <= cost; i++) {
                    zset.elements.push({ member: `${now}:${uid}:${i}`, score: now })
                }
                zset.expiresAt = now + windowMs
            }
            this.zsets.set(key, zset)
            const ttl = zset.expiresAt - now
            const oldest = zset.elements[0]?.score ?? now - windowMs
            return [allowed, current + (allowed === 1 ? cost : 0), remaining, ttl, oldest, now]
        }

        if (normalized.includes('HMGET') && normalized.includes('HMSET')) {
            const key = keys[0]!
            const capacity = Number(args[0])
            const refillRate = Number(args[1])
            const hash = this.hashes.get(key) ?? {
                fields: { tokens: String(capacity), last_refill: String(now) },
                expiresAt: now + 3_600_000,
            }
            const previousTokens = Number(hash.fields.tokens)
            const lastRefill = Number(hash.fields.last_refill)
            let tokens = Math.min(
                capacity,
                previousTokens + ((now - lastRefill) / 1000) * refillRate
            )
            const cost = Number(args[3] ?? 1)
            const allowed = tokens >= cost ? 1 : 0
            if (allowed) tokens -= cost
            hash.fields.tokens = String(tokens)
            hash.fields.last_refill = String(now)
            hash.expiresAt = now + 3_600_000
            this.hashes.set(key, hash)
            const refillTime =
                allowed === 1
                    ? tokens < 1
                        ? Math.ceil(((1 - tokens) / refillRate) * 1000)
                        : 0
                    : Math.ceil(((cost - tokens) / refillRate) * 1000)
            return [allowed, Math.floor(tokens), refillTime]
        }

        if (normalized.includes('startKey') && normalized.includes('countKey')) {
            const startKey = keys[0]!
            const countKey = keys[1]!
            const windowMs = Number(args[0])
            const limit = Number(args[1])
            const cost = Number(args[2] ?? 1)
            const startRow = this.store.get(startKey)
            let start = startRow ? Number(startRow.value) : now
            const fresh = !startRow || now >= start + windowMs
            if (fresh) start = now

            let current = 0
            if (!fresh) {
                const countRow = this.store.get(countKey)
                current = countRow ? Number(countRow.value) : 0
            }

            // Fit-or-nothing: denied checks write nothing (see Lua).
            if (current + cost > limit) {
                return [0, current, Math.max(0, limit - current), start + windowMs]
            }

            if (fresh) {
                this.store.set(startKey, { value: String(start), expiresAt: now + windowMs })
                this.store.delete(countKey)
                current = 0
            }

            const ttl = Math.max(1, start + windowMs - now)
            const countRecord = this.store.get(countKey) ?? { value: '0', expiresAt: now + ttl }
            current += cost
            this.store.set(countKey, { value: String(current), expiresAt: countRecord.expiresAt })
            return [1, current, Math.max(0, limit - current), start + windowMs]
        }

        throw new Error(`Unsupported Mock Lua Script: ${normalized}`)
    }
}

/** A fake with the same command methods used by `@upstash/redis`. */
export function createMockUpstashClient(): UpstashRedisClient {
    const engine = new MockRedisScriptEngine()
    const client = {
        async scriptLoad(script: string): Promise<string> {
            return engine.scriptLoad(script)
        },
        async evalsha(sha1: string, keys: string[], args: string[]): Promise<unknown> {
            return engine.evalSha(sha1, keys, args)
        },
        pipeline() {
            const calls: PendingCall[] = []
            return {
                evalsha(sha1: string, keys: string[], args: string[]): void {
                    calls.push({ sha1, keys, args })
                },
                async exec(): Promise<unknown[]> {
                    const results: unknown[] = []
                    for (const call of calls) {
                        results.push(await client.evalsha(call.sha1, call.keys, call.args))
                    }
                    return results
                },
            }
        },
    }

    return client as UpstashRedisClient
}
