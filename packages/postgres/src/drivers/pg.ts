import type { PgDriver } from './types'

function sqlName(sql: string): string {
    let hash = 0x811c9dc5
    for (let i = 0; i < sql.length; i++) {
        hash ^= sql.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return `rl_${hash.toString(36)}`
}

export function pgDriver(pool: any): PgDriver {
    return {
        async query<T = unknown>(sql: string, params?: unknown[]): Promise<T[]> {
            const result = await pool.query({
                name: sqlName(sql),
                text: sql,
                values: params as any[],
            })
            return result.rows as T[]
        },
        async transaction<T>(work: (driver: PgDriver) => Promise<T>): Promise<T> {
            const client = typeof pool.connect === 'function' ? await pool.connect() : pool
            const bound: PgDriver = {
                async query<T = unknown>(sql: string, params?: unknown[]): Promise<T[]> {
                    const result = await client.query({
                        name: sqlName(sql),
                        text: sql,
                        values: params as any[],
                    })
                    return result.rows as T[]
                },
                async end() {},
            }
            try {
                await client.query('BEGIN')
                const result = await work(bound)
                await client.query('COMMIT')
                return result
            } catch (err) {
                await client.query('ROLLBACK').catch(() => {})
                throw err
            } finally {
                if (client !== pool) client.release()
            }
        },
        end() {
            return pool.end()
        },
    }
}
