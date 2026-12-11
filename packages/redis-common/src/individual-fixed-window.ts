import {
    type FixedWindowResult,
    type IndividualFixedWindowOptions,
    type Limiter,
    resolveCosts,
    validateCost,
    validateFixedWindowOptions,
} from '@ratelock/core'

import { decorateLimiter } from './decorate'
import { createScriptRunner } from './script'
import type { ConnectionFactory, RedisLimiterOptions } from './types'

const LUA = `
  local startKey = KEYS[1]
  local countKey = KEYS[2]
  local windowMs = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local cost = tonumber(ARGV[3])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local start = redis.call('GET', startKey)
  local fresh = false
  if not start then
    fresh = true
    start = now
  else
    start = tonumber(start)
    if now >= start + windowMs then
      fresh = true
      start = now
    end
  end

  local current = 0
  if not fresh then
    current = tonumber(redis.call('GET', countKey)) or 0
  end

  -- Fit-or-nothing: a denied check consumes nothing and does not anchor
  -- a new window, so nothing is written on this path.
  if current + cost > limit then
    return {0, current, math.max(0, limit - current), start + windowMs}
  end

  if fresh then
    redis.call('SET', startKey, start, 'PX', windowMs)
    redis.call('DEL', countKey)
    current = 0
  end
  local ttlMs = start + windowMs - now
  if ttlMs <= 0 then ttlMs = 1 end

  current = redis.call('INCRBY', countKey, cost)
  if current == cost then
    redis.call('PEXPIRE', countKey, ttlMs)
  end
  return {1, current, math.max(0, limit - current), start + windowMs}
`

const LUA_PEEK = `
  -- ratelock-peek
  local startKey = KEYS[1]
  local countKey = KEYS[2]
  local windowMs = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local cost = tonumber(ARGV[3])
  local start = redis.call('GET', startKey)
  if not start or now >= tonumber(start) + windowMs then
    local freshAllowed = cost <= limit and 1 or 0
    return {freshAllowed, 0, limit, now + windowMs}
  end
  start = tonumber(start)

  local current = tonumber(redis.call('GET', countKey)) or 0
  local allowed = current + cost <= limit and 1 or 0
  return {allowed, current, math.max(0, limit - current), start + windowMs}
`

const LUA_DELETE = `redis.call('DEL', KEYS[1], KEYS[2])`

export async function createIndividualFixedWindow<
    Config extends IndividualFixedWindowOptions & RedisLimiterOptions,
>(config: Config, connect: ConnectionFactory<Config>): Promise<Limiter<FixedWindowResult>> {
    validateFixedWindowOptions(config)
    const { limit, windowMs, prefix = 'ifw' } = config
    const { client, disconnect } = await connect(config)
    const script = createScriptRunner(client, LUA)
    const peekScript = createScriptRunner(client, LUA_PEEK)
    const deleteScript = createScriptRunner(client, LUA_DELETE)

    const limiter: Limiter<FixedWindowResult> = {
        async check(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const raw = await script.execute({
                keys: [`${prefix}:${id}:start`, `${prefix}:${id}:count`],
                args: [windowMs.toString(), limit.toString(), cost.toString()],
            })
            const result = raw as [unknown, unknown, unknown, unknown]

            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: Number(result[3]),
            }
        },

        async checkBatch(ids: string[], costs?: number[]): Promise<FixedWindowResult[]> {
            const resolved = resolveCosts(ids.length, costs)
            const results = await script.executeBatch(
                ids.map((id, i) => ({
                    keys: [`${prefix}:${id}:start`, `${prefix}:${id}:count`],
                    args: [windowMs.toString(), limit.toString(), resolved[i]!.toString()],
                }))
            )

            return results.map(raw => {
                const result = raw as [unknown, unknown, unknown, unknown]
                return {
                    allowed: Number(result[0]) === 1,
                    remaining: Number(result[2]),
                    reset: Number(result[3]),
                }
            })
        },

        async peek(id: string, cost = 1): Promise<FixedWindowResult> {
            validateCost(cost)
            const raw = await peekScript.execute({
                keys: [`${prefix}:${id}:start`, `${prefix}:${id}:count`],
                args: [windowMs.toString(), limit.toString(), cost.toString()],
            })
            const result = raw as [unknown, unknown, unknown, unknown]
            return {
                allowed: Number(result[0]) === 1,
                remaining: Number(result[2]),
                reset: Number(result[3]),
            }
        },

        async delete(id: string): Promise<void> {
            await deleteScript.execute({
                keys: [`${prefix}:${id}:start`, `${prefix}:${id}:count`],
                args: [],
            })
        },

        async destroy() {
            await disconnect()
        },
    }

    return decorateLimiter(limiter, config)
}
