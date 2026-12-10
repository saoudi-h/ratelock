import {
    type Limiter,
    type SlidingWindowOptions,
    type SlidingWindowResult,
    validateSlidingWindowOptions,
} from '@ratelock/core'

import { decorateLimiter } from './decorate'
import { createScriptRunner } from './script'
import type { ConnectionFactory, RedisLimiterOptions } from './types'

const LUA = `
  local key = KEYS[1]
  local window = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local uid = ARGV[3]
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
  local current = redis.call('ZCARD', key)
  local allowed = current < limit and 1 or 0
  local remaining = math.max(0, limit - current - (allowed == 1 and 1 or 0))
  if allowed == 1 then
    redis.call('ZADD', key, now, now .. ':' .. uid)
    redis.call('PEXPIRE', key, window)
  end
  local ttl = redis.call('PTTL', key)
  if ttl == -1 or ttl == -2 then ttl = window end
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldest_ts = #oldest > 0 and tonumber(oldest[2]) or (now - window)
  return {allowed, current + (allowed == 1 and 1 or 0), remaining, ttl, oldest_ts, now}
`

const LUA_PEEK = `
  -- ratelock-peek
  local key = KEYS[1]
  local window = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
  local count = redis.call('ZCARD', key)
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldest_ts = now - window
  if oldest[2] then oldest_ts = tonumber(oldest[2]) end
  local allowed = count < limit and 1 or 0
  local remaining = math.max(0, limit - count)
  return {allowed, count, remaining, 0, oldest_ts, now}
`

const LUA_DELETE = `redis.call('DEL', KEYS[1])`

export async function createSlidingWindow<
    Config extends SlidingWindowOptions & RedisLimiterOptions,
>(config: Config, connect: ConnectionFactory<Config>): Promise<Limiter<SlidingWindowResult>> {
    validateSlidingWindowOptions(config)
    const { limit, windowMs, prefix = 'sw' } = config
    let uidCounter = 0
    const { client, disconnect } = await connect(config)
    const script = createScriptRunner(client, LUA)
    const peekScript = createScriptRunner(client, LUA_PEEK)
    const deleteScript = createScriptRunner(client, LUA_DELETE)

    const limiter: Limiter<SlidingWindowResult> = {
        async check(id: string): Promise<SlidingWindowResult> {
            const raw = await script.execute({
                keys: [`${prefix}:${id}`],
                args: [windowMs.toString(), limit.toString(), (uidCounter++).toString(36)],
            })
            const result = raw as [unknown, unknown, unknown, unknown, unknown, unknown]
            const windowStart = Number(result[4])

            // windowEnd/reset are when the oldest entry leaves the window
            // (windowStart + windowMs), not the key TTL: allowed checks
            // refresh the key TTL without moving the oldest entry.
            const windowEnd = windowStart + windowMs

            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: windowEnd,
                windowStart,
                windowEnd,
            }
        },

        async checkBatch(ids: string[]): Promise<SlidingWindowResult[]> {
            const results = await script.executeBatch(
                ids.map(id => ({
                    keys: [`${prefix}:${id}`],
                    args: [windowMs.toString(), limit.toString(), (uidCounter++).toString(36)],
                }))
            )

            return results.map(raw => {
                const result = raw as [unknown, unknown, unknown, unknown, unknown, unknown]
                const windowStart = Number(result[4])
                const windowEnd = windowStart + windowMs
                return {
                    allowed: Number(result[0]) === 1,
                    remaining: Number(result[2]),
                    reset: windowEnd,
                    windowStart,
                    windowEnd,
                }
            })
        },

        async peek(id: string): Promise<SlidingWindowResult> {
            const raw = await peekScript.execute({
                keys: [`${prefix}:${id}`],
                args: [windowMs.toString(), limit.toString()],
            })
            const result = raw as [unknown, unknown, unknown, unknown, unknown, unknown]
            const windowStart = Number(result[4])
            const windowEnd = windowStart + windowMs
            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: windowEnd,
                windowStart,
                windowEnd,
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
