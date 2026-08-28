import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import type { Metadata } from 'next'
import { getAvailability, getEvent } from '@/lib/events'
import { getStore } from '@/lib/store'
import { readSessionId } from '@/lib/session'
import { getSeat, SEAT_IDS, VENUE_META } from '@/lib/venue'
import { priceOf } from '@/lib/catalog'
import { decodeState, type SeatState } from '@/lib/store/types'
import { euros, whenLabel } from '@/lib/format'
import { SeatDetail } from '@/components/SeatDetail'
import type { ResolvedSeatState } from '@/components/SeatMapProvider'

/**
 * The seat detail as a real page.
 *
 * This is what a shared link, a bookmark or a hard refresh resolves to. Same
 * component as the modal, no map behind it - so unlike the intercepted route it
 * has to read the seat's live state itself, because there is no client store
 * already holding it.
 *
 * ## Why `params` is awaited inside the boundary, not at the top
 *
 * 1,236 seat pages is not a sensible thing to prerender, so this route has no
 * `generateStaticParams` and its params are genuinely runtime data. Under Cache
 * Components, reading runtime data above a Suspense boundary blocks the whole
 * route from producing a static shell. Passing the params promise down and
 * awaiting it inside the boundary keeps the page chrome prerendered and lets
 * the seat-specific part stream - which is the same split the seat map uses,
 * applied to a route where the dynamic input is the URL itself.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; seat: string }>
}): Promise<Metadata> {
  const { slug, seat: seatId } = await params
  const event = await getEvent(slug)
  const seat = getSeat(seatId)
  if (!event || !seat) return { title: 'Seat' }
  return {
    title: 'Seat ' + seat.id + ' · ' + event.shortTitle,
    description:
      'Row ' +
      seat.row +
      ', ' +
      seat.section +
      ', tier ' +
      seat.tier +
      ' — ' +
      euros(priceOf(seat.tier).total) +
      '. ' +
      seat.distanceToStage +
      ' m from the stage.',
  }
}

export default function SeatPage({
  params,
}: {
  params: Promise<{ slug: string; seat: string }>
}) {
  return (
    <main className="gate">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ fontSize: 13 }}>
          ONLINE TICKET BOOTH
        </Link>
        <nav className="topbar__nav">
          <Link href="/">On sale</Link>
        </nav>
      </header>

      <div style={{ flex: 1, padding: '0 24px', width: '100%' }}>
        <Suspense fallback={<SheetSkeleton />}>
          <LiveSeatDetail params={params} />
        </Suspense>
      </div>

      <footer className="footbar">
        <span>{VENUE_META.hall} · one URL, two presentations</span>
        <span>{VENUE_META.domain}</span>
      </footer>
    </main>
  )
}

async function LiveSeatDetail({
  params,
}: {
  params: Promise<{ slug: string; seat: string }>
}) {
  const { slug, seat: seatId } = await params

  const event = await getEvent(slug)
  const seat = getSeat(seatId)
  if (!event || !seat) notFound()

  const sessionId = await readSessionId()
  const store = await getStore()

  const [snapshot, hold] = await Promise.all([
    getAvailability(slug),
    sessionId ? store.myHold(slug, sessionId) : Promise.resolve(null),
  ])

  const index = SEAT_IDS.indexOf(seat.id)
  const state: SeatState = decodeState(snapshot.codes[index] ?? 'a')
  const resolved: ResolvedSeatState = hold?.seatIds.includes(seat.id) ? 'mine' : state

  return (
    <SeatDetail
      slug={slug}
      seatId={seat.id}
      eventTitle={event.shortTitle}
      when={whenLabel(event.startsAt)}
      initialState={resolved}
      variant="page"
    />
  )
}

function SheetSkeleton() {
  return (
    <div className="sheet sheet--page" aria-hidden="true">
      <div className="sheet__head">
        <div>
          <div className="sheet__id">
            <span
              className="swatch"
              style={{
                background: '#1d1b18',
                animation: 'otb-shimmer 1.7s ease-in-out infinite',
              }}
            />
            <span className="sheet__title" style={{ color: 'var(--text-6)' }}>
              Seat
            </span>
          </div>
          <p className="sheet__meta">LOADING SEAT</p>
        </div>
      </div>
      <div className="sightline" />
      <div className="sheet__body">
        <div
          style={{
            height: 96,
            background: '#1d1b18',
            animation: 'otb-shimmer 1.7s ease-in-out infinite',
          }}
        />
      </div>
    </div>
  )
}
