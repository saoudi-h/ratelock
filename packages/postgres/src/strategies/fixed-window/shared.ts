export const TABLE = 'ratelock.fixed_window'

export function buildKey(prefix: string, id: string): string {
    return `${prefix}:${id}`
}

export function parseRow(row: {
    count: number
    reset_ms: string | number
    allowed?: boolean | number | string
}): {
    count: number
    resetMs: number
    allowed: boolean
} {
    return {
        count: row.count,
        resetMs: typeof row.reset_ms === 'string' ? Number(row.reset_ms) : row.reset_ms,
        allowed: row.allowed === true || row.allowed === 't' || row.allowed === 1,
    }
}

export function parseBatchRow(row: {
    key: string
    count: number
    reset_ms: string | number
    allowed?: boolean | number | string
}): {
    key: string
    count: number
    resetMs: number
    allowed: boolean
} {
    return {
        key: row.key,
        count: row.count,
        resetMs: typeof row.reset_ms === 'string' ? Number(row.reset_ms) : row.reset_ms,
        allowed: row.allowed === true || row.allowed === 't' || row.allowed === 1,
    }
}
