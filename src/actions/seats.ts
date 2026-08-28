'use server'

import { after } from 'next/server'
import { getStore } from '@/lib/store'
import { ensureSessionId } from '@/lib/session'
import { getSeat } from '@/lib/venue'
import { findEvent } from '@/lib/catalog'
import { recordRelease } from '@/lib/notify'
import type { Hold } from '@/lib/store/types'
import { type SeatActionState } from './types'

/**
 * Seat mutations.
 *
 * Note what is *not* here: no `revalidateTag`, no `refresh`, no cache
 * invalidation of any kind. Holding a seat changes only uncached data, so there
 * is no cache entry to invalidate - the seat map re-reads the store on the next
 * request either way, and every other open tab hears about it over SSE within
 * milliseconds. Calling `refresh()` on each click would re-render the route for
 * no benefit and undo the optimistic update the buyer is already looking at.
 *
 * Purchases are different, and that is where the cache APIs appear - see
 * `checkout.ts`.
 */

function stateFromHold(hold: Hold | null, message: string | null = null): SeatActionState {
  return {
    ok: true,
    seatIds: hold?.seatIds ?? [],
    expiresAt: hold?.expiresAt ?? null,
    message,
    conflicts: [],
    at: Date.now(),
  }
}

/** Claim one seat. The contended path: two tabs, one seat, one winner. */
export async function holdSeatAction(
  _prev: SeatActionState,
  formData: FormData,
): Promise<SeatActionState> {
  const slug = String(formData.get('slug') ?? '')
  const seatId = String(formData.get('seat') ?? '')

  // Catalogue policy, checked before the store is touched: the store knows how
  // to make a claim atomic, not whether this show is allowed to sell yet.
  const event = findEvent(slug)
  if (!event || event.status === 'upcoming') {
    return {
      ok: false,
      seatIds: _prev.seatIds,
      expiresAt: _prev.expiresAt,
      message: event ? 'These seats are not on sale yet.' : 'Unknown event.',
      conflicts: [],
      at: Date.now(),
    }
  }

  if (!getSeat(seatId)) {
    return {
      ok: false,
      seatIds: _prev.seatIds,
      expiresAt: _prev.expiresAt,
      message: 'That seat is not in this hall.',
      conflicts: [seatId],
      at: Date.now(),
    }
  }

  const sessionId = await ensureSessionId()
  const store = await getStore()
  const result = await store.hold(slug, [seatId], sessionId)

  if (!result.ok) {
    // Report the truth back, including what the caller still holds, so a
    // rejected click rolls the optimistic seat back rather than the whole map.
    const current = await store.myHold(slug, sessionId)
    return {
      ok: false,
      seatIds: current?.seatIds ?? [],
      expiresAt: current?.expiresAt ?? null,
      message: result.message,
      conflicts: result.conflicts,
      at: Date.now(),
    }
  }

  return stateFromHold(result.hold)
}

/** Give a seat back. */
export async function releaseSeatAction(
  _prev: SeatActionState,
  formData: FormData,
): Promise<SeatActionState> {
  const slug = String(formData.get('slug') ?? '')
  const seatId = String(formData.get('seat') ?? '')

  const sessionId = await ensureSessionId()
  const store = await getStore()
  await store.release(slug, [seatId], sessionId)

  after(() => recordRelease(slug, 1))

  return stateFromHold(await store.myHold(slug, sessionId))
}

/** Drop the whole selection. */
export async function clearSelectionAction(
  _prev: SeatActionState,
  formData: FormData,
): Promise<SeatActionState> {
  const slug = String(formData.get('slug') ?? '')

  const sessionId = await ensureSessionId()
  const store = await getStore()
  const hold = await store.myHold(slug, sessionId)
  if (hold && hold.seatIds.length > 0) {
    await store.release(slug, hold.seatIds, sessionId)
    after(() => recordRelease(slug, hold.seatIds.length))
  }

  return stateFromHold(null)
}

/** Read the caller's current hold. Used to reconcile after a reconnect. */
export async function syncHoldAction(slug: string): Promise<SeatActionState> {
  const sessionId = await ensureSessionId()
  const store = await getStore()
  return stateFromHold(await store.myHold(slug, sessionId))
}
