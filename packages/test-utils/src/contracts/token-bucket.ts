import type { Limiter, TokenBucketOptions, TokenBucketResult } from '@ratelock/core'
import { beforeEach, describe, expect, it } from 'vitest'

type TokenBucketFactory = (opts: TokenBucketOptions) => Promise<Limiter<TokenBucketResult>>

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function tokenBucketContract(createLimiter: TokenBucketFactory): void {
    describe('TokenBucket strategy', () => {
        let limiter: Limiter<TokenBucketResult>

        beforeEach(async () => {
            limiter = await createLimiter({ capacity: 5, refillRate: 10 })
        })

        it('allows requests within capacity', async () => {
            const r = await limiter.check('tb-user-1')
            expect(r.allowed).toBe(true)
            expect(r.tokens).toBeGreaterThanOrEqual(0)
        })

        it('blocks requests when tokens exhausted', async () => {
            // Slow refill on purpose: a fast refill could restore a token
            // between checks on slow environments and flip the denial.
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 1 })
            for (let i = 0; i < 5; i++) {
                const r = await steadyLimiter.check('tb-saturated')
                expect(r.allowed).toBe(true)
            }
            const r = await steadyLimiter.check('tb-saturated')
            expect(r.allowed).toBe(false)
            await steadyLimiter.destroy?.()
        })

        it('isolates different identifiers', async () => {
            const [a, b] = await Promise.all([limiter.check('tb-a'), limiter.check('tb-b')])
            expect(a.allowed).toBe(true)
            expect(b.allowed).toBe(true)
        })

        it('reports remaining and refillTime', async () => {
            const r = await limiter.check('tb-user-3')
            expect(typeof r.remaining).toBe('number')
            expect(typeof r.refillTime).toBe('number')
        })

        it('handles checkBatch', async () => {
            const results = await limiter.checkBatch(['tb-batch-1', 'tb-batch-2'])
            expect(results).toHaveLength(2)
            expect(results[0]!.allowed).toBe(true)
        })

        it('checkBatch drains the shared bucket across duplicate identifiers', async () => {
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 1 })
            const results = await steadyLimiter.checkBatch(['tb-dup', 'tb-dup'])
            expect(results).toHaveLength(2)
            expect(results.every(r => r.allowed)).toBe(true)
            // Second occurrence consumes from the bucket state left by the first.
            expect(results[1]!.tokens).toBeLessThan(results[0]!.tokens)
            await steadyLimiter.destroy?.()
        })

        it('does not refill twice after a denial', async () => {
            const steadyLimiter = await createLimiter({ capacity: 2, refillRate: 1 })
            expect((await steadyLimiter.check('tb-refill')).allowed).toBe(true)
            expect((await steadyLimiter.check('tb-refill')).allowed).toBe(true)
            await sleep(550)
            expect((await steadyLimiter.check('tb-refill')).allowed).toBe(false)
            // ~0.75s after the drain a double-counted refill would exceed 1 token.
            await sleep(200)
            expect((await steadyLimiter.check('tb-refill')).allowed).toBe(false)
            // ~1.2s after the drain the bucket holds a full token again.
            await sleep(450)
            expect((await steadyLimiter.check('tb-refill')).allowed).toBe(true)
            await steadyLimiter.destroy?.()
        })

        it('reports refillTime from the refilled token count after a denial', async () => {
            const steadyLimiter = await createLimiter({ capacity: 1, refillRate: 1 })
            expect((await steadyLimiter.check('tb-refill-time')).allowed).toBe(true)
            await sleep(500)
            const denied = await steadyLimiter.check('tb-refill-time')
            expect(denied.allowed).toBe(false)
            // Half a token refilled at 1 token/s: ~500ms left, not the full second.
            expect(denied.refillTime).toBeGreaterThan(0)
            expect(denied.refillTime).toBeLessThanOrEqual(600)
            await steadyLimiter.destroy?.()
        })

        it('peek reports a fresh identifier without consuming tokens', async () => {
            const steadyLimiter = await createLimiter({ capacity: 2, refillRate: 0.1 })
            const peek = steadyLimiter.peek!
            const fresh = await peek('tb-peek-fresh')
            expect(fresh.allowed).toBe(true)
            expect(fresh.tokens).toBe(2)
            expect(fresh.remaining).toBe(2)
            expect(fresh.refillTime).toBe(0)
            expect((await peek('tb-peek-fresh')).tokens).toBe(2)
            await steadyLimiter.check('tb-peek-fresh')
            const afterOne = await peek('tb-peek-fresh')
            expect(afterOne.allowed).toBe(true)
            expect(afterOne.tokens).toBe(1)
            await steadyLimiter.destroy?.()
        })

        it('peek reports an empty bucket without granting a token', async () => {
            const steadyLimiter = await createLimiter({ capacity: 2, refillRate: 0.1 })
            const peek = steadyLimiter.peek!
            await steadyLimiter.check('tb-peek-empty')
            await steadyLimiter.check('tb-peek-empty')
            const empty = await peek('tb-peek-empty')
            expect(empty.allowed).toBe(false)
            expect(empty.tokens).toBe(0)
            expect(empty.refillTime).toBeGreaterThan(0)
            expect((await steadyLimiter.check('tb-peek-empty')).allowed).toBe(false)
            await steadyLimiter.destroy?.()
        })

        it('delete refills the bucket and tolerates unknown identifiers', async () => {
            const steadyLimiter = await createLimiter({ capacity: 2, refillRate: 0.1 })
            await steadyLimiter.check('tb-delete-me')
            await steadyLimiter.check('tb-delete-me')
            expect((await steadyLimiter.check('tb-delete-me')).allowed).toBe(false)
            await steadyLimiter.delete!('tb-delete-me')
            const peeked = await steadyLimiter.peek!('tb-delete-me')
            expect(peeked.allowed).toBe(true)
            expect(peeked.tokens).toBe(2)
            await expect(steadyLimiter.delete!('tb-never-seen')).resolves.toBeUndefined()
            await steadyLimiter.destroy?.()
        })

        it('cost consumes multiple tokens at once', async () => {
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 0.1 })
            const r = await steadyLimiter.check('tb-cost', 3)
            expect(r.allowed).toBe(true)
            expect(r.tokens).toBe(2)
            expect(r.remaining).toBe(2)
            const r2 = await steadyLimiter.check('tb-cost', 2)
            expect(r2.allowed).toBe(true)
            expect(r2.tokens).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('a cost above the bucket is denied and consumes nothing', async () => {
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 0.1 })
            const oversized = await steadyLimiter.check('tb-cost-fit', 6)
            expect(oversized.allowed).toBe(false)
            expect(oversized.tokens).toBe(5)
            expect(oversized.refillTime).toBeGreaterThan(0)
            await steadyLimiter.check('tb-cost-fit', 4)
            const denied = await steadyLimiter.check('tb-cost-fit', 3)
            expect(denied.allowed).toBe(false)
            expect(denied.tokens).toBe(1)
            expect(denied.refillTime).toBeGreaterThan(0)
            // The denial consumed nothing: one token is still there to take.
            const peeked = await steadyLimiter.peek!('tb-cost-fit')
            expect(peeked.tokens).toBe(1)
            const fits = await steadyLimiter.check('tb-cost-fit', 1)
            // Refill at 0.1/s adds a fraction at most during this test, so
            // consuming the last whole token floors the result to 0.
            expect(fits.allowed).toBe(true)
            expect(fits.tokens).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('peek with a cost reports whether that cost would fit', async () => {
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 0.1 })
            const peek = steadyLimiter.peek!
            expect((await peek('tb-peek-cost', 5)).allowed).toBe(true)
            const tooBig = await peek('tb-peek-cost', 6)
            expect(tooBig.allowed).toBe(false)
            expect(tooBig.tokens).toBe(5)
            expect(tooBig.refillTime).toBeGreaterThan(0)
            await steadyLimiter.destroy?.()
        })

        it('checkBatch applies per-identifier costs', async () => {
            const steadyLimiter = await createLimiter({ capacity: 5, refillRate: 0.1 })
            const results = await steadyLimiter.checkBatch(['tb-batch-a', 'tb-batch-b'], [2, 4])
            expect(results[0]!.allowed).toBe(true)
            expect(results[0]!.tokens).toBe(3)
            expect(results[1]!.allowed).toBe(true)
            expect(results[1]!.tokens).toBe(1)
            const dup = await steadyLimiter.checkBatch(['tb-batch-dup', 'tb-batch-dup'], [2, 3])
            expect(dup[0]!.allowed).toBe(true)
            expect(dup[0]!.tokens).toBe(3)
            expect(dup[1]!.allowed).toBe(true)
            expect(dup[1]!.tokens).toBe(0)
            await steadyLimiter.destroy?.()
        })

        it('rejects invalid costs', async () => {
            for (const bad of [0, -1, 1.5, Number.NaN]) {
                await expect(limiter.check('tb-bad-cost', bad)).rejects.toThrow(RangeError)
            }
            await expect(limiter.peek!('tb-bad-cost', 0)).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a', 'b'], [1])).rejects.toThrow(RangeError)
            await expect(limiter.checkBatch(['a'], [0])).rejects.toThrow(RangeError)
        })
    })
}
