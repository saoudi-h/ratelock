import type { BaseResult, CacheConfig, Limiter } from './types'
import { resolveCosts, validateCost } from './validate'

type CacheEntry<T> = { value: T; expiresAt: number }

function isDeniedResult(value: unknown): value is BaseResult & { allowed: false } {
    return (
        typeof value === 'object' && value !== null && 'allowed' in value && value.allowed === false
    )
}

/**
 * Wrap a rate limiter with a local in-memory cache decorator.
 *
 * **DDoS Shield Architecture:**
 * - Caches ONLY blocked/denied results (`allowed: false`) for `ttlMs` (e.g., 100ms or 1s).
 * - Instantaneously intercepts subsequent spam/DDoS requests in-memory without hitting downstream databases.
 * - Does NOT cache allowed results (`allowed: true`) to ensure rate counts increment accurately.
 *
 * The returned limiter exposes an `invalidate(id)` method — call it to evict a
 * cached "denied" decision early (e.g. after admin action), forcing the next
 * `check(id)` to hit the underlying limiter rather than waiting for `ttlMs`.
 *
 * @param limiter The downstream RateLimiter engine to decorate.
 * @param config Optional cache settings specifying `ttlMs` and `maxSize`.
 * @returns An decorated RateLimiter engine with memory caching.
 */
export function withCache<T>(limiter: Limiter<T>, config?: CacheConfig): Limiter<T> {
    if (!config) return limiter

    const cache = new Map<string, CacheEntry<T>>()

    const get = (id: string): T | undefined => {
        const entry = cache.get(id)
        if (!entry) return undefined
        if (Date.now() > entry.expiresAt) {
            cache.delete(id)
            return undefined
        }
        return entry.value
    }

    const set = (id: string, value: T) => {
        if (!cache.has(id) && cache.size >= config.maxSize) {
            const first = cache.keys().next().value
            if (first) cache.delete(first)
        }
        cache.set(id, { value, expiresAt: Date.now() + config.ttlMs })
    }

    // A denial at one cost says nothing about another cost, so entries are
    // keyed by the (id, cost) pair. invalidate/delete evict every cost
    // variant of the identifier. The JSON pair key cannot collide with a
    // different identifier, whatever characters the id contains.
    const keyFor = (id: string, cost: number): string => JSON.stringify([id, cost])
    const evictId = (id: string): void => {
        for (const key of cache.keys()) {
            const parsed = JSON.parse(key) as [string, number]
            if (parsed[0] === id) cache.delete(key)
        }
    }

    return {
        async check(id: string, cost = 1): Promise<T> {
            validateCost(cost)
            const key = keyFor(id, cost)
            const cached = get(key)
            if (cached) return cached
            const result = await limiter.check(id, cost)
            if (isDeniedResult(result)) {
                set(key, result)
            }
            return result
        },
        async checkBatch(ids: string[], costs?: number[]): Promise<T[]> {
            const resolved = resolveCosts(ids.length, costs)
            const results: T[] = Array.from({ length: ids.length }) as T[]
            const uncachedIndices: number[] = []
            const uncachedIds: string[] = []
            const uncachedCosts: number[] = []

            for (let i = 0; i < ids.length; i++) {
                const id = ids[i]!
                const cached = get(keyFor(id, resolved[i]!))
                if (cached) {
                    results[i] = cached
                } else {
                    uncachedIndices.push(i)
                    uncachedIds.push(id)
                    uncachedCosts.push(resolved[i]!)
                }
            }

            if (uncachedIds.length > 0) {
                const freshResults = await limiter.checkBatch(uncachedIds, uncachedCosts)
                for (let j = 0; j < uncachedIds.length; j++) {
                    const idx = uncachedIndices[j]!
                    const res = freshResults[j]!
                    results[idx] = res
                    if (isDeniedResult(res)) {
                        set(keyFor(uncachedIds[j]!, uncachedCosts[j]!), res)
                    }
                }
            }

            return results
        },
        invalidate(id: string): void {
            evictId(id)
        },
        // Peek bypasses the cache: it must report live backend state, and a
        // cached denial would be stale the moment quota frees up.
        ...(limiter.peek
            ? {
                  peek: (id: string, cost?: number): Promise<T> => {
                      if (cost !== undefined) validateCost(cost)
                      return limiter.peek!(id, cost)
                  },
              }
            : {}),
        ...(limiter.delete
            ? {
                  delete: async (id: string): Promise<void> => {
                      evictId(id)
                      await limiter.delete!(id)
                  },
              }
            : {}),
        async destroy() {
            cache.clear()
            await limiter.destroy?.()
        },
    }
}
