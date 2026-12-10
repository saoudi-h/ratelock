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
    })
}
