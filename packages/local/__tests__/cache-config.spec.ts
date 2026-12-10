import { describe, expect, it } from 'vitest'

import { fixedWindow } from '../src'

describe('@ratelock/local - cache policy config', () => {
    it('exposes invalidate() when cache is configured alongside other policies', async () => {
        const limiter = await fixedWindow({
            limit: 1,
            windowMs: 60_000,
            cache: { maxSize: 10, ttlMs: 60_000 },
            retry: { maxAttempts: 2, baseDelayMs: 1 },
            fallback: 'throw',
        })

        expect(limiter.invalidate).toBeTypeOf('function')
        expect((await limiter.check('cache-user')).allowed).toBe(true)
        expect((await limiter.check('cache-user')).allowed).toBe(false)
        expect(() => limiter.invalidate?.('cache-user')).not.toThrow()
        await limiter.destroy?.()
    })

    it('has no invalidate() without the cache policy', async () => {
        const limiter = await fixedWindow({ limit: 1, windowMs: 60_000 })
        expect(limiter.invalidate).toBeUndefined()
        await limiter.destroy?.()
    })
})
