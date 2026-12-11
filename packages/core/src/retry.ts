import type { Limiter, RetryConfig } from './types'
import { resolveCosts, validateCost } from './validate'

/**
 * Decorates a rate limiter with a Retry resilience policy.
 *
 * **Resilience Behavior:**
 * Intercepts query exceptions (like transient network failures, connection pool saturation, or locking conflicts)
 * and automatically retries the check using **Exponential Backoff** with **Randomized Jitter** to prevent thundering herd problems.
 *
 * @param limiter The downstream RateLimiter engine to retry.
 * @param config Retry configurations including maximum attempts, base delay, and maximum delay bounds.
 * @returns A self-healing RateLimiter engine with auto-retry logic.
 */
export function withRetry<T>(limiter: Limiter<T>, config: RetryConfig): Limiter<T> {
    const baseDelayMs = config.baseDelayMs ?? 100
    const maxDelayMs = config.maxDelayMs ?? 2000

    const retry = async (id: string, cost?: number): Promise<T> => {
        // Invalid costs fail fast: retrying a programming error is pointless.
        if (cost !== undefined) validateCost(cost)
        let lastError: unknown
        for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
            try {
                return await limiter.check(id, cost)
            } catch (err) {
                lastError = err
                if (config.shouldRetry && !config.shouldRetry(err)) throw err
                if (attempt === config.maxAttempts - 1) break
                const exp = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs)
                const delay = Math.random() * exp
                await new Promise(r => setTimeout(r, delay))
            }
        }
        throw lastError
    }

    const retryBatch = async (ids: string[], costs?: number[]): Promise<T[]> => {
        resolveCosts(ids.length, costs)
        let lastError: unknown
        for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
            try {
                return await limiter.checkBatch(ids, costs)
            } catch (err) {
                lastError = err
                if (config.shouldRetry && !config.shouldRetry(err)) throw err
                if (attempt === config.maxAttempts - 1) break
                const exp = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs)
                const delay = Math.random() * exp
                await new Promise(r => setTimeout(r, delay))
            }
        }
        throw lastError
    }

    // peek/delete are idempotent, so the same retry policy applies safely.
    const retryPeek = async (id: string, cost?: number): Promise<T> => {
        if (cost !== undefined) validateCost(cost)
        let lastError: unknown
        for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
            try {
                return await limiter.peek!(id, cost)
            } catch (err) {
                lastError = err
                if (config.shouldRetry && !config.shouldRetry(err)) throw err
                if (attempt === config.maxAttempts - 1) break
                const exp = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs)
                const delay = Math.random() * exp
                await new Promise(r => setTimeout(r, delay))
            }
        }
        throw lastError
    }

    const retryDelete = async (id: string): Promise<void> => {
        let lastError: unknown
        for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
            try {
                return await limiter.delete!(id)
            } catch (err) {
                lastError = err
                if (config.shouldRetry && !config.shouldRetry(err)) throw err
                if (attempt === config.maxAttempts - 1) break
                const exp = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs)
                const delay = Math.random() * exp
                await new Promise(r => setTimeout(r, delay))
            }
        }
        throw lastError
    }

    return {
        check: retry,
        checkBatch: retryBatch,
        async destroy() {
            await limiter.destroy?.()
        },
        ...(limiter.peek ? { peek: retryPeek } : {}),
        ...(limiter.delete ? { delete: retryDelete } : {}),
        ...(limiter.invalidate ? { invalidate: (id: string) => limiter.invalidate!(id) } : {}),
    }
}
