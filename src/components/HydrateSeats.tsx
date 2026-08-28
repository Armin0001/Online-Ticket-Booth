'use client'

import { useEffect } from 'react'
import { useSeatMap } from './SeatMapProvider'

/**
 * The handoff point between the streamed server read and client state.
 *
 * This renders nothing. It exists so the uncached seat snapshot - which arrives
 * after the shell has already painted - can be pushed into the client store
 * that the interactive map reads from. Props are primitives so the effect's
 * dependencies stay stable and it fires once per genuinely new snapshot.
 */
export function HydrateSeats({
  slug,
  codes,
  mine,
  expiresAt,
  version,
}: {
  /** The route's slug, which the provider cannot read for itself. */
  slug: string
  codes: string
  /** Comma-joined rather than an array: a fresh array each render would
   *  re-fire the effect on every parent re-render. */
  mine: string
  expiresAt: number | null
  version: number
}) {
  const { hydrate } = useSeatMap()

  useEffect(() => {
    // Timestamp the moment the streamed seat data actually landed. The render
    // trace overlay reads this mark; nothing else depends on it.
    try {
      performance.mark('otb:seats-streamed')
    } catch {
      // performance.mark is not worth a crash.
    }
    hydrate({
      slug,
      codes,
      mine: mine === '' ? [] : mine.split(','),
      expiresAt,
      version,
    })
  }, [slug, codes, mine, expiresAt, version, hydrate])

  return null
}
