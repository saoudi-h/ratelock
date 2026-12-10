import {
    fixedWindowContract,
    individualFixedWindowContract,
    slidingWindowContract,
    tokenBucketContract,
} from '@ratelock/test-utils'
import pg from 'pg'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { fixedWindow, individualFixedWindow, slidingWindow, tokenBucket } from '../src'

const POSTGRES_URL =
    process.env.POSTGRES_URL ?? 'postgres://postgres:testpassword@localhost:5434/ratelock_test'

describe('@ratelock/postgres - Integration', () => {
    describe('postgres.js driver', () => {
        let sql: ReturnType<typeof postgres>

        beforeAll(async () => {
            sql = postgres(POSTGRES_URL)
        })

        afterAll(async () => {
            await sql.end()
        })

        describe('FixedWindow', () => {
            fixedWindowContract(async opts => {
                const limiter = await fixedWindow({
                    ...opts,
                    sql,
                    prefix: 'pgjs',
                    skipMigrations: false,
                })
                return limiter
            })
        })

        describe('SlidingWindow', () => {
            slidingWindowContract(async opts => {
                const limiter = await slidingWindow({
                    ...opts,
                    sql,
                    prefix: 'pgjs',
                    skipMigrations: false,
                })
                return limiter
            })

            it('admits exactly `limit` of many concurrent checks on one key', async () => {
                const limiter = await slidingWindow({
                    limit: 10,
                    windowMs: 60_000,
                    sql,
                    prefix: 'pgjs-concurrency',
                    skipMigrations: false,
                })
                const results = await Promise.all(
                    Array.from({ length: 50 }, () => limiter.check('hot-key'))
                )
                expect(results.filter(r => r.allowed)).toHaveLength(10)
                await limiter.destroy?.()
            })

            it('admits exactly `limit` across concurrent batches on one key', async () => {
                const limiter = await slidingWindow({
                    limit: 10,
                    windowMs: 60_000,
                    sql,
                    prefix: 'pgjs-concurrency',
                    skipMigrations: false,
                })
                const batches = await Promise.all(
                    Array.from({ length: 10 }, () => limiter.checkBatch(['hot-batch-key']))
                )
                const allowed = batches.flat().filter(r => r.allowed)
                expect(allowed).toHaveLength(10)
                await limiter.destroy?.()
            })
        })

        describe('TokenBucket', () => {
            tokenBucketContract(async opts => {
                const limiter = await tokenBucket({
                    ...opts,
                    sql,
                    prefix: 'pgjs',
                    skipMigrations: false,
                })
                return limiter
            })
        })

        describe('IndividualFixedWindow', () => {
            individualFixedWindowContract(async opts => {
                const limiter = await individualFixedWindow({
                    ...opts,
                    sql,
                    prefix: 'pgjs',
                    skipMigrations: false,
                })
                return limiter
            })
        })
    })

    describe('pg driver (pool)', () => {
        let pool: pg.Pool

        beforeAll(async () => {
            pool = new pg.Pool({ connectionString: POSTGRES_URL })
        })

        afterAll(async () => {
            await pool.end()
        })

        describe('FixedWindow', () => {
            fixedWindowContract(async opts => {
                const limiter = await fixedWindow({
                    ...opts,
                    pool,
                    prefix: 'pgpool',
                    skipMigrations: true,
                })
                return limiter
            })
        })

        describe('SlidingWindow', () => {
            slidingWindowContract(async opts => {
                const limiter = await slidingWindow({
                    ...opts,
                    pool,
                    prefix: 'pgpool',
                    skipMigrations: true,
                })
                return limiter
            })

            it('admits exactly `limit` of many concurrent checks on one key', async () => {
                const limiter = await slidingWindow({
                    limit: 10,
                    windowMs: 60_000,
                    pool,
                    prefix: 'pgpool-concurrency',
                    skipMigrations: true,
                })
                const results = await Promise.all(
                    Array.from({ length: 50 }, () => limiter.check('hot-key'))
                )
                expect(results.filter(r => r.allowed)).toHaveLength(10)
                await limiter.destroy?.()
            })

            it('admits exactly `limit` across concurrent batches on one key', async () => {
                const limiter = await slidingWindow({
                    limit: 10,
                    windowMs: 60_000,
                    pool,
                    prefix: 'pgpool-concurrency',
                    skipMigrations: true,
                })
                const batches = await Promise.all(
                    Array.from({ length: 10 }, () => limiter.checkBatch(['hot-batch-key']))
                )
                const allowed = batches.flat().filter(r => r.allowed)
                expect(allowed).toHaveLength(10)
                await limiter.destroy?.()
            })
        })

        describe('TokenBucket', () => {
            tokenBucketContract(async opts => {
                const limiter = await tokenBucket({
                    ...opts,
                    pool,
                    prefix: 'pgpool',
                    skipMigrations: true,
                })
                return limiter
            })
        })

        describe('IndividualFixedWindow', () => {
            individualFixedWindowContract(async opts => {
                const limiter = await individualFixedWindow({
                    ...opts,
                    pool,
                    prefix: 'pgpool',
                    skipMigrations: true,
                })
                return limiter
            })
        })
    })
})
