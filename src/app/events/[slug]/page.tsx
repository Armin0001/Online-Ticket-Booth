import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { draftMode } from 'next/headers'
import type { Metadata } from 'next'
import { EVENTS, MAX_SEATS_PER_ORDER, type TicketEvent } from '@/lib/catalog'
import { getAvailability, getEvent, getVenue, type VenueSummary } from '@/lib/events'
import { getStore } from '@/lib/store'
import { readSessionId } from '@/lib/session'
import { getTrace } from '@/lib/trace'
import { dayLabel, timeLabel, whenLabel } from '@/lib/format'
import { SeatPlan } from '@/components/SeatPlan'
import { OrderPanel } from '@/components/OrderPanel'
import { Legend } from '@/components/Legend'
import { LiveChip } from '@/components/LiveChip'
import { HydrateSeats } from '@/components/HydrateSeats'
import { RenderTrace } from '@/components/RenderTrace'
import { DraftBanner } from '@/components/DraftBanner'
import { Countdown } from '@/components/Countdown'

/**
 * The seat map. The route this whole project exists to demonstrate.
 *
 * ## The split
 *
 * Everything you can see before availability is known is prerendered: the
 * header, the breadcrumbs, the price legend, the order rail in its empty state,
 * and - the part that surprises people - all 412 seats, in their exact
 * positions, shimmering. Seat geometry is pure and deterministic, so it costs
 * nothing to put in the static shell.
 *
 * The only thing that streams is which of those seats you can have. That is one
 * uncached read behind one Suspense boundary, and it is the reason a cold load
 * paints a recognisable auditorium immediately instead of a spinner.
 *
 * Hard-refresh this page next to a seat you have held in another tab and you
 * can watch the two halves arrive separately.
 */

export function generateStaticParams() {
  // Published events only. The draft path below is dynamic by definition, and
  // listing it here would try to prerender something the public cannot see.
  return EVENTS.filter((e) => e.published).map((e) => ({ slug: e.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const event = await getEvent(slug)
  if (!event) return { title: 'Seats' }
  return {
    title: event.title,
    description: event.billing + ' · ' + whenLabel(event.startsAt),
  }
}

export default async function EventPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params

  // Published lookup first, and deliberately without touching `draftMode()`:
  // reading a dynamic API here would make every one of these routes dynamic and
  // throw away the static shell for the sake of a preview nobody is using.
  const event = await getEvent(slug)
  if (event) return <EventScreen event={event} slug={slug} draft={false} />

  // Unknown or unpublished. Only now do we pay for a dynamic read.
  return (
    <Suspense fallback={<MapChrome />}>
      <DraftEventScreen slug={slug} />
    </Suspense>
  )
}

async function DraftEventScreen({ slug }: { slug: string }) {
  const { isEnabled } = await draftMode()
  if (!isEnabled) notFound()

  const event = await getEvent(slug, true)
  if (!event) notFound()

  return <EventScreen event={event} slug={slug} draft />
}

async function EventScreen({
  event,
  slug,
  draft,
}: {
  event: TicketEvent
  slug: string
  draft: boolean
}) {
  const venue = await getVenue()

  if (event.status === 'upcoming') {
    return <NotOnSale event={event} venue={venue} draft={draft} />
  }

  return (
    <>
      <main className="map">
        <header className="map__top">
          <Link href="/" className="wordmark" style={{ fontSize: 15 }}>
            OTB
          </Link>
          <span className="map__divider" aria-hidden="true" />
          <div className="map__titles">
            <h1 className="map__title">{event.title}</h1>
            <p className="map__subtitle">
              {whenLabel(event.startsAt).toUpperCase()} · {venue.hall.toUpperCase()}
            </p>
          </div>
          <div className="map__spacer" />
          <LiveChip />
          <span className="avatar" aria-hidden="true">
            MI
          </span>
        </header>

        <nav className="map__crumbs" aria-label="Breadcrumb">
          <p>
            <Link href="/">on sale</Link> <span className="sep">/</span> {slug}{' '}
            <span className="sep">/</span> <span className="is-current">seats</span>
          </p>
          <div className="map__crumbs-right">
            {event.status === 'returns-only' ? <span>returns release</span> : null}
            <span className="sep">|</span>
            <span>max {MAX_SEATS_PER_ORDER} per order</span>
          </div>
        </nav>

        <div className="map__body">
          <div className="map__stage">
            <SeatPlan slug={slug} />
            <Legend tiers={venue.tiers} />
          </div>
          <OrderPanel slug={slug} />
        </div>
      </main>

      {/*
        The dynamic half. Everything above this line is in the static shell;
        everything this resolves to arrives afterwards, over the same response.
      */}
      <Suspense fallback={null}>
        <LiveSeats slug={slug} />
      </Suspense>

      {draft ? <DraftBanner label={event.title} /> : null}
    </>
  )
}

/**
 * The uncached read, and the only thing on this route that streams.
 *
 * Renders no markup of its own: it hands the availability string to client
 * state and gets out of the way. The seats you are looking at were already on
 * screen; this is what tells them which colour to be.
 */
async function LiveSeats({ slug }: { slug: string }) {
  // Reading the session cookie is itself a request-time API, which is what
  // marks this subtree dynamic. No `connection()` needed.
  const sessionId = await readSessionId()
  const store = await getStore()

  const [snapshot, hold] = await Promise.all([
    getAvailability(slug),
    sessionId ? store.myHold(slug, sessionId) : Promise.resolve(null),
  ])

  return (
    <>
      <HydrateSeats
        slug={slug}
        codes={snapshot.codes}
        mine={hold?.seatIds.join(',') ?? ''}
        expiresAt={hold?.expiresAt ?? null}
        version={snapshot.version}
      />
      {/* Rendered here, after every read on this request has been recorded, so
          the overlay reports the whole render rather than half of it. */}
      <RenderTrace trace={getTrace()} />
    </>
  )
}

/** The bare shell, used as the fallback while a draft lookup resolves. */
function MapChrome() {
  return (
    <main className="map">
      <header className="map__top">
        <span className="wordmark" style={{ fontSize: 15 }}>
          OTB
        </span>
        <span className="map__divider" aria-hidden="true" />
        <div className="livechip livechip--skeleton" />
      </header>
      <div className="map__body">
        <div className="map__stage" />
      </div>
    </main>
  )
}

function NotOnSale({
  event,
  venue,
  draft,
}: {
  event: TicketEvent
  venue: VenueSummary
  draft: boolean
}) {
  return (
    <>
      <main className="gate">
        <header className="topbar">
          <Link href="/" className="wordmark" style={{ fontSize: 13 }}>
            ONLINE TICKET BOOTH
          </Link>
          <nav className="topbar__nav">
            <Link href="/">On sale</Link>
          </nav>
        </header>

        <div className="gate__body">
          <p className="queue__label">NOT YET RELEASED</p>
          <h1 className="gate__title">{event.title}</h1>
          <p className="queue__when">
            {dayLabel(event.startsAt)} · {timeLabel(event.startsAt)} ·{' '}
            {venue.hall.toUpperCase()}
          </p>
          <p className="gate__note">{event.blurb}</p>
          {event.onSaleAt ? (
            <p className="queue__eta">
              <Countdown
                target={event.onSaleAt}
                prefix="Seats go on sale in "
              />
            </p>
          ) : null}
          <Link className="btn btn--ghost" href="/">
            Back to what is on
          </Link>
        </div>

        <footer className="footbar">
          <span>
            all {venue.capacity} seats held back · opens{' '}
            {event.onSaleAt ? whenLabel(event.onSaleAt) : 'TBA'}
          </span>
          <span>{venue.domain}</span>
        </footer>
      </main>
      {draft ? <DraftBanner label={event.title} /> : null}
    </>
  )
}
