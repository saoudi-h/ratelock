import { describe, expect, it } from 'vitest'

import { withRetry } from '../src/retry'
import type { Limiter } from '../src/types'

describe('withRetry', () => {
    it('retries on failure and eventually succeeds', async () => {
        let attempts = 0
        const mockLimiter: Limiter<any> = {
            check: async () => {
                attempts++
                if (attempts < 3) throw new Error('fail')
                return { allowed: true }
            },
            checkBatch: async () => [],
        }

        const retryLimiter = withRetry(mockLimiter, { maxAttempts: 4, baseDelayMs: 10 })
        const res = await retryLimiter.check('1')

        expect(res).toEqual({ allowed: true })
        expect(attempts).toBe(3)
    })

    it('throws if max attempts reached', async () => {
        const mockLimiter: Limiter<any> = {
            check: async () => {
                throw new Error('persistent fail')
            },
            checkBatch: async () => [],
        }

        const retryLimiter = withRetry(mockLimiter, { maxAttempts: 2, baseDelayMs: 10 })
        await expect(retryLimiter.check('1')).rejects.toThrow('persistent fail')
    })

    it('does not retry errors rejected by shouldRetry', async () => {
        let attempts = 0
        const mockLimiter: Limiter<any> = {
            check: async () => {
                attempts++
                throw new Error('fatal')
            },
            checkBatch: async () => [],
        }

        const retryLimiter = withRetry(mockLimiter, {
            maxAttempts: 4,
            baseDelayMs: 10,
            shouldRetry: () => false,
        })
        await expect(retryLimiter.check('1')).rejects.toThrow('fatal')
        expect(attempts).toBe(1)
    })

    it('retries only errors accepted by shouldRetry', async () => {
        let attempts = 0
        const mockLimiter: Limiter<any> = {
            check: async () => {
                attempts++
                if (attempts === 1) {
                    throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
                }
                throw new TypeError('bug in limiter')
            },
            checkBatch: async () => [],
        }

        const retryLimiter = withRetry(mockLimiter, {
            maxAttempts: 4,
            baseDelayMs: 10,
            shouldRetry: err =>
                typeof err === 'object' &&
                err !== null &&
                (err as { code?: unknown }).code === 'ECONNRESET',
        })
        await expect(retryLimiter.check('1')).rejects.toThrow('bug in limiter')
        expect(attempts).toBe(2)
    })

    it('applies shouldRetry to checkBatch', async () => {
        let attempts = 0
        const mockLimiter: Limiter<any> = {
            check: async () => ({ allowed: true }),
            checkBatch: async () => {
                attempts++
                throw new Error('fatal batch')
            },
        }

        const retryLimiter = withRetry(mockLimiter, {
            maxAttempts: 3,
            baseDelayMs: 10,
            shouldRetry: () => false,
        })
        await expect(retryLimiter.checkBatch(['1'])).rejects.toThrow('fatal batch')
        expect(attempts).toBe(1)
    })
})
