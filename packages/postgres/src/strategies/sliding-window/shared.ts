export const TABLE = 'ratelock.sliding_window'

export function buildKey(prefix: string, id: string): string {
    return `${prefix}:${id}`
}

export type SlidingWindowCheckResult = {
    allowed: boolean
    remaining: number
    reset: number
    windowStart: number
    windowEnd: number
}

/**
 * Build the result from log-based primitives.
 *
 * - `count`: number of entries currently in the sliding window for this key.
 * - `oldestTsMs`: epoch ms of the oldest entry still within the window.
 *   Mirrors what Redis returns via ZRANGE 0 0 WITHSCORES and local via
 *   `timestamps[0]`.
 * - `nowMs`: current epoch ms at check time.
 * - `windowMs`, `limit`, `allowed`: straight pass-through.
 *
 * Result semantics (matches @ratelock/redis ZSET and @ratelock/local Map):
 * - `windowStart`: oldest request timestamp still in window (or `cutoff` if
 *   the set is empty, like Redis does with `now - windowMs`).
 * - `windowEnd` / `reset`: `oldestTs + windowMs` — the moment the oldest
 *   entry exits the window, freeing a slot.
 * - `remaining`: `limit - count`, clamped at 0.
 */
/**
 * Peek variant of `buildResult`: no consumption happened, so `remaining`
 * does not subtract 1 and `allowed` is "a check now would pass".
 * `oldestTsMs` is 0 when the window holds no entry.
 */
export function buildPeekResult(
    count: number,
    oldestTsMs: number,
    nowMs: number,
    windowMs: number,
    limit: number,
    cost = 1
): SlidingWindowCheckResult {
    const remaining = Math.max(0, limit - count)
    const windowStart = oldestTsMs > 0 ? oldestTsMs : nowMs - windowMs
    const windowEnd = windowStart + windowMs
    return {
        allowed: count + cost <= limit,
        remaining,
        reset: windowEnd,
        windowStart,
        windowEnd,
    }
}

export function buildResult(
    count: number,
    oldestTsMs: number,
    nowMs: number,
    windowMs: number,
    limit: number,
    allowed: boolean,
    cost = 1
): SlidingWindowCheckResult {
    const remaining = Math.max(0, limit - count - (allowed ? cost : 0))
    const windowStart = oldestTsMs > 0 ? oldestTsMs : nowMs - windowMs
    const windowEnd = windowStart + windowMs
    return {
        allowed,
        remaining,
        reset: windowEnd,
        windowStart,
        windowEnd,
    }
}
