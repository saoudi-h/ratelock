import type { FixedWindowOptions, FixedWindowResult, Limiter } from '@ratelock/core'
import {
    validateFixedWindowOptions,
    withCache,
    withCircuitBreaker,
    withFallback,
    withRetry,
} from '@ratelock/core'

import type { LocalLimiterBaseConfig } from './types'

type Entry = { count: number; reset: number }

export type FixedWindowLimiterConfig = FixedWindowOptions & LocalLimiterBaseConfig

export async function fixedWindow(
    config: FixedWindowLimiterConfig
): Promise<Limiter<FixedWindowResult>> {
    validateFixedWindowOptions(config)
    const { limit, windowMs, prefix = 'fw', maxSize = 100000 } = config
    const state = new Map<string, Entry>()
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
            const entry = state.get(key)
            if (entry && now >= entry.reset) state.delete(key)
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

    let limiter: Limiter<FixedWindowResult> = {
        async check(id: string): Promise<FixedWindowResult> {
            const key = `${prefix}:${id}`
            const now = Date.now()
            const entry = state.get(key)

            const windowStart = Math.floor(now / windowMs) * windowMs
            const reset = windowStart + windowMs

            if (!entry || now >= entry.reset) {
                state.delete(key)
                state.set(key, { count: 1, reset })
                evictOverflow()
                if (++ops % 100 === 0) sweep()
                return { allowed: true, remaining: limit - 1, reset }
            }

            const allowed = entry.count < limit
            if (allowed) entry.count++
            // Refresh recency: Map order is insertion order, so an active
            // key must move to the end to survive LRU eviction.
            state.delete(key)
            state.set(key, entry)

            return {
                allowed,
                remaining: Math.max(0, limit - entry.count - (allowed ? 0 : 1)),
                reset: entry.reset,
            }
        },

        checkBatch(ids: string[]): Promise<FixedWindowResult[]> {
            return Promise.all(ids.map(id => limiter.check(id)))
        },
        async peek(id: string): Promise<FixedWindowResult> {
            const key = `${prefix}:${id}`
            const now = Date.now()
            const entry = state.get(key)
            if (!entry || now >= entry.reset) {
                return {
                    allowed: true,
                    remaining: limit,
                    reset: Math.floor(now / windowMs) * windowMs + windowMs,
                }
            }
            state.delete(key)
            state.set(key, entry)
            return {
                allowed: entry.count < limit,
                remaining: Math.max(0, limit - entry.count),
                reset: entry.reset,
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
