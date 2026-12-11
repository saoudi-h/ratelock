import { RatelockError } from './errors'
import type { BaseResult, FallbackPolicy, Limiter } from './types'
import { resolveCosts, validateCost } from './validate'

/**
 * Decorates a rate limiter with a Fallback resilience policy.
 *
 * **Resilience Behavior:**
 * If the downstream rate limit check fails (due to database connection issues, timeouts, lock contention, etc.),
 * this decorator intercepts the exception and applies a predefined strategy:
 * - `'allow'`: Gracefully fails open by returning an allowed result (`allowed: true`) alongside optional customized default properties.
 * - `'deny'`: Fails closed by returning a blocked result (`allowed: false`).
 * - `'throw'`: Propagates a standard `RatelockError` to the caller.
 *
 * @param limiter The downstream RateLimiter engine to wrap.
 * @param policy The fallback strategy to apply ('allow' | 'deny' | 'throw').
 * @param defaults Optional default fields to merge into the fallback result (e.g., remaining, reset).
 * @returns A resilient RateLimiter engine with fallback behaviors.
 */
export function withFallback<T extends BaseResult>(
    limiter: Limiter<T>,
    policy: FallbackPolicy,
    defaults?: Partial<T>
): Limiter<T> {
    const handle = async (id: string, cost?: number): Promise<T> => {
        // Validate outside the try: an invalid cost is a caller bug and
        // must throw, not be converted into an allow/deny fallback result.
        if (cost !== undefined) validateCost(cost)
        try {
            return await limiter.check(id, cost)
        } catch (err) {
            switch (policy) {
                case 'allow':
                    return { allowed: true, ...defaults } as T
                case 'deny':
                    return { allowed: false, ...defaults } as T
                case 'throw':
                default:
                    throw new RatelockError(`Rate limit check failed for "${id}"`, {
                        cause: err,
                    })
            }
        }
    }

    const handleBatch = async (ids: string[], costs?: number[]): Promise<T[]> => {
        resolveCosts(ids.length, costs)
        try {
            return await limiter.checkBatch(ids, costs)
        } catch (err) {
            switch (policy) {
                case 'allow':
                    return ids.map(() => ({ allowed: true, ...defaults }) as T)
                case 'deny':
                    return ids.map(() => ({ allowed: false, ...defaults }) as T)
                case 'throw':
                default:
                    throw new RatelockError(
                        `Rate limit check failed for batch of "${ids.join(', ')}"`,
                        { cause: err }
                    )
            }
        }
    }

    const handlePeek = async (id: string, cost?: number): Promise<T> => {
        if (cost !== undefined) validateCost(cost)
        try {
            return await limiter.peek!(id, cost)
        } catch (err) {
            switch (policy) {
                case 'allow':
                    return { allowed: true, ...defaults } as T
                case 'deny':
                    return { allowed: false, ...defaults } as T
                case 'throw':
                default:
                    throw new RatelockError(`Rate limit peek failed for "${id}"`, {
                        cause: err,
                    })
            }
        }
    }

    const handleDelete = async (id: string): Promise<void> => {
        try {
            await limiter.delete!(id)
        } catch (err) {
            if (policy === 'throw') {
                throw new RatelockError(`Rate limit delete failed for "${id}"`, {
                    cause: err,
                })
            }
            // 'allow'/'deny': the fallback already decided the failure posture;
            // a failed delete resolves instead of throwing.
        }
    }

    return {
        check: handle,
        checkBatch: handleBatch,
        async destroy() {
            await limiter.destroy?.()
        },
        ...(limiter.peek ? { peek: handlePeek } : {}),
        ...(limiter.delete ? { delete: handleDelete } : {}),
        ...(limiter.invalidate ? { invalidate: (id: string) => limiter.invalidate!(id) } : {}),
    }
}
