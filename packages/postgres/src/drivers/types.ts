export interface PgDriver {
    query<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>
    /**
     * Run `work` inside a single transaction on one pinned connection.
     * Optional for compatibility with custom drivers created outside this
     * package; callers fall back to plain queries when it is absent.
     */
    transaction?<T>(work: (driver: PgDriver) => Promise<T>): Promise<T>
    end(): Promise<void>
}
