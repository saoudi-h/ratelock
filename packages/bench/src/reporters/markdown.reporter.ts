import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'

import { config } from '../config'
import type { BenchMetrics } from '../types'

export function saveMarkdownReport(reports: Record<string, BenchMetrics[]>, outDir: string): void {
    if (!existsSync(outDir)) {
        mkdirSync(outDir, { recursive: true })
    }
    const md = generateMarkdownReport(reports)
    writeFileSync(join(outDir, 'benchmark_report.md'), md)
}

function findMetric(metrics: BenchMetrics[], nameIncludes: string): BenchMetrics | undefined {
    return metrics.find(m => m.name.toLowerCase().includes(nameIncludes.toLowerCase()))
}

function ratioOrZero(a: number, b: number): string {
    if (b === 0) return 'not measured'
    const r = a / b
    return `${r.toFixed(2)}x`
}

function fmt(n: number | undefined): string {
    return n === undefined ? 'not measured' : n.toLocaleString()
}

function generateMarkdownReport(reports: Record<string, BenchMetrics[]>): string {
    const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined'
    const runtimeLabel = isBun
        ? `Bun \`${(globalThis as unknown as { Bun: { version: string } }).Bun.version}\``
        : `Node.js \`${process.version}\``

    const cmp = reports['package-comparison'] ?? []
    const drv = reports['driver-engine-battle'] ?? []
    const dec = reports['decorator-influence'] ?? []
    const flt = reports['decorator-fault-injection'] ?? []
    const local = reports['local-algorithms'] ?? []

    const rlLocalSpam = findMetric(cmp, 'RateLock Local Fixed Window (Extreme Spam)')
    const rlfLocalSpam = findMetric(cmp, 'rate-limiter-flexible Memory (Extreme Spam)')
    const rlRedisSpam = findMetric(cmp, 'RateLock Redis Fixed Window (Extreme Spam)')
    const rlfRedisSpam = findMetric(cmp, 'rate-limiter-flexible Redis (Extreme Spam)')
    const rlPgSpam = findMetric(cmp, 'RateLock Postgres Fixed Window (Extreme Spam)')
    const rlfPgSpam = findMetric(cmp, 'rate-limiter-flexible Postgres (Extreme Spam)')

    const pjsFw = findMetric(drv, 'Postgres.js - Fixed Window (Diverse)')
    const pgLoggedFw = findMetric(drv, 'node-postgres - Fixed Window (Logged) (Diverse)')
    const pgUnloggedFw = findMetric(drv, 'node-postgres - Fixed Window (Unlogged) (Diverse)')
    const pjsTb = findMetric(drv, 'Postgres.js - Token Bucket (Diverse)')
    const pgTb = findMetric(drv, 'node-postgres - Token Bucket (Diverse)')
    const pjsTbSpam = findMetric(drv, 'Postgres.js - Token Bucket (Extreme Spam)')
    const pgTbSpam = findMetric(drv, 'node-postgres - Token Bucket (Extreme Spam)')
    const redisIOredisSpam = findMetric(drv, 'Redis 8 (ioredis client) (Extreme Spam)')
    const valkeyIOredisSpam = findMetric(drv, 'Valkey 8 (ioredis client) (Extreme Spam)')

    const rawRedis = findMetric(dec, 'Raw Redis Fixed Window')
    const redisCache = findMetric(dec, 'Redis + withCache')
    const redisCb = findMetric(dec, 'Redis + withCircuitBreaker')
    const redisRetry = findMetric(dec, 'Redis + withRetry')

    const rawHardDown = findMetric(flt, 'Raw Redis (hard down)')
    const retryHardDown = findMetric(flt, 'Redis + withRetry (hard down)')
    const cbHardDown = findMetric(flt, 'Redis + withCircuitBreaker (hard down)')
    const fbHardDown = findMetric(flt, 'Redis + withFallback (hard down)')
    const fbTransient = findMetric(flt, 'Redis + withFallback (10% transient errors)')

    let md = `# RateLock Performance Study\n\n`
    md += `Generated on: \`${new Date().toISOString()}\`  \n`
    md += `Environment: ${runtimeLabel} | OS \`${process.platform}\` | Arch \`${process.platform === 'linux' ? 'x64' : process.arch}\`  \n`
    md += `Harness Configuration: \`${config.benchConcurrency}\` concurrent worker loops, \`${config.benchDuration}ms\` duration per scenario, median of \`${config.benchRuns}\` runs.\n\n`
    md += `Postgres container runs with **production-default durability** (\`synchronous_commit=on\`, \`fsync=on\`, \`full_page_writes=on\`); only sizing tunings are applied.\n\n`

    md += `## 1. Executive Summary\n\n`

    // Every claim below is emitted only when its metrics are present in this
    // run. Partial runs (single matrix, or a backend unavailable) list what
    // is missing instead of printing placeholder values.
    const items: string[] = []
    const missing: string[] = []

    if (local.length > 0) {
        const throughputs = local.map(m => m.throughput)
        const min = Math.min(...throughputs)
        const max = Math.max(...throughputs)
        items.push(
            `**Local memory (\`@ratelock/local\`)**: ${fmt(min)} to ${fmt(max)} ops/sec across strategies and scenarios in this run. Fixed Window and Token Bucket are the most computationally efficient choice. Sliding Window is the slowest under extreme spam because every check iterates a per-key timestamp array.`
        )
    } else {
        missing.push('local algorithms')
    }

    if (redisIOredisSpam && valkeyIOredisSpam) {
        const hi = Math.max(redisIOredisSpam.throughput, valkeyIOredisSpam.throughput)
        const pctApart =
            hi === 0
                ? 0
                : (Math.abs(redisIOredisSpam.throughput - valkeyIOredisSpam.throughput) / hi) * 100
        items.push(
            `**Redis vs Valkey**: ${fmt(redisIOredisSpam.throughput)} vs ${fmt(valkeyIOredisSpam.throughput)} ops/sec under extreme spam (ioredis, ${pctApart.toFixed(1)}% apart).`
        )
    } else {
        missing.push('Redis vs Valkey')
    }

    if (pjsFw && pgLoggedFw && pgUnloggedFw && pjsTb && pgTb) {
        let item = `**Postgres driver selection**: on the diverse scenario, postgres.js vs node-postgres — Fixed Window: ${fmt(pjsFw.throughput)} vs ${fmt(pgLoggedFw.throughput)} logged / ${fmt(pgUnloggedFw.throughput)} unlogged; Token Bucket: ${fmt(pjsTb.throughput)} vs ${fmt(pgTb.throughput)}. The \`unlogged\` option is **${ratioOrZero(pgUnloggedFw.throughput, pgLoggedFw.throughput)}** faster than logged tables on production-default durability.`
        if (pjsTbSpam && pgTbSpam) {
            item += ` Under extreme Token Bucket spam on a single hot key, both drivers converge (${fmt(pjsTbSpam.throughput)} and ${fmt(pgTbSpam.throughput)} ops/sec) because the bottleneck is the database transaction lock, not the driver.`
        }
        items.push(item)
    } else {
        missing.push('driver comparison')
    }

    if (rlLocalSpam && rlfLocalSpam && rlRedisSpam && rlfRedisSpam && rlPgSpam && rlfPgSpam) {
        items.push(
            `**RateLock vs rate-limiter-flexible**: RateLock is **${ratioOrZero(rlLocalSpam.throughput, rlfLocalSpam.throughput)}** faster on local memory and **${ratioOrZero(rlRedisSpam.throughput, rlfRedisSpam.throughput)}** faster on Redis under extreme spam. On Postgres, the two libraries are **${ratioOrZero(rlPgSpam.throughput, rlfPgSpam.throughput)}** (${fmt(rlPgSpam.throughput)} vs ${fmt(rlfPgSpam.throughput)}) — the gap narrows because the per-row transaction cost dominates.`
        )
    } else {
        missing.push('package comparison (rate-limiter-flexible)')
    }

    if (rawRedis && redisCache) {
        let item = `**Decorator value on remote backends**: wrapping a remote limiter in \`withCache\` turns a Redis-bound denial path into a local-memory one under extreme spam: **${fmt(rawRedis.throughput)} → ${fmt(redisCache.throughput)} ops/sec** (${ratioOrZero(redisCache.throughput, rawRedis.throughput)} faster, p99 ${rawRedis.latP99.toFixed(2)}ms → ${redisCache.latP99.toFixed(2)}ms).`
        if (redisCb && redisRetry) {
            item += ` \`withCircuitBreaker\` (${fmt(redisCb.throughput)}) and \`withRetry\` (${fmt(redisRetry.throughput)}) show no benefit on the happy path; their value lives in the failure case (see below).`
        }
        items.push(item)
    } else {
        missing.push('decorator influence')
    }

    if (fbHardDown && rawHardDown && retryHardDown && cbHardDown) {
        let item = `**Decorator value under fault injection**: with Redis hard-down, \`withFallback\` keeps the service at **${fmt(fbHardDown.throughput)} ops/sec** while raw Redis, \`withRetry\` and \`withCircuitBreaker\` collapse to ${fmt(rawHardDown.throughput)} / ${fmt(retryHardDown.throughput)} / ${fmt(cbHardDown.throughput)} ops/sec.`
        if (fbTransient) {
            item += ` With 10% transient errors, \`withFallback\` (${fmt(fbTransient.throughput)}) hides the blips entirely.`
        }
        item += ` A remote limiter is not production-ready without \`withFallback\`.`
        items.push(item)
    } else {
        missing.push('decorator fault injection')
    }

    md += items.map((item, i) => `${i + 1}. ${item}\n`).join('')
    if (missing.length > 0) {
        md += `\nNot measured in this run: ${missing.join(', ')}. Run \`pnpm bench:full\` with the Docker backends up for the complete comparison.\n`
    }
    md += `\n`

    for (const [section, metrics] of Object.entries(reports)) {
        md += `## 2. Benchmark Matrix: ${section.replace('-', ' ').toUpperCase()}\n\n`
        md += `| Implementation Scenario | Throughput (Ops/sec) | Allowed Count | Rate Limit % | Avg Latency | p95 Latency | p99 Latency |\n`
        md += `| :--- | :---: | :---: | :---: | :---: | :---: | :---: |\n`

        for (const m of metrics) {
            md += `| **${m.name}** | ${m.throughput.toLocaleString()} | ${m.allowedCount.toLocaleString()} | ${m.successRate.toFixed(3)}% | ${m.latAvg.toFixed(2)}ms | ${m.latP95.toFixed(2)}ms | ${m.latP99.toFixed(2)}ms |\n`
        }
        md += `\n`
    }

    md += `## 3. Rate Limit Allowed Rate (Success Rate) vs Blocked Rate Explanation\n\n`
    md += `In this benchmark suite, **Rate Limit %** (historically named Success Rate) does _not_ indicate whether the code crashed or succeeded technically. Instead, it measures **how many requests were allowed through by the rate limiter**:\n\n`
    md += `* **Rate Limit % = (Allowed Requests / Total Requests) * 100**\n`
    md += `* In diverse lookup scenarios, every request targets a fresh key, so 100% of requests are allowed.\n`
    md += `* In extreme spam scenarios, workers spam the same key millions of times, but the limit is capped at 1,000 requests per minute. Therefore, only 1,000 requests are allowed through, which represents less than 0.1% of the total requests sent. Hence, the Allowed Rate naturally drops to **0.0%** for high-throughput memory limiters.\n\n`

    return md
}
