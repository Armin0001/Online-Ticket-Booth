import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getEvent } from '@/lib/events'
import { getSeat } from '@/lib/venue'
import { whenLabel } from '@/lib/format'
import { SeatDetail } from '@/components/SeatDetail'

/**
 * The intercepted seat route.
 *
 * `(.)seats/[seat]` inside the `@modal` slot matches `/events/[slug]/seats/[id]`
 * when it is reached by a client-side navigation from the map. The URL changes,
 * it is shareable and it goes in the history stack - but the map underneath is
 * never unmounted, so its zoom, its pan and its open SSE connection all survive.
 *
 * Paste that same URL into a fresh tab and interception does not apply: the real
 * route at `seats/[seat]` renders as a full page instead. One URL, two
 * presentations, chosen by how you arrived.
 *
 * Note what this does *not* read: seat availability. The map is mounted and its
 * client store already holds live state for every seat, so re-reading it here
 * would only race with something more current. The sheet asks the store.
 */
export default function InterceptedSeatPage({
  params,
}: {
  params: Promise<{ slug: string; seat: string }>
}) {
  // `params` is runtime data on this route; awaiting it below the boundary is
  // what keeps the slot from blocking the map's prerendered shell.
  return (
    <Suspense fallback={null}>
      <Sheet params={params} />
    </Suspense>
  )
}

async function Sheet({
  params,
}: {
  params: Promise<{ slug: string; seat: string }>
}) {
  const { slug, seat: seatId } = await params

  const event = await getEvent(slug)
  const seat = getSeat(seatId)
  if (!event || !seat) notFound()

  return (
    <SeatDetail
      slug={slug}
      seatId={seat.id}
      eventTitle={event.shortTitle}
      when={whenLabel(event.startsAt)}
      initialState="available"
      variant="modal"
    />
  )
}
