/**
 * Deterministic opening state for each event.
 *
 * This is a straight port of the generator in the approved design file,
 * including its seed and its linear congruential PRNG, so a freshly booted app
 * renders the same hall the artboard shows: 138 seats free for the Frahm
 * returns release, 42 held by other buyers.
 *
 * (The LCG stays in exact integer range: the largest intermediate is
 * 4294967295 * 1664525 ≈ 7.15e15, comfortably under Number.MAX_SAFE_INTEGER,
 * so JavaScript reproduces it bit for bit.)
 */

import { SEATS } from '../venue'
import type { SeatState } from './types'

export type SeedPlan = {
  /** seatId -> opening state */
  states: Map<string, SeatState>
  /** seatId -> ms until this seeded hold lapses */
  holdTtl: Map<string, number>
}

function lcg(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

export function seedPlan(opts: {
  seed: number
  targetAvailable: number
  targetHeld: number
}): SeedPlan {
  const rnd = lcg(opts.seed)
  const states = new Map<string, SeatState>()

  // Pass 1: the design's row-weighted sold/held distribution.
  const rolled: { id: string; i: number; num: number; st: SeatState }[] = []
  for (const s of SEATS) {
    const i = s.rowIndex
    const soldP = i < 8 ? 0.6 : i < 12 ? 0.55 : i < 17 ? 0.52 : 0.48
    const r = rnd()
    const st: SeatState = r < soldP ? 'sold' : r < soldP + 0.12 ? 'held' : 'available'
    rolled.push({ id: s.id, i, num: s.num, st })
  }

  // Pass 2: pull the available count to exactly the target, back to front, so
  // the seats that survive are the ones furthest from the stage.
  const avail = rolled.filter((s) => s.st === 'available')
  if (avail.length > opts.targetAvailable) {
    avail.sort((a, b) => a.i - b.i || a.num - b.num)
    for (let k = 0; k < avail.length - opts.targetAvailable; k++) avail[k]!.st = 'sold'
  } else {
    const sold = rolled
      .filter((s) => s.st === 'sold')
      .sort((a, b) => b.i - a.i || b.num - a.num)
    for (let k = 0; k < opts.targetAvailable - avail.length; k++) sold[k]!.st = 'available'
  }

  // Pass 3: cap concurrent holds by other buyers.
  const held = rolled.filter((s) => s.st === 'held')
  for (let k = opts.targetHeld; k < held.length; k++) held[k]!.st = 'sold'

  const holdTtl = new Map<string, number>()
  for (const s of rolled) {
    states.set(s.id, s.st)
    if (s.st === 'held') {
      // Spread the seeded holds across a 3–18 minute window. They are real
      // holds on a real TTL: leave the map open and you will watch them lapse
      // one by one and the seats go live again over SSE.
      holdTtl.set(s.id, Math.round((3 + rnd() * 15) * 60_000))
    }
  }

  return { states, holdTtl }
}

/** Opening conditions per event, matching the copy on the on-sale index. */
export const SEED_CONFIG: Record<
  string,
  { seed: number; targetAvailable: number; targetHeld: number }
> = {
  // "138 returns · 3,908 waiting" / "42 seats are currently held by other buyers"
  'nils-frahm-solo-piano': { seed: 20261002, targetAvailable: 138, targetHeld: 42 },
  // "142 of 412 remaining"
  'kaveh-mirzaei-quartet': { seed: 20260911, targetAvailable: 142, targetHeld: 28 },
  // "412 held back · NOT YET RELEASED"
  'a-winters-tale': { seed: 20260919, targetAvailable: 0, targetHeld: 0 },
  // Unpublished: a clean hall for the organiser preview.
  'hania-rani-nocturnes': { seed: 20261024, targetAvailable: 412, targetHeld: 0 },
}
