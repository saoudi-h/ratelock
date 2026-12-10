import type { PgDriver } from './drivers/types'

/**
 * Two classes of cleanup targets:
 *
 * - COUNTER-style tables (fixed_window, token_bucket, individual_fixed_window):
 *   prune when `expires_at` is more than 1 hour past. Plenty of headroom.
 *
 * - LOG-style table (sliding_window): one row per request. Rows are inserted
 *   with `expires_at = ts + 2 * windowMs` of the writing limiter, so a row
 *   with `expires_at` in the past is dead for every limiter regardless of
 *   its window — deleting by `expires_at` is the only criterion that is
 *   safe when several limiters with different windows share one table.
 */
const COUNTER_TABLES = [
    { table: 'ratelock.fixed_window', column: 'expires_at' },
    { table: 'ratelock.token_bucket', column: 'expires_at' },
    { table: 'ratelock.individual_fixed_window', column: 'expires_at' },
] as const

const LOG_TABLE = 'ratelock.sliding_window'

const COUNTER_CLEANUP_INTERVAL_MS = 300_000
const LOG_CLEANUP_INTERVAL_MS = 30_000
const BATCH_SIZE = 1000
const MAX_BATCHES_PER_TICK = 100

type CleanupHandle = { stop: () => void }

type RegistryEntry = {
    windows: Map<number, number>
    handles: number
    counterTimer: ReturnType<typeof setTimeout> | null
    logTimer: ReturnType<typeof setTimeout> | null
}

const registries = new WeakMap<PgDriver, RegistryEntry>()

/**
 * Delete expired rows in bounded batches so one tick never takes a long
 * lock on a hot table. `cutoff` is a SQL fragment built by this module.
 */
async function deleteInBatches(
    driver: PgDriver,
    table: string,
    column: string,
    cutoff: string
): Promise<number> {
    let total = 0
    for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
        const rows = await driver.query(
            `DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE ${column} < ${cutoff} LIMIT ${BATCH_SIZE}) RETURNING 1`
        )
        total += rows.length
        if (rows.length < BATCH_SIZE) break
    }
    return total
}

async function cleanupCounterTables(driver: PgDriver): Promise<number> {
    let total = 0
    for (const { table, column } of COUNTER_TABLES) {
        try {
            total += await deleteInBatches(driver, table, column, `NOW() - INTERVAL '1 hour'`)
        } catch {
            // cleanup is best-effort
        }
    }
    return total
}

async function cleanupLogTable(driver: PgDriver): Promise<number> {
    try {
        return await deleteInBatches(driver, LOG_TABLE, 'expires_at', 'NOW()')
    } catch {
        // cleanup is best-effort
        return 0
    }
}

/**
 * Delete expired rows from all rate-limit tables. Returns the total number
 * of rows removed. The `windowMs` parameter is kept for compatibility; the
 * log prune no longer needs it because `expires_at` bounds retention for
 * every window at once.
 */
export async function cleanupExpired(driver: PgDriver, _windowMs?: number): Promise<number> {
    const c = await cleanupCounterTables(driver)
    const l = await cleanupLogTable(driver)
    return c + l
}

/** Start a periodic cleanup timer. Uses `unref()` so it won't keep the process alive. */
export function startAutoCleanup(driver: PgDriver, windowMs?: number): CleanupHandle {
    let entry = registries.get(driver)
    if (!entry) {
        entry = { windows: new Map(), handles: 0, counterTimer: null, logTimer: null }
        registries.set(driver, entry)
    }
    entry.handles++
    if (windowMs && windowMs > 0) {
        entry.windows.set(windowMs, (entry.windows.get(windowMs) ?? 0) + 1)
    }

    if (!entry.counterTimer) {
        const counterTick = () => {
            cleanupCounterTables(driver).catch(() => {})
            entry.counterTimer = setTimeout(counterTick, COUNTER_CLEANUP_INTERVAL_MS)
            entry.counterTimer.unref()
        }
        entry.counterTimer = setTimeout(counterTick, COUNTER_CLEANUP_INTERVAL_MS)
        entry.counterTimer.unref()
    }

    if (windowMs && windowMs > 0 && !entry.logTimer) {
        const logTick = () => {
            cleanupLogTable(driver).catch(() => {})
            entry.logTimer = setTimeout(logTick, LOG_CLEANUP_INTERVAL_MS)
            entry.logTimer.unref()
        }
        entry.logTimer = setTimeout(logTick, LOG_CLEANUP_INTERVAL_MS)
        entry.logTimer.unref()
    }

    let stopped = false
    return {
        stop: () => {
            if (stopped) return
            stopped = true
            entry.handles--
            if (windowMs && entry.windows.has(windowMs)) {
                const count = entry.windows.get(windowMs)! - 1
                if (count <= 0) entry.windows.delete(windowMs)
                else entry.windows.set(windowMs, count)
            }
            if (entry.windows.size === 0 && entry.logTimer) {
                clearTimeout(entry.logTimer)
                entry.logTimer = null
            }
            if (entry.handles <= 0) {
                if (entry.counterTimer) clearTimeout(entry.counterTimer)
                if (entry.logTimer) clearTimeout(entry.logTimer)
                registries.delete(driver)
            }
        },
    }
}
