import { describe, expect, it } from 'vitest'

import { fixedWindow, slidingWindow } from '../src'

describe('@ratelock/local - maxSize bound', () => {
    it('enforces the bound on insert and evicts the least-recently-used key', async () => {
        const limiter = await fixedWindow({ limit: 2, windowMs: 60_000, maxSize: 3 })

        // Fill the store: order a, b, c.
        expect((await limiter.check('a')).remaining).toBe(1)
        await limiter.check('b')
        await limiter.check('c')

        // Touch a twice: recency order becomes b, c, a.
        expect((await limiter.check('a')).remaining).toBe(0)
        expect((await limiter.check('a')).allowed).toBe(false)

        // Inserting d must evict b (least recently used), not a.
        await limiter.check('d')

        // b starts fresh, proving eviction; a is still saturated.
        expect((await limiter.check('b')).remaining).toBe(1)
        expect((await limiter.check('a')).allowed).toBe(false)

        await limiter.destroy?.()
    })

    it('bounds the sliding window store on insert without waiting for a sweep', async () => {
        const limiter = await slidingWindow({ limit: 1, windowMs: 60_000, maxSize: 2 })

        expect((await limiter.check('a')).allowed).toBe(true)
        expect((await limiter.check('b')).allowed).toBe(true)
        // Exceeds maxSize: a is evicted immediately, no sweep needed.
        expect((await limiter.check('c')).allowed).toBe(true)
        // a starts over with a fresh quota.
        expect((await limiter.check('a')).allowed).toBe(true)
        // c is still tracked and saturated.
        expect((await limiter.check('c')).allowed).toBe(false)

        await limiter.destroy?.()
    })
})
