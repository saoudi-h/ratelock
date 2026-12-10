import type { FixedWindowResult, IndividualFixedWindowOptions, Limiter } from '@ratelock/core'
import {
    resolveCosts,
    validateCost,
    validateFixedWindowOptions,
    withCache,
    withCircuitBreaker,
    withFallback,
    withRetry,
} from '@ratelock/core'

import type { LocalLimiterBaseConfig } from './types'

type Entry = { count: number; start: number }

export type IndividualFixedWindowLimiterConfig = IndividualFixedWindowOptions &
    LocalLimiterBaseConfig

export async function individualFixedWindow(
    config: IndividualFixedWindowLimiterConfig
): Promise<Limiter<FixedWindowResult>> {
    validateFixedWindowOptions(config)
    const { limit, windowMs, prefix = 'ifw', maxSize = 100000 } = config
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
            if (entry && now >= entry.start + windowMs) state.delete(key)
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
        async check(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const key = `${prefix}:${id}`
            const now = Date.now()
            const entry = state.get(key)
            const live = entry && now < entry.start + windowMs ? entry : undefined
            const count = live?.count ?? 0

            // Fit-or-nothing: a denied check consumes nothing and does not
            // anchor a new window.
            if (count + cost <= limit) {
                const next: Entry = live
                    ? { count: count + cost, start: live.start }
                    : { count: cost, start: now }
                state.delete(key)
                state.set(key, next)
                evictOverflow()
                if (++ops % 100 === 0) sweep()
                return {
                    allowed: true,
                    remaining: limit - next.count,
                    reset: next.start + windowMs,
                }
            }

            if (live) {
                // Refresh recency so active keys survive LRU eviction.
                state.delete(key)
                state.set(key, live)
                return {
                    allowed: false,
                    remaining: limit - count,
                    reset: live.start + windowMs,
                }
            }
            state.delete(key)
            return { allowed: false, remaining: limit, reset: now + windowMs }
        },

        async checkBatch(ids: string[], costs?: number[]): Promise<FixedWindowResult[]> {
            const resolved = resolveCosts(ids.length, costs)
            return Promise.all(ids.map((id, i) => limiter.check(id, resolved[i])))
        },
        async peek(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const key = `${prefix}:${id}`
            const now = Date.now()
            const entry = state.get(key)
            if (!entry || now >= entry.start + windowMs) {
                return { allowed: cost <= limit, remaining: limit, reset: now + windowMs }
            }
            state.delete(key)
            state.set(key, entry)
            return {
                allowed: entry.count + cost <= limit,
                remaining: Math.max(0, limit - entry.count),
                reset: entry.start + windowMs,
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
