import type { Limiter, SlidingWindowOptions, SlidingWindowResult } from '@ratelock/core'
import { beforeEach, describe, expect, it } from 'vitest'

type SlidingWindowFactory = (opts: SlidingWindowOptions) => Promise<Limiter<SlidingWindowResult>>

export function slidingWindowContract(createLimiter: SlidingWindowFactory): void {
    describe('SlidingWindow strategy', () => {
        let limiter: Limiter<SlidingWindowResult>

        beforeEach(async () => {
            limiter = await createLimiter({ limit: 5, windowMs: 500 })
        })

        it('allows requests within the limit', async () => {
            const r = await limiter.check('sl-user-1')
            expect(r.allowed).toBe(true)
            expect(r.remaining).toBeGreaterThanOrEqual(0)
        })

        it('blocks requests exceeding the limit', async () => {
            // Long window on purpose: entries from the first checks must not
            // expire while the test is still issuing requests.
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            for (let i = 0; i < 5; i++) {
                const r = await steadyLimiter.check('sw-saturated')
                expect(r.allowed).toBe(true)
            }
            const r = await steadyLimiter.check('sw-saturated')
            expect(r.allowed).toBe(false)
            expect(r.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('provides windowStart and windowEnd', async () => {
            const before = Date.now()
            const r = await limiter.check('sl-user-3')
            expect(r.windowStart).toBeGreaterThan(0)
            expect(r.windowEnd).toBeGreaterThan(r.windowStart)
            // windowEnd is exactly one window after the oldest entry, and
            // reset is that same moment (when the oldest entry expires).
            expect(r.windowEnd - r.windowStart).toBe(500)
            expect(r.reset).toBe(r.windowEnd)
            // First check on a fresh key: the oldest entry is this check.
            expect(r.windowStart).toBeGreaterThanOrEqual(before)
            expect(r.windowStart).toBeLessThanOrEqual(Date.now())
        })

        it('windowStart stays at the oldest entry across later checks', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const first = await steadyLimiter.check('sw-oldest')
            await new Promise(resolve => setTimeout(resolve, 250))
            const second = await steadyLimiter.check('sw-oldest')
            expect(second.windowStart).toBe(first.windowStart)
            expect(second.windowEnd - second.windowStart).toBe(60_000)
            expect(second.reset).toBe(second.windowEnd)
            await steadyLimiter.destroy?.()
        })

        it('isolates different identifiers', async () => {
            const [a, b] = await Promise.all([limiter.check('sl-a'), limiter.check('sl-b')])
            expect(a.allowed).toBe(true)
            expect(b.allowed).toBe(true)
        })

        it('handles checkBatch', async () => {
            const results = await limiter.checkBatch(['sl-batch-1', 'sl-batch-2'])
            expect(results).toHaveLength(2)
            expect(results[0]!.allowed).toBe(true)
        })

        it('checkBatch accumulates duplicate identifiers into the shared window', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const results = await steadyLimiter.checkBatch(['sw-dup', 'sw-dup'])
            expect(results).toHaveLength(2)
            expect(results.every(r => r.allowed)).toBe(true)
            // Second occurrence must see the entry added by the first.
            expect(results[0]!.remaining - results[1]!.remaining).toBe(1)
            await steadyLimiter.destroy?.()
        })

        it('peek reports a fresh identifier without consuming quota', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            const now = Date.now()
            const fresh = await peek('sw-peek-fresh')
            expect(fresh.allowed).toBe(true)
            expect(fresh.remaining).toBe(5)
            expect(fresh.windowEnd - fresh.windowStart).toBe(60_000)
            expect(fresh.reset).toBe(fresh.windowEnd)
            expect(fresh.windowStart).toBeLessThanOrEqual(now)
            expect(fresh.windowStart).toBeGreaterThan(now - 61_000)
            // Peeking again changes nothing.
            expect((await peek('sw-peek-fresh')).remaining).toBe(5)
            await steadyLimiter.check('sw-peek-fresh')
            const afterOne = await peek('sw-peek-fresh')
            expect(afterOne.allowed).toBe(true)
            expect(afterOne.remaining).toBe(4)
            expect(afterOne.windowStart).toBeGreaterThan(now - 5000)
            await steadyLimiter.destroy?.()
        })

        it('peek reports exhaustion without freeing quota', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            for (let i = 0; i < 5; i++) {
                await steadyLimiter.check('sw-peek-full')
            }
            const full = await peek('sw-peek-full')
            expect(full.allowed).toBe(false)
            expect(full.remaining).toBe(0)
            expect((await steadyLimiter.check('sw-peek-full')).allowed).toBe(false)
            await steadyLimiter.destroy?.()
        })

        it('delete resets quota and tolerates unknown identifiers', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            for (let i = 0; i < 5; i++) {
                await steadyLimiter.check('sw-delete-me')
            }
            expect((await steadyLimiter.check('sw-delete-me')).allowed).toBe(false)
            await steadyLimiter.delete!('sw-delete-me')
            const peeked = await steadyLimiter.peek!('sw-delete-me')
            expect(peeked.allowed).toBe(true)
            expect(peeked.remaining).toBe(5)
            const after = await steadyLimiter.check('sw-delete-me')
            expect(after.allowed).toBe(true)
            expect(after.remaining).toBe(4)
            await expect(steadyLimiter.delete!('sw-never-seen')).resolves.toBeUndefined()
            await steadyLimiter.destroy?.()
        })

        it('cost consumes multiple quota units at once', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const r = await steadyLimiter.check('sw-cost', 3)
            expect(r.allowed).toBe(true)
            expect(r.remaining).toBe(2)
            const r2 = await steadyLimiter.check('sw-cost', 2)
            expect(r2.allowed).toBe(true)
            expect(r2.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('a cost that does not fit is denied and consumes nothing', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const oversized = await steadyLimiter.check('sw-cost-fit', 6)
            expect(oversized.allowed).toBe(false)
            expect(oversized.remaining).toBe(5)
            await steadyLimiter.check('sw-cost-fit', 3)
            const denied = await steadyLimiter.check('sw-cost-fit', 3)
            expect(denied.allowed).toBe(false)
            expect(denied.remaining).toBe(2)
            // The denial consumed nothing: the quota is still there to take.
            const peeked = await steadyLimiter.peek!('sw-cost-fit')
            expect(peeked.remaining).toBe(2)
            const fits = await steadyLimiter.check('sw-cost-fit', 2)
            expect(fits.allowed).toBe(true)
            expect(fits.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('peek with a cost reports whether that cost would fit', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            expect((await peek('sw-peek-cost', 5)).allowed).toBe(true)
            expect((await peek('sw-peek-cost', 6)).allowed).toBe(false)
            expect((await peek('sw-peek-cost', 6)).remaining).toBe(5)
            await steadyLimiter.destroy?.()
        })

        it('checkBatch applies per-identifier costs', async () => {
            const steadyLimiter = await createLimiter({ limit: 5, windowMs: 60_000 })
            const results = await steadyLimiter.checkBatch(['sw-batch-a', 'sw-batch-b'], [2, 4])
            expect(results[0]!.allowed).toBe(true)
            expect(results[0]!.remaining).toBe(3)
            expect(results[1]!.allowed).toBe(true)
            expect(results[1]!.remaining).toBe(1)
            const dup = await steadyLimiter.checkBatch(['sw-batch-dup', 'sw-batch-dup'], [2, 3])
            expect(dup[0]!.allowed).toBe(true)
            expect(dup[0]!.remaining).toBe(3)
            expect(dup[1]!.allowed).toBe(true)
            expect(dup[1]!.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('rejects invalid costs', async () => {
            for (const bad of [0, -1, 1.5, Number.NaN]) {
                await expect(limiter.check('sw-bad-cost', bad)).rejects.toThrow(RangeError)
            }
            await expect(limiter.peek!('sw-bad-cost', 0)).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a', 'b'], [1])).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a'], [0])).rejects.toThrow(RangeError)
        })
    })
}
