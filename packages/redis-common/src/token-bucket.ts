import {
    type Limiter,
    type TokenBucketOptions,
    type TokenBucketResult,
    resolveCosts,
    validateCost,
    validateTokenBucketOptions,
} from '@ratelock/core'

import { decorateLimiter } from './decorate'
import { createScriptRunner } from './script'
import type { ConnectionFactory, RedisLimiterOptions } from './types'

const LUA = `
  local key = KEYS[1]
  local capacity = tonumber(ARGV[1])
  local refill_rate = tonumber(ARGV[2])
  local ttl_ms = tonumber(ARGV[3])
  local cost = tonumber(ARGV[4])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local bucket = redis.call('HMGET', key, 'tokens', 'last_refill')
  local tokens = tonumber(bucket[1]) or capacity
  local last_refill = tonumber(bucket[2]) or now
  local time_elapsed = (now - last_refill) / 1000
  local tokens_to_add = time_elapsed * refill_rate
  tokens = math.min(capacity, tokens + tokens_to_add)
  local allowed = tokens >= cost and 1 or 0
  local time_until_next = 0
  if allowed == 1 then
    tokens = tokens - cost
    redis.call('HMSET', key, 'tokens', tokens, 'last_refill', now)
    redis.call('PEXPIRE', key, ttl_ms)
    if tokens < 1 then
      time_until_next = math.ceil((1 - tokens) / refill_rate * 1000)
    end
  else
    time_until_next = math.ceil((cost - tokens) / refill_rate * 1000)
  end
  return {allowed, math.floor(tokens), time_until_next}
`

const LUA_PEEK = `
  -- ratelock-peek
  local key = KEYS[1]
  local capacity = tonumber(ARGV[1])
  local refill_rate = tonumber(ARGV[2])

  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

  local bucket = redis.call('HMGET', key, 'tokens', 'last_refill')
  local tokens = tonumber(bucket[1]) or capacity
  local last_refill = tonumber(bucket[2]) or now
  local time_elapsed = (now - last_refill) / 1000
  tokens = math.min(capacity, tokens + time_elapsed * refill_rate)
  local cost = tonumber(ARGV[3])
  local allowed = tokens >= cost and 1 or 0
  local time_until_next = 0
  if allowed == 0 then
    time_until_next = math.ceil((cost - tokens) / refill_rate * 1000)
  end
  return {allowed, math.floor(tokens), time_until_next}
`

const LUA_DELETE = `redis.call('DEL', KEYS[1])`

export async function createTokenBucket<Config extends TokenBucketOptions & RedisLimiterOptions>(
    config: Config,
    connect: ConnectionFactory<Config>
): Promise<Limiter<TokenBucketResult>> {
    validateTokenBucketOptions(config)
    const { capacity, refillRate, prefix = 'tb' } = config
    // Expire once the bucket would have refilled completely; resetting to a
    // full bucket is then indistinguishable from the refilled state.
    const ttlMs = Math.ceil(capacity / refillRate) * 1000
    const { client, disconnect } = await connect(config)
    const script = createScriptRunner(client, LUA)
    const peekScript = createScriptRunner(client, LUA_PEEK)
    const deleteScript = createScriptRunner(client, LUA_DELETE)

    const limiter: Limiter<TokenBucketResult> = {
        async check(id: string, cost = 1): Promise<TokenBucketResult> {
            validateCost(cost)
            const raw = await script.execute({
                keys: [`${prefix}:${id}`],
                args: [
                    capacity.toString(),
                    refillRate.toString(),
                    ttlMs.toString(),
                    cost.toString(),
                ],
            })
            const result = raw as [unknown, unknown, unknown]
            const tokens = Number(result[1])

            return {
                allowed: Number(result[0]) === 1,
                remaining: tokens,
                tokens,
                refillTime: Number(result[2]),
            }
        },

        async checkBatch(ids: string[], costs?: number[]): Promise<TokenBucketResult[]> {
            const resolved = resolveCosts(ids.length, costs)
            const results = await script.executeBatch(
                ids.map((id, i) => ({
                    keys: [`${prefix}:${id}`],
                    args: [
                        capacity.toString(),
                        refillRate.toString(),
                        ttlMs.toString(),
                        resolved[i]!.toString(),
                    ],
                }))
            )

            return results.map(raw => {
                const result = raw as [unknown, unknown, unknown]
                const tokens = Number(result[1])
                return {
                    allowed: Number(result[0]) === 1,
                    remaining: tokens,
                    tokens,
                    refillTime: Number(result[2]),
                }
            })
        },

        async peek(id: string, cost = 1): Promise<TokenBucketResult> {
            validateCost(cost)
            const raw = await peekScript.execute({
                keys: [`${prefix}:${id}`],
                args: [capacity.toString(), refillRate.toString(), cost.toString()],
            })
            const result = raw as [unknown, unknown, unknown]
            const tokens = Number(result[1])
            return {
                allowed: Number(result[0]) === 1,
                remaining: tokens,
                tokens,
                refillTime: Number(result[2]),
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
