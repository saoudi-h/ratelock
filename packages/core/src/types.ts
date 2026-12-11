/** A rate limiter instance capable of checking and batch-checking identifiers. */
export interface Limiter<T> {
    /**
     * Check whether the given identifier is allowed under the rate limit.
     *
     * `cost` is how much quota this check consumes (default 1). It must be a
     * positive integer. When the remaining quota is smaller than `cost`, the
     * check is denied and nothing is consumed.
     */
    check(id: string, cost?: number): Promise<T>
    /**
     * Check multiple identifiers in a single call. `costs`, when given, is
     * parallel to `ids` (same length) and carries each identifier's cost.
     */
    checkBatch(ids: string[], costs?: number[]): Promise<T[]>
    /**
     * Return the current result for the given identifier without consuming
     * any quota. `allowed` reports whether a `check()` with the given cost
     * (default 1) right now would pass, and `remaining`/`tokens` reflect the
     * state before this call. Optional: present on all built-in engine
     * limiters.
     */
    peek?(id: string, cost?: number): Promise<T>
    /**
     * Delete all stored state for the given identifier. The next `check()`
     * starts from a fresh quota. Deleting an unknown identifier is a no-op.
     * Optional: present on all built-in engine limiters.
     */
    delete?(id: string): Promise<void>
    /** Release resources held by this limiter (connections, timers, etc.). */
    destroy?(): Promise<void>
    /**
     * Manually evict a cached decision for the given identifier, forcing the
     * next `check()` to hit the underlying limiter. Only present when the
     * limiter is wrapped with `withCache`; a no-op otherwise.
     */
    invalidate?(id: string): void
}

/** Base result returned by all rate limiter strategies. */
export type BaseResult = {
    allowed: boolean
}

/** Result from a fixed-window rate limiter. */
export type FixedWindowResult = BaseResult & {
    /** Number of requests remaining in the current window. */
    remaining: number
    /** Epoch timestamp (ms) when the current window resets. */
    reset: number
}

/** Result from a sliding-window rate limiter. */
export type SlidingWindowResult = BaseResult & {
    /** Number of requests remaining in the current window. */
    remaining: number
    /**
     * Epoch timestamp (ms) when the oldest entry expires and a slot frees up.
     * Equal to `windowEnd`.
     */
    reset: number
    /**
     * Epoch timestamp (ms) of the oldest entry still in the window, or
     * `now - windowMs` when the window is empty. An entry at exactly
     * `now - windowMs` is outside the window.
     */
    windowStart: number
    /** Epoch timestamp (ms) of `windowStart + windowMs`. */
    windowEnd: number
}

/** Result from a token-bucket rate limiter. */
export type TokenBucketResult = BaseResult & {
    /** Number of tokens remaining after this check. */
    remaining: number
    /** Current token count (same as remaining). */
    tokens: number
    /** Milliseconds until the next token is available (0 if allowed). */
    refillTime: number
}

/** Configuration options for fixed-window rate limiters. */
export type FixedWindowOptions = {
    /** Maximum number of requests allowed per window. */
    limit: number
    /** Duration of the window in milliseconds. */
    windowMs: number
}

/** Configuration options for sliding-window rate limiters. */
export type SlidingWindowOptions = {
    /** Maximum number of requests allowed per window. */
    limit: number
    /** Duration of the window in milliseconds. */
    windowMs: number
}

/** Configuration options for token-bucket rate limiters. */
export type TokenBucketOptions = {
    /** Maximum number of tokens the bucket can hold. */
    capacity: number
    /** Number of tokens added per second. */
    refillRate: number
}

/** Configuration options for individual (per-key) fixed-window rate limiters. */
export type IndividualFixedWindowOptions = {
    /** Maximum number of requests allowed per window per key. */
    limit: number
    /** Duration of the window in milliseconds. */
    windowMs: number
}

/** Configuration for the in-memory denial cache decorator. */
export type CacheConfig = {
    /** Maximum number of entries in the cache. */
    maxSize: number
    /**
     * Time-to-live for cached entries in milliseconds.
     *
     * Keep this **<= the smallest window duration in use**. A cached "denied"
     * decision stays valid until it expires — if `ttlMs` outlives the rate
     * limit window, a user whose window has reset will still be denied until
     * the cache entry expires, leading to over-throttling.
     *
     * If you can't guarantee that bound at runtime, prefer a small value
     * (e.g. 100ms) and use `limiter.invalidate(id)` to bust a stale entry
     * explicitly (e.g. when an admin lifts a ban).
     */
    ttlMs: number
}

/** Configuration for the retry decorator with exponential backoff. */
export type RetryConfig = {
    /** Maximum number of attempts before giving up. */
    maxAttempts: number
    /** Initial delay between retries in milliseconds (default: 100). */
    baseDelayMs?: number
    /** Maximum delay between retries in milliseconds (default: 2000). */
    maxDelayMs?: number
    /**
     * Decide whether an error is worth retrying. Return `false` to rethrow
     * immediately. Default: retry every error.
     *
     * Note: `check()` consumes quota on the backend, so retrying after an
     * ambiguous failure (the backend applied the check but the response was
     * lost) counts the identifier twice. Restrict retries to errors that
     * happen before the backend could have applied the check, such as
     * connection failures.
     */
    shouldRetry?: (err: unknown) => boolean
}

/** Configuration for the circuit breaker decorator. */
export type CircuitBreakerConfig = {
    /** Number of consecutive failures before opening the circuit. */
    failureThreshold: number
    /** Milliseconds to wait before attempting recovery (half-open state). @default 30_000 */
    recoveryTimeoutMs?: number
}

/**
 * Error handling policy when the underlying limiter throws.
 * - `'throw'`: Re-throw the error.
 * - `'allow'`: Silently allow the request.
 * - `'deny'`: Silently deny the request.
 */
export type FallbackPolicy = 'throw' | 'allow' | 'deny'
