import { describe, expect, it } from 'vitest'

import { cleanupExpired, startAutoCleanup } from '../src/cleanup'
import { slidingWindow } from '../src/sliding-window'
import { MockPgDriver } from './driver.mock'

describe('@ratelock/postgres - cleanup', () => {
    it('log prune only removes rows past their expires_at', async () => {
        const driver = new MockPgDriver()
        const limiter = await slidingWindow({
            limit: 10,
            windowMs: 60_000,
            sql: driver,
            skipMigrations: true,
        })
        await limiter.check('cleanup-user')
        await limiter.check('cleanup-user')

        const table = driver.getTable('sliding_window_log')
        expect(table.size).toBe(2)

        await cleanupExpired(driver)
        expect(table.size).toBe(2)

        const past = Date.now() - 1
        for (const row of table.values()) row.expires_at = past

        await cleanupExpired(driver)
        expect(table.size).toBe(0)

        await limiter.destroy?.()
    })

    it('cleanupExpired without windowMs still prunes the log table', async () => {
        const driver = new MockPgDriver()
        const removed = await cleanupExpired(driver)
        expect(removed).toBe(0)
    })

    it('auto-cleanup handles are reference-counted per driver', () => {
        const driver = new MockPgDriver()
        const first = startAutoCleanup(driver, 1000)
        const second = startAutoCleanup(driver, 1000)
        first.stop()
        second.stop()
        second.stop()
        const third = startAutoCleanup(driver, 1000)
        third.stop()
    })
})
