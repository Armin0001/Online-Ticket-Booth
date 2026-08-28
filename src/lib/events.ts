import 'server-only'

import { cacheLife, cacheTag } from 'next/cache'
import { EVENTS, findEvent, PRICING, type TicketEvent } from './catalog'
import { ROW_LABELS, SEAT_COUNT, SEATS, VENUE_META } from './venue'
import { markCacheCompute, traced } from './trace'
import { getStore } from './store'
import type { Order, Snapshot } from './store/types'

/**
 * The read layer, and the one place the static/dynamic boundary is decided.
 *
 * ## What is cached, and why
 *
 * The venue and the event metadata are cached hard. A hall's geometry does not
 * change between deploys; a concert's title, date and billing change perhaps
 * twice in their lifetime, and when they do we invalidate by tag rather than
 * waiting out a TTL. Both belong in the prerendered shell, and both are the
 * reason the seat-map page paints instantly on a cold load.
 *
 * ## What is deliberately NOT cached
 *
 * `getAvailability` is uncached, on purpose, and it is worth being precise
 * about why - a shorter `cacheLife` would not do.
 *
 * The value is not "expensive data that changes often". It is the answer to
 * "can I have J14", and it is only meaningful at the instant it is read. Cache
 * it for even one second and you have built a machine for showing two buyers
 * the same free seat and taking both their clicks. The failure is not a stale
 * pixel, it is a double sale and a refund.
 *
 * So availability stays dynamic, lives inside a Suspense boundary, and streams.
 * That split is not a performance trick applied to the whole page - it is drawn
 * exactly where the data's correctness requirements change.
 */

export const tags = {
  /** The hall itself. Invalidated only by a deploy that changes the geometry. */
  venue: 'venue:booth',
  /** One event's metadata. */
  event: (slug: string) => 'event:' + slug,
  /** The public on-sale list. Tuned for stale-while-revalidate. */
  onSale: 'events:on-sale',
  /** The coarse "seats remaining" number shown on the public list. */
  availability: (slug: string) => 'availability:' + slug,
  /** A single buyer's own orders. Tuned for read-your-writes. */
  cart: (sessionId: string) => 'cart:' + sessionId,
}

export type VenueSummary = {
  name: string
  hall: string
  address: string
  restored: number
  capacity: number
  phone: string
  domain: string
  rows: number
  tiers: { tier: 1 | 2 | 3; face: number; fee: number; total: number; seats: number }[]
}

/**
 * The hall. `cacheLife('max')` because this changes when the building changes.
 */
async function venueUncached(): Promise<VenueSummary> {
  'use cache'
  cacheLife('max')
  cacheTag(tags.venue)
  markCacheCompute()

  const tiers = ([1, 2, 3] as const).map((tier) => ({
    tier,
    face: PRICING[tier].face,
    fee: PRICING[tier].fee,
    total: PRICING[tier].face + PRICING[tier].fee,
    seats: SEATS.filter((s) => s.tier === tier).length,
  }))

  return {
    ...VENUE_META,
    rows: ROW_LABELS.length,
    capacity: SEAT_COUNT,
    tiers,
  }
}

export function getVenue(): Promise<VenueSummary> {
  return traced('venue', tags.venue, 'cached', venueUncached)
}

/**
 * One event's metadata.
 *
 * `includeDrafts` is a parameter rather than a `draftMode()` read inside the
 * cached body, so the draft and published views get separate cache entries and
 * an organiser's preview can never be served to the public.
 */
async function eventUncached(
  slug: string,
  includeDrafts: boolean,
): Promise<TicketEvent | null> {
  'use cache'
  cacheLife('hours')
  cacheTag(tags.event(slug))
  markCacheCompute()

  const event = findEvent(slug)
  if (!event) return null
  if (!event.published && !includeDrafts) return null
  return event
}

export function getEvent(
  slug: string,
  includeDrafts = false,
): Promise<TicketEvent | null> {
  return traced('event:' + slug, tags.event(slug), 'cached', () =>
    eventUncached(slug, includeDrafts),
  )
}

/**
 * The public on-sale list.
 *
 * The `onsale` profile is stale-while-revalidate: a visitor may briefly see a
 * list that is a minute old, which is fine, because nothing on this page is a
 * promise about a specific seat. Compare `getAvailability` below.
 */
async function onSaleUncached(includeDrafts: boolean): Promise<TicketEvent[]> {
  'use cache'
  cacheLife('onsale')
  cacheTag(tags.onSale)
  markCacheCompute()

  const list = EVENTS.filter((e) => e.published || includeDrafts)
  for (const e of list) cacheTag(tags.event(e.slug))
  return [...list].sort((a, b) => a.startsAt.localeCompare(b.startsAt))
}

export function getOnSaleEvents(includeDrafts = false): Promise<TicketEvent[]> {
  return traced('events:on-sale', tags.onSale, 'cached', () =>
    onSaleUncached(includeDrafts),
  )
}

export type AvailabilitySummary = {
  available: number
  held: number
  sold: number
  capacity: number
}

/**
 * The coarse remaining-seats number for the public list.
 *
 * This is the same underlying fact as `getAvailability` below, cached, and the
 * contrast is the whole argument for where the boundary sits.
 *
 * Here it is a marketing number on a page anyone can load. Being sixty seconds
 * out of date costs nothing, and on an on-sale morning this is the read that
 * thousands of people refresh at once - exactly the read that should be served
 * from cache rather than from the store.
 *
 * On the seat map it is a promise about one specific seat, and sixty seconds of
 * staleness is a double sale. Same number, different consequence, different
 * treatment. That is the boundary.
 */
async function availabilitySummaryUncached(slug: string): Promise<AvailabilitySummary> {
  'use cache'
  cacheLife('onsale')
  cacheTag(tags.availability(slug))
  markCacheCompute()

  const store = await getStore()
  const snap = await store.snapshot(slug)
  return {
    available: snap.available,
    held: snap.held,
    sold: snap.sold,
    capacity: SEAT_COUNT,
  }
}

export function getAvailabilitySummary(slug: string): Promise<AvailabilitySummary> {
  return traced('availability:' + slug, tags.availability(slug), 'cached', () =>
    availabilitySummaryUncached(slug),
  )
}

/**
 * One order, cached under the buyer's cart tag.
 *
 * An order is immutable the moment it is placed and gets re-read every time the
 * buyer reloads the confirmation, forwards it to themselves, or opens it on
 * their phone - so caching it hard is right.
 *
 * The catch is the very first read, which happens milliseconds after the write,
 * on the redirect out of checkout. That is exactly the read a stale-while-
 * revalidate cache would get wrong, and why `checkoutAction` calls
 * `updateTag(tags.cart(sessionId))` rather than `revalidateTag`: `updateTag`
 * expires the entry immediately and makes the next read wait for fresh data.
 * The buyer cannot be shown "no such order" for the order they just paid for.
 */
async function orderUncached(
  orderId: string,
  sessionId: string,
): Promise<Order | null> {
  'use cache'
  cacheLife('max')
  cacheTag(tags.cart(sessionId))
  markCacheCompute()

  const store = await getStore()
  const order = await store.getOrder(orderId)
  // Orders are only ever readable by the session that placed them.
  if (!order || order.sessionId !== sessionId) return null
  return order
}

export function getOrder(orderId: string, sessionId: string): Promise<Order | null> {
  return traced('order:' + orderId, tags.cart(sessionId), 'cached', () =>
    orderUncached(orderId, sessionId),
  )
}

/**
 * Live seat availability. Uncached by design - see the note at the top.
 *
 * Reading this is what makes a component dynamic, which is what pushes it into
 * a Suspense boundary, which is what makes it stream. The whole PPR behaviour
 * of the seat-map route follows from this one function not having `use cache`.
 */
export function getAvailability(slug: string): Promise<Snapshot> {
  return traced('seats:' + slug, 'seats:*', 'uncached', async () => {
    const store = await getStore()
    return store.snapshot(slug)
  })
}
