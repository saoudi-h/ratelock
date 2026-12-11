/**
 * Validate fixed-window and individual-fixed-window limiter options.
 * @throws {RangeError} if `limit` or `windowMs` are not positive finite numbers.
 */
export function validateFixedWindowOptions(opts: { limit: number; windowMs: number }): void {
    if (!Number.isInteger(opts.limit) || opts.limit < 1) {
        throw new RangeError(`limit must be a positive integer, got ${opts.limit}`)
    }
    if (!Number.isFinite(opts.windowMs) || opts.windowMs < 1) {
        throw new RangeError(`windowMs must be a positive number, got ${opts.windowMs}`)
    }
}

/**
 * Validate sliding-window limiter options.
 * @throws {RangeError} if `limit` or `windowMs` are not positive finite numbers.
 */
export function validateSlidingWindowOptions(opts: { limit: number; windowMs: number }): void {
    validateFixedWindowOptions(opts)
}

/**
 * Validate token-bucket limiter options.
 * @throws {RangeError} if `capacity` or `refillRate` are not positive finite numbers.
 */
/**
 * Validate a per-check cost.
 * @throws {RangeError} if `cost` is not a positive integer.
 */
export function validateCost(cost: number): void {
    if (!Number.isInteger(cost) || cost < 1) {
        throw new RangeError(`cost must be a positive integer, got ${cost}`)
    }
}

/**
 * Normalize the optional parallel `costs` array of `checkBatch` into one
 * validated cost per identifier (all 1s when `costs` is omitted).
 * @throws {RangeError} if `costs` length differs from `ids` length or any
 *   cost is not a positive integer.
 */
export function resolveCosts(count: number, costs?: number[]): number[] {
    if (costs === undefined) return Array.from({ length: count }, () => 1)
    if (costs.length !== count) {
        throw new RangeError(`costs length (${costs.length}) must match ids length (${count})`)
    }
    for (const cost of costs) validateCost(cost)
    return costs
}

export function validateTokenBucketOptions(opts: { capacity: number; refillRate: number }): void {
    if (!Number.isInteger(opts.capacity) || opts.capacity < 1) {
        throw new RangeError(`capacity must be a positive integer, got ${opts.capacity}`)
    }
    if (!Number.isFinite(opts.refillRate) || opts.refillRate <= 0) {
        throw new RangeError(`refillRate must be a positive number, got ${opts.refillRate}`)
    }
}
