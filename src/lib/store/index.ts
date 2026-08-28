import 'server-only'

import type { SeatStore } from './types'
import { memoryStore } from './memory'
import { redisStore } from './redis'

let cached: Promise<SeatStore> | null = null

/**
 * Pick a driver. `REDIS_URL` set means we are, or could be, more than one
 * instance, and correctness has to live outside this process.
 *
 * If Redis is configured but unreachable we fail loudly rather than silently
 * dropping to the in-process store. A quiet downgrade here would mean the app
 * keeps serving while its double-booking guarantee is gone, which is the worst
 * of the available outcomes.
 */
export function getStore(): Promise<SeatStore> {
  if (cached) return cached
  const url = process.env.REDIS_URL
  cached = url ? redisStore(url) : Promise.resolve(memoryStore())
  return cached
}

export type { SeatStore } from './types'
