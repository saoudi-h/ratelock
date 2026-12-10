import { CircuitBreakerOpenError } from './errors'
import type { CircuitBreakerConfig, Limiter } from './types'
import { resolveCosts, validateCost } from './validate'
type CircuitState = 'closed' | 'open' | 'half-open'

/**
 * Decorates a rate limiter with a Circuit Breaker resilience policy.
 *
 * **State Machine Behavior:**
 * - `closed`: Requests are forwarded directly. Consecutive downstream database/network failures increment a counter.
 * - `open`: Tripped when failure threshold is exceeded. Instantly rejects requests with a `CircuitBreakerOpenError` to avoid cascading failures.
 * - `half-open`: Automatically entered after a `recoveryTimeoutMs` cooldown. A single successful probe transitions state back to `closed`, while any failure trips it back to `open`.
 *
 * @param limiter The downstream RateLimiter engine to protect.
 * @param config Settings specifying the failure threshold and recovery timeout.
 * @returns A protected RateLimiter engine with Circuit Breaker policy.
 */
export function withCircuitBreaker<T>(
    limiter: Limiter<T>,
    config: CircuitBreakerConfig
): Limiter<T> {
    const recoveryTimeoutMs = config.recoveryTimeoutMs ?? 30_000
    let state: CircuitState = 'closed'
    let failureCount = 0
    let lastFailureTime = 0
    let lastError: unknown

    const tryTransition = (): void => {
        if (state === 'open') {
            if (Date.now() - lastFailureTime >= recoveryTimeoutMs) {
                state = 'half-open'
            } else {
                throw new CircuitBreakerOpenError({ cause: lastError })
            }
        } else if (state === 'half-open') {
            throw new CircuitBreakerOpenError({ cause: lastError })
        }
    }

    const onSuccess = (): void => {
        failureCount = 0
        lastError = undefined
        if (state === 'half-open') {
            state = 'closed'
        }
    }

    const onFailure = (err: unknown): void => {
        failureCount++
        lastFailureTime = Date.now()
        lastError = err
        if (failureCount >= config.failureThreshold) {
            state = 'open'
        }
    }

    const check = async (id: string, cost?: number): Promise<T> => {
        // Validate before the breaker bookkeeping: a bad cost is a caller
        // bug, not a downstream failure, and must not count toward opening.
        if (cost !== undefined) validateCost(cost)
        tryTransition()
        try {
            const result = await limiter.check(id, cost)
            onSuccess()
            return result
        } catch (err) {
            onFailure(err)
            throw err
        }
    }

    const checkBatch = async (ids: string[], costs?: number[]): Promise<T[]> => {
        resolveCosts(ids.length, costs)
        tryTransition()
        try {
            const result = await limiter.checkBatch(ids, costs)
            onSuccess()
            return result
        } catch (err) {
            onFailure(err)
            throw err
        }
    }

    return {
        check,
        checkBatch,
        async destroy() {
            await limiter.destroy?.()
        },
        // peek/delete bypass the breaker: they are operator reads/writes, not
        // request-path load, and must stay usable while the breaker is open.
        ...(limiter.peek
            ? {
                  peek: (id: string, cost?: number): Promise<T> => {
                      if (cost !== undefined) validateCost(cost)
                      return limiter.peek!(id, cost)
                  },
              }
            : {}),
        ...(limiter.delete ? { delete: (id: string) => limiter.delete!(id) } : {}),
        ...(limiter.invalidate ? { invalidate: (id: string) => limiter.invalidate!(id) } : {}),
    }
}
