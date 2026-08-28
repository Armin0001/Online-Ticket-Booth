import { cache } from 'react'

/**
 * Instrumentation behind the render-trace overlay.
 *
 * The overlay claims a cache read was a HIT or a MISS. That claim has to be
 * true, so it is not inferred from how long the call took.
 *
 * How it actually works: a `"use cache"` function body only executes on a miss.
 * On a hit, Next.js returns the stored value and the body never runs. So every
 * cached function calls `markCacheCompute()` as its first statement, which
 * bumps a module-level counter. The call site samples that counter either side
 * of the await - if it moved, the body ran, and it was a miss.
 */

export type TraceKind = 'cached' | 'uncached'

export type TraceEntry = {
  label: string
  tag: string
  kind: TraceKind
  /** Wall time at the call site, in ms. */
  ms: number
  /** Only meaningful when kind === 'cached'. */
  hit: boolean
}

export type RenderTrace = {
  entries: TraceEntry[]
  driver: string
  region: string
  build: string
}

/** Module-global. Bumped by every cached body that actually executes. */
let COMPUTE_COUNT = 0

export function markCacheCompute(): void {
  COMPUTE_COUNT++
}

/**
 * Request-scoped collector. `cache()` gives one instance per request without
 * threading a context object through every component.
 */
/**
 * Note there is no wall-clock timestamp in here. Under Cache Components a
 * `Date.now()` read during prerendering is an unstable value and Next.js will
 * (rightly) refuse to build the route: the number would be baked into a static
 * shell and then be wrong for everyone who ever loads it. Every timing the
 * overlay shows is either a `performance.now()` duration, which is a span
 * rather than an instant, or measured in the browser.
 */
const collector = cache((): RenderTrace => ({
  entries: [],
  driver: process.env.REDIS_URL ? 'redis' : 'memory',
  region: process.env.VERCEL_REGION ?? 'local',
  build: (process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev').slice(0, 7),
}))

export function getTrace(): RenderTrace {
  return collector()
}

/** Measure one read and record whether the cache actually served it. */
export async function traced<T>(
  label: string,
  tag: string,
  kind: TraceKind,
  fn: () => Promise<T>,
): Promise<T> {
  const before = COMPUTE_COUNT
  const t0 = performance.now()
  const value = await fn()
  const ms = performance.now() - t0
  const computed = COMPUTE_COUNT !== before

  collector().entries.push({
    label,
    tag,
    kind,
    ms: Math.round(ms * 10) / 10,
    hit: kind === 'cached' && !computed,
  })

  return value
}
