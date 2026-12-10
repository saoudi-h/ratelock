import {
    type FixedWindowOptions,
    type FixedWindowResult,
    type Limiter,
    resolveCosts,
    validateCost,
    validateFixedWindowOptions,
} from '@ratelock/core'

import { decorateLimiter } from './decorate'
import { createScriptRunner } from './script'
import type { ConnectionFactory, RedisLimiterOptions } from './types'

const LUA = `
  local key = KEYS[1]
  local window = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local cost = tonumber(ARGV[3])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local window_start = math.floor(now / window) * window
  local ttl = window_start + window - now

  -- Fit-or-nothing: the cost is added only when it fits entirely.
  local current = tonumber(redis.call('GET', key)) or 0
  local allowed = 0
  if current + cost <= limit then
    redis.call('SET', key, 0, 'PX', ttl, 'NX')
    current = redis.call('INCRBY', key, cost)
    allowed = 1
  end

  local remaining = math.max(0, limit - current)
  return {allowed, current, remaining, ttl, now}
`

const LUA_PEEK = `
  -- ratelock-peek
  local key = KEYS[1]
  local window = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local window_start = math.floor(now / window) * window
  local ttl = window_start + window - now
  local cost = tonumber(ARGV[3])
  local current = tonumber(redis.call('GET', key)) or 0
  local allowed = current + cost <= limit and 1 or 0
  local remaining = math.max(0, limit - current)
  return {allowed, current, remaining, ttl, now}
`

const LUA_DELETE = `redis.call('DEL', KEYS[1])`

export async function createFixedWindow<Config extends FixedWindowOptions & RedisLimiterOptions>(
    config: Config,
    connect: ConnectionFactory<Config>
): Promise<Limiter<FixedWindowResult>> {
    validateFixedWindowOptions(config)
    const { limit, windowMs, prefix = 'fw' } = config
    const { client, disconnect } = await connect(config)
    const script = createScriptRunner(client, LUA)
    const peekScript = createScriptRunner(client, LUA_PEEK)
    const deleteScript = createScriptRunner(client, LUA_DELETE)

    const limiter: Limiter<FixedWindowResult> = {
        async check(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const raw = await script.execute({
                keys: [`${prefix}:${id}`],
                args: [windowMs.toString(), limit.toString(), cost.toString()],
            })
            const result = raw as [unknown, unknown, unknown, unknown, unknown]
            const now = Number(result[4])

            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: now + Number(result[3]),
            }
        },

        async checkBatch(ids: string[], costs?: number[]): Promise<FixedWindowResult[]> {
            const resolved = resolveCosts(ids.length, costs)
            const results = await script.executeBatch(
                ids.map((id, i) => ({
                    keys: [`${prefix}:${id}`],
                    args: [windowMs.toString(), limit.toString(), resolved[i]!.toString()],
                }))
            )

            return results.map(raw => {
                const result = raw as [unknown, unknown, unknown, unknown, unknown]
                const now = Number(result[4])
                return {
                    allowed: Number(result[0]) === 1,
                    remaining: Number(result[2]),
                    reset: now + Number(result[3]),
                }
            })
        },

        async peek(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const raw = await peekScript.execute({
                keys: [`${prefix}:${id}`],
                args: [windowMs.toString(), limit.toString(), cost.toString()],
            })
            const result = raw as [unknown, unknown, unknown, unknown, unknown]
            const now = Number(result[4])
            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: now + Number(result[3]),
            }
        },

        async delete(id: string): Promise<void> {
            await deleteScript.execute({ keys: [`${prefix}:${id}`], args: [] })
        },

        async destroy() {
            await disconnect()
        },
    }

    return decorateLimiter(limiter, config)
}
