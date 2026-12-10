import { tokenBucketContract } from '@ratelock/test-utils'
import { describe, expect, it } from 'vitest'

import type { PgDriver } from '../src/drivers/types'
import { tokenBucket } from '../src/token-bucket'
import { MockPgDriver } from './driver.mock'

/** Simulates a lost insert race: the first token-bucket query returns no rows. */
class LosingRaceDriver implements PgDriver {
    private lost = false

    constructor(private readonly inner: MockPgDriver) {}

    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
        if (!this.lost && sql.includes('token_bucket')) {
            this.lost = true
            return [] as T[]
        }
        return this.inner.query<T>(sql, params)
    }

    async end(): Promise<void> {
        await this.inner.end()
    }
}

describe('@ratelock/postgres - TokenBucket', () => {
    tokenBucketContract(async opts => {
        const driver = new MockPgDriver()
        const limiter = await tokenBucket({
            ...opts,
            sql: driver,
            skipMigrations: true,
        })
        return limiter
    })
})

describe('@ratelock/postgres - TokenBucket lost insert race', () => {
    it('check retries when the insert race returns no row', async () => {
        const limiter = await tokenBucket({
            capacity: 5,
            refillRate: 10,
            sql: new LosingRaceDriver(new MockPgDriver()),
            skipMigrations: true,
        })
        const result = await limiter.check('race-user')
        expect(result.allowed).toBe(true)
        expect(result.tokens).toBe(4)
        await limiter.destroy?.()
    })

    it('checkBatch falls back for keys missing from the batch result', async () => {
        const limiter = await tokenBucket({
            capacity: 5,
            refillRate: 10,
            sql: new LosingRaceDriver(new MockPgDriver()),
            skipMigrations: true,
        })
        const results = await limiter.checkBatch(['race-a', 'race-b'])
        expect(results).toHaveLength(2)
        expect(results.every(r => r.allowed)).toBe(true)
        await limiter.destroy?.()
    })
})
