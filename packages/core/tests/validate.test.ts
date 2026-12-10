import { describe, expect, it } from 'vitest'

import { validateFixedWindowOptions, validateTokenBucketOptions } from '../src/validate'

describe('validateFixedWindowOptions', () => {
    it('accepts positive integer limits', () => {
        expect(() => validateFixedWindowOptions({ limit: 1, windowMs: 1000 })).not.toThrow()
        expect(() => validateFixedWindowOptions({ limit: 100, windowMs: 60_000 })).not.toThrow()
    })

    it('rejects fractional limits', () => {
        expect(() => validateFixedWindowOptions({ limit: 1.5, windowMs: 1000 })).toThrow(RangeError)
        expect(() => validateFixedWindowOptions({ limit: 0.5, windowMs: 1000 })).toThrow(RangeError)
    })

    it('rejects limits below 1 and non-finite values', () => {
        expect(() => validateFixedWindowOptions({ limit: 0, windowMs: 1000 })).toThrow(RangeError)
        expect(() =>
            validateFixedWindowOptions({ limit: Number.POSITIVE_INFINITY, windowMs: 1000 })
        ).toThrow(RangeError)
    })

    it('accepts fractional windowMs', () => {
        expect(() => validateFixedWindowOptions({ limit: 10, windowMs: 1500.5 })).not.toThrow()
    })
})

describe('validateTokenBucketOptions', () => {
    it('accepts positive integer capacities', () => {
        expect(() => validateTokenBucketOptions({ capacity: 1, refillRate: 1 })).not.toThrow()
        expect(() => validateTokenBucketOptions({ capacity: 100, refillRate: 0.5 })).not.toThrow()
    })

    it('rejects fractional capacities', () => {
        expect(() => validateTokenBucketOptions({ capacity: 2.5, refillRate: 1 })).toThrow(
            RangeError
        )
        expect(() => validateTokenBucketOptions({ capacity: 0.5, refillRate: 1 })).toThrow(
            RangeError
        )
    })

    it('rejects non-positive refill rates', () => {
        expect(() => validateTokenBucketOptions({ capacity: 10, refillRate: 0 })).toThrow(
            RangeError
        )
        expect(() => validateTokenBucketOptions({ capacity: 10, refillRate: -1 })).toThrow(
            RangeError
        )
    })
})
