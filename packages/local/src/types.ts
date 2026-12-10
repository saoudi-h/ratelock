import type { CacheConfig, CircuitBreakerConfig, FallbackPolicy, RetryConfig } from '@ratelock/core'

/** Base configuration options for all in-memory Local rate limiters. */
export type LocalLimiterBaseConfig = {
    /** Key prefix in the internal Map store to avoid conflicts (default: strategy-specific like `'fw'`). */
    prefix?: string
    /**
     * Maximum number of keys kept in the internal store. Inserting a new key
     * beyond this bound evicts the least-recently-used key, whose counter
     * restarts from zero on its next check.
     * @default 100000
     */
    maxSize?: number
    /** Built-in cache policy configuration for denied results. */
    cache?: CacheConfig
    /** Built-in retry policy configuration for transient errors. */
    retry?: RetryConfig
    /** Built-in circuit breaker configuration. */
    circuitBreaker?: CircuitBreakerConfig
    /** Built-in fallback policy behavior when the check fails. */
    fallback?: FallbackPolicy
}
export type { CacheConfig, CircuitBreakerConfig, FallbackPolicy, RetryConfig }
