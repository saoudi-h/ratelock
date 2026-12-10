import type { FixedWindowResult, IndividualFixedWindowOptions, Limiter } from '@ratelock/core'
import { beforeEach, describe, expect, it } from 'vitest'

type IndividualFixedWindowFactory = (
    opts: IndividualFixedWindowOptions
) => Promise<Limiter<FixedWindowResult>>

export function individualFixedWindowContract(createLimiter: IndividualFixedWindowFactory): void {
    describe('IndividualFixedWindow strategy', () => {
        let limiter: Limiter<FixedWindowResult>

        beforeEach(async () => {
            limiter = await createLimiter({ limit: 3, windowMs: 500 })
        })

        it('allows requests within the limit', async () => {
            const r = await limiter.check('ifw-user-1')
            expect(r.allowed).toBe(true)
        })

        it('blocks requests exceeding the limit', async () => {
            // Long window on purpose: a short window could roll over mid-test
            // (slow/cold drivers), legitimately resetting the counter and
            // flipping the denial assertion.
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            for (let i = 0; i < 3; i++) {
                await steadyLimiter.check('ifw-saturated')
            }
            const r = await steadyLimiter.check('ifw-saturated')
            expect(r.allowed).toBe(false)
            await steadyLimiter.destroy?.()
        })

        it('isolates different identifiers', async () => {
            for (let i = 0; i < 3; i++) {
                await limiter.check('ifw-a')
            }
            const a = await limiter.check('ifw-a')
            const b = await limiter.check('ifw-b')
            expect(a.allowed).toBe(false)
            expect(b.allowed).toBe(true)
        })

        it('returns reset as epoch timestamp in ms', async () => {
            const r = await limiter.check('ifw-user-3')
            expect(r.reset).toBeGreaterThan(Date.now() - 1000)
        })

        it('handles checkBatch', async () => {
            const results = await limiter.checkBatch(['ifw-batch-1', 'ifw-batch-2'])
            expect(results).toHaveLength(2)
            expect(results[0]!.allowed).toBe(true)
        })

        it('checkBatch shares state across duplicate identifiers', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const results = await steadyLimiter.checkBatch(['ifw-dup', 'ifw-other', 'ifw-dup'])
            expect(results).toHaveLength(3)
            // limit 3: two occurrences of the same id must both be admitted.
            expect(results.every(r => r.allowed)).toBe(true)
            await steadyLimiter.destroy?.()
        })

        it('checkBatch denies positions whose identifier is already exhausted', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            for (let i = 0; i < 3; i++) {
                await steadyLimiter.check('ifw-exhausted')
            }
            const results = await steadyLimiter.checkBatch(['ifw-exhausted', 'ifw-batch-fresh'])
            expect(results[0]!.allowed).toBe(false)
            expect(results[1]!.allowed).toBe(true)
            await steadyLimiter.destroy?.()
        })

        it('peek reports a fresh identifier without consuming quota', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            const now = Date.now()
            const fresh = await peek('ifw-peek-fresh')
            expect(fresh.allowed).toBe(true)
            expect(fresh.remaining).toBe(3)
            expect(fresh.reset).toBeGreaterThan(now)
            expect(fresh.reset).toBeLessThanOrEqual(now + 61_000)
            expect((await peek('ifw-peek-fresh')).remaining).toBe(3)
            const first = await steadyLimiter.check('ifw-peek-fresh')
            const afterOne = await peek('ifw-peek-fresh')
            expect(afterOne.allowed).toBe(true)
            expect(afterOne.remaining).toBe(2)
            expect(afterOne.reset).toBe(first.reset)
            await steadyLimiter.destroy?.()
        })

        it('peek reports exhaustion without freeing quota', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            for (let i = 0; i < 3; i++) {
                await steadyLimiter.check('ifw-peek-full')
            }
            const full = await peek('ifw-peek-full')
            expect(full.allowed).toBe(false)
            expect(full.remaining).toBe(0)
            expect((await steadyLimiter.check('ifw-peek-full')).allowed).toBe(false)
            await steadyLimiter.destroy?.()
        })

        it('delete resets quota and tolerates unknown identifiers', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            for (let i = 0; i < 3; i++) {
                await steadyLimiter.check('ifw-delete-me')
            }
            expect((await steadyLimiter.check('ifw-delete-me')).allowed).toBe(false)
            await steadyLimiter.delete!('ifw-delete-me')
            const peeked = await steadyLimiter.peek!('ifw-delete-me')
            expect(peeked.allowed).toBe(true)
            expect(peeked.remaining).toBe(3)
            const after = await steadyLimiter.check('ifw-delete-me')
            expect(after.allowed).toBe(true)
            expect(after.remaining).toBe(2)
            await expect(steadyLimiter.delete!('ifw-never-seen')).resolves.toBeUndefined()
            await steadyLimiter.destroy?.()
        })

        it('cost consumes multiple quota units at once', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const r = await steadyLimiter.check('ifw-cost', 2)
            expect(r.allowed).toBe(true)
            expect(r.remaining).toBe(1)
            const r2 = await steadyLimiter.check('ifw-cost', 1)
            expect(r2.allowed).toBe(true)
            expect(r2.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('a cost that does not fit is denied and consumes nothing', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const oversized = await steadyLimiter.check('ifw-cost-fit', 4)
            expect(oversized.allowed).toBe(false)
            expect(oversized.remaining).toBe(3)
            await steadyLimiter.check('ifw-cost-fit', 2)
            const denied = await steadyLimiter.check('ifw-cost-fit', 2)
            expect(denied.allowed).toBe(false)
            expect(denied.remaining).toBe(1)
            // The denial consumed nothing and did not anchor a new window.
            const fits = await steadyLimiter.check('ifw-cost-fit', 1)
            expect(fits.allowed).toBe(true)
            expect(fits.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('peek with a cost reports whether that cost would fit', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const peek = steadyLimiter.peek!
            expect((await peek('ifw-peek-cost', 3)).allowed).toBe(true)
            expect((await peek('ifw-peek-cost', 4)).allowed).toBe(false)
            expect((await peek('ifw-peek-cost', 4)).remaining).toBe(3)
            await steadyLimiter.destroy?.()
        })

        it('checkBatch applies per-identifier costs', async () => {
            const steadyLimiter = await createLimiter({ limit: 3, windowMs: 60_000 })
            const results = await steadyLimiter.checkBatch(['ifw-batch-a', 'ifw-batch-b'], [1, 3])
            expect(results[0]!.allowed).toBe(true)
            expect(results[0]!.remaining).toBe(2)
            expect(results[1]!.allowed).toBe(true)
            expect(results[1]!.remaining).toBe(0)
            const dup = await steadyLimiter.checkBatch(['ifw-batch-dup', 'ifw-batch-dup'], [1, 2])
            expect(dup[0]!.allowed).toBe(true)
            expect(dup[0]!.remaining).toBe(2)
            expect(dup[1]!.allowed).toBe(true)
            expect(dup[1]!.remaining).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('rejects invalid costs', async () => {
            for (const bad of [0, -1, 1.5, Number.NaN]) {
                await expect(limiter.check('ifw-bad-cost', bad)).rejects.toThrow(RangeError)
            }
            await expect(limiter.peek!('ifw-bad-cost', 0)).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a', 'b'], [1])).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a'], [0])).rejects.toThrow(RangeError)
        })
    })
}
