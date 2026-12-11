import type { Limiter, TokenBucketOptions, TokenBucketResult } from '@ratelock/core'
import {
    resolveCosts,
    validateCost,
    validateTokenBucketOptions,
    withCache,
    withCircuitBreaker,
    withFallback,
    withRetry,
} from '@ratelock/core'

import type { LocalLimiterBaseConfig } from './types'

type Bucket = { tokens: number; lastRefill: number }

export type TokenBucketLimiterConfig = TokenBucketOptions & LocalLimiterBaseConfig

export async function tokenBucket(
    config: TokenBucketLimiterConfig
): Promise<Limiter<TokenBucketResult>> {
    validateTokenBucketOptions(config)
    const { capacity, refillRate, prefix = 'tb', maxSize = 100000 } = config
    const state = new Map<string, Bucket>()
    let ops = 0

    let sweepIterator = state.keys()

    const sweep = () => {
        const now = Date.now()
        let scanned = 0
        while (scanned < 100 && state.size > 0) {
            let next = sweepIterator.next()
            if (next.done) {
                sweepIterator = state.keys()
                next = sweepIterator.next()
                if (next.done) break
            }
            const key = next.value
            const bucket = state.get(key)
            if (bucket) {
                const elapsed = (now - bucket.lastRefill) / 1000
                const tokens = Math.min(capacity, bucket.tokens + elapsed * refillRate)
                if (tokens >= capacity) state.delete(key)
            }
            scanned++
        }
    }

    // Strict bound: evict least-recently-used entries until size <= maxSize.
    const evictOverflow = () => {
        while (state.size > maxSize) {
            const first = state.keys().next().value
            if (first === undefined) break
            state.delete(first)
        }
    }

    let limiter: Limiter<TokenBucketResult> = {
        async check(id: string, cost = 1): Promise<TokenBucketResult> {
            validateCost(cost)
            const key = `${prefix}:${id}`
            const now = Date.now()
            let bucket = state.get(key)

            if (!bucket) {
                if (cost > capacity) {
                    return {
                        allowed: false,
                        remaining: capacity,
                        tokens: capacity,
                        refillTime: Math.ceil(((cost - capacity) / refillRate) * 1000),
                    }
                }
                bucket = { tokens: capacity - cost, lastRefill: now }
                state.set(key, bucket)
                evictOverflow()
                if (++ops % 100 === 0) sweep()
                return {
                    allowed: true,
                    remaining: capacity - cost,
                    tokens: capacity - cost,
                    refillTime: 0,
                }
            }

            const elapsed = (now - bucket.lastRefill) / 1000
            const refilled = Math.min(capacity, bucket.tokens + elapsed * refillRate)

            if (refilled >= cost) {
                bucket.tokens = refilled - cost
                bucket.lastRefill = now
                state.delete(key)
                state.set(key, bucket)
                return {
                    allowed: true,
                    remaining: Math.floor(bucket.tokens),
                    tokens: Math.floor(bucket.tokens),
                    refillTime: 0,
                }
            }

            // Refresh recency so active keys survive LRU eviction.
            state.delete(key)
            state.set(key, bucket)

            return {
                allowed: false,
                remaining: Math.floor(refilled),
                tokens: Math.floor(refilled),
                refillTime: Math.ceil(((cost - refilled) / refillRate) * 1000),
            }
        },

        async checkBatch(ids: string[], costs?: number[]): Promise<TokenBucketResult[]> {
            const resolved = resolveCosts(ids.length, costs)
            return Promise.all(ids.map((id, i) => limiter.check(id, resolved[i])))
        },
        async peek(id: string, cost = 1): Promise<TokenBucketResult> {
            validateCost(cost)
            const key = `${prefix}:${id}`
            const bucket = state.get(key)
            if (!bucket) {
                const allowed = cost <= capacity
                return {
                    allowed,
                    remaining: capacity,
                    tokens: capacity,
                    refillTime: allowed ? 0 : Math.ceil(((cost - capacity) / refillRate) * 1000),
                }
            }
            const now = Date.now()
            const refilled = Math.min(
                capacity,
                bucket.tokens + ((now - bucket.lastRefill) / 1000) * refillRate
            )
            state.delete(key)
            state.set(key, bucket)
            const allowed = refilled >= cost
            return {
                allowed,
                remaining: Math.floor(refilled),
                tokens: Math.floor(refilled),
                refillTime: allowed ? 0 : Math.ceil(((cost - refilled) / refillRate) * 1000),
            }
        },

        async delete(id: string): Promise<void> {
            state.delete(`${prefix}:${id}`)
        },

        async destroy() {
            state.clear()
        },
    }

    if (config.cache) limiter = withCache(limiter, config.cache)
    if (config.retry) limiter = withRetry(limiter, config.retry)
    if (config.circuitBreaker) limiter = withCircuitBreaker(limiter, config.circuitBreaker)
    if (config.fallback) limiter = withFallback(limiter, config.fallback)

    return limiter
}
