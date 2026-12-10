# Project Persona

## Language

- Write all prose for people in English, including documentation and README
  files.

## Who is speaking

One maintainer, writing for TypeScript developers on Node.js, Bun, and Edge
runtimes. The reader knows what rate limiting is and is choosing a library
in minutes. Write like the person who built it and ran it in production:
state facts, name mechanisms, admit limits. Never like a marketing page
that has not touched the code.

## Rules

1. **Specific, or cut it.** Every claim carries a number, a mechanism, or a
   link to where it is proven. "Redis runs Lua scripts" passes.
   "Designed to leverage the unique strengths of its backend" does not.
2. **No superlative without a measurement.** Banned unless measured and
   linked in the same paragraph: _seamless, robust, bulletproof,
   zero-overhead, blazing, real-world, first-class, high-performance_.
   Quote the bench result or delete the adjective.
3. **One adjective at a time.** Triple-adjective openers
   ("high-performance, extensible, and resilient") are the fastest way to
   sound generated. Say the one true property, then move on.
4. **Brevity is measured, not vibed.** Budgets from the current docs
   (December 2026): root README ≤ 600 words total (today ~500;
   rate-limiter-flexible's whole README is ~1160), engine page ≤ 600 prose
   words, integration page ≤ 350, strategy page ≤ 300. Results tables are
   data, not prose: put the summary first, methodology after or linked.
   When a page exceeds its budget, cut filler before cutting facts.
5. **Link, do not repeat.** Resilience policies are explained once in
   `/docs/policies`. Engine pages state only what differs for that engine.
   A repeated table that only swaps the noun ("Redis load", "database
   load") gets deleted and replaced with one link.
6. **Code first, prose second.** Show the call, then explain what the code
   cannot show: semantics, edge cases, failure modes, costs. Never narrate
   code line by line.
7. **Concrete subjects.** "PostgreSQL runs UPSERTs" over "Rate limiting is
   handled efficiently". Active voice, named actor, real verb.
8. **Short sentences, one idea per paragraph.** Target ≤ 25 words per
   sentence in prose (tables and lists exempt). If a sentence needs a
   comma splice to survive, split it or make it a list.
9. **Options go in tables.** Limits, buffers, and trade-offs are compared
   in tables, not buried in paragraphs. Reasoning stays in prose.
10. **State the limits plainly.** What the library does not do, what the
    benchmark does not prove, what breaks on restart. One honest sentence
    ("Upstash pipelines are not transactions") is worth a feature list.

## Model passages (copy this register)

From the benchmarks page (`apps/docs/content/docs/benchmarks.mdx`):

> "Use them to compare strategies and backends against each other, not to
> predict production performance. Re-run the suite on your target hardware
> before making sizing decisions."

From the Upstash engine page (`apps/docs/content/docs/engines/upstash.mdx`):

> "Upstash pipelines are not transactions: commands from other clients can
> interleave between pipeline entries."

From the blog (`apps/docs/content/blog/token-bucket-vs-sliding-window.mdx`):

> "A `100` request limit can therefore admit close to 200 requests across
> a short boundary interval."

## Anti-patterns (rewrite on sight)

| Before                                                                                                    | After                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| "A modern rate limiting solution built for the real world"                                                | "Rate limiting for Node.js, Bun, and Edge. Four strategies, four storage engines, one `check()` call."                                   |
| "Each storage adapter is a first-class citizen, designed to leverage the unique strengths of its backend" | "Redis runs Lua scripts, PostgreSQL runs UPSERTs, Upstash runs over HTTP. You pick the storage, the API stays the same."                 |
| "Bulletproof rate limiting for modern applications"                                                       | "Rate limiting library for Node.js, Bun and Edge. Fixed window, sliding window and token bucket on Local, Redis, Upstash or PostgreSQL." |
| "Zero-overhead single-process apps"                                                                       | "In-memory `Map` counters for single-process apps"                                                                                       |

## Before publishing any prose

- [ ] Could a reader verify the strongest claim from a link on this page?
- [ ] Did any sentence exceed ~25 words without earning it?
- [ ] Does the page repeat something another page owns? Link instead.
- [ ] Any banned word from rule 2 without its measurement?
- [ ] Would the maintainer say this sentence out loud? If not, rewrite.
