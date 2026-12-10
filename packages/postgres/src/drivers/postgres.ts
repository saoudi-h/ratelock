import type { PgDriver } from './types'

export function postgresDriver(sql: any): PgDriver {
    return {
        async query<T = unknown>(sqlString: string, params?: unknown[]): Promise<T[]> {
            const result = await sql.unsafe(sqlString, params ?? [])
            return result as T[]
        },
        async transaction<T>(work: (driver: PgDriver) => Promise<T>): Promise<T> {
            return sql.begin(async (tx: any) => {
                const bound: PgDriver = {
                    async query<T = unknown>(sqlString: string, params?: unknown[]): Promise<T[]> {
                        const result = await tx.unsafe(sqlString, params ?? [])
                        return result as T[]
                    },
                    async end() {},
                }
                return work(bound)
            })
        },
        end() {
            return sql.end()
        },
    }
}
