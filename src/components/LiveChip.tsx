'use client'

import { agoLabel } from '@/lib/format'
import { useSeatMap } from './SeatMapProvider'
import { useNow } from './useNow'

/**
 * "138 remaining · 2s ago".
 *
 * The count is derived from the availability string the client already holds,
 * so it moves the instant an SSE frame lands rather than waiting for a round
 * trip. While the seat grid is still streaming this renders as the shimmering
 * placeholder that the artboard specifies - the shell is painted, this number
 * simply is not knowable yet.
 */
export function LiveChip() {
  const { remaining, updatedAt } = useSeatMap()
  const now = useNow(1000)

  if (remaining === null) {
    return <div className="livechip livechip--skeleton" aria-hidden="true" />
  }

  return (
    <div className="livechip" role="status" aria-live="polite">
      <span className="livechip__dot" aria-hidden="true" />
      <span className="livechip__count">{remaining} remaining</span>
      <span className="livechip__ago">
        {updatedAt > 0 && now > 0 ? agoLabel(now - updatedAt) : 'just now'}
      </span>
    </div>
  )
}
