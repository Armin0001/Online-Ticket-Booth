import Link from 'next/link'
import { Suspense } from 'react'
import { draftMode } from 'next/headers'
import { EVENTS, type TicketEvent } from '@/lib/catalog'
import { getAvailabilitySummary, getOnSaleEvents, getVenue } from '@/lib/events'
import { dayLabel, eurosShort, timeLabel } from '@/lib/format'
import { Countdown } from '@/components/Countdown'
import { DraftBanner } from '@/components/DraftBanner'

/**
 * The on-sale index.
 *
 * This page prerenders completely - `next build` reports it as Static, not
 * Partial - and that is the intended outcome rather than an accident.
 *
 * Every read on it is cached, including the availability meters, because on
 * this page a minute-old seat count is a marketing number rather than a promise
 * about a seat. It is also the page that the whole internet loads at 10:00 on
 * an on-sale morning, so it is precisely the one that must not touch the store
 * per request. The `onsale` cache profile refreshes it every 60 seconds and a
 * purchase nudges it early via `revalidateTag(..., 'max')`.
 *
 * The Suspense boundaries around each meter are still doing something: they are
 * what lets a cache miss stream that one card's number in behind a placeholder
 * rather than blocking the page. Compare `/events/[slug]`, which is Partial
 * Prerender because seat-level availability genuinely cannot be cached.
 */

export const metadata = {
  title: 'On sale',
}

export default async function IndexPage() {
  const [venue, events] = await Promise.all([getVenue(), getOnSaleEvents()])

  return (
    <>
      <main className="index">
        <header className="topbar">
          <span className="wordmark" style={{ fontSize: 13 }}>
            ONLINE TICKET BOOTH
          </span>
          <nav className="topbar__nav" aria-label="Main">
            <span className="is-current">On sale</span>
            <span>Calendar</span>
            <span>The building</span>
            <span>Visit</span>
            <span>Account</span>
          </nav>
        </header>

        <section className="index__hero">
          <div>
            <h1 className="index__wordmark">ONLINE TICKET BOOTH</h1>
            <div className="index__rules">
              <div className="index__rule" />
              <div className="index__rule" />
            </div>
            <p className="index__meta">
              RESTORED {venue.restored} · {venue.address.toUpperCase()} ·{' '}
              {venue.capacity} SEATS
            </p>
          </div>
          <div className="index__aside">
            <p>
              {events.length} shows this season
              <br />
              Box office opens 18:00 nightly
            </p>
            <p className="index__season">AUTUMN SEASON · 2026</p>
          </div>
        </section>

        <div className="index__grid">
          {events.map((event) => (
            <EventCard key={event.slug} event={event} />
          ))}
          {/* Draft events are a dynamic read, so they sit behind their own
              boundary rather than making the whole index dynamic. */}
          <Suspense fallback={null}>
            <DraftEventCards published={events.map((e) => e.slug)} />
          </Suspense>
        </div>

        <div style={{ flex: 1 }} />

        <footer className="footbar">
          <span>prerendered · availability revalidated every 60s</span>
          <span>
            {venue.domain} · box office {venue.phone}
          </span>
        </footer>
      </main>

      <Suspense fallback={null}>
        <DraftBar />
      </Suspense>
    </>
  )
}

/**
 * One event. The card itself is fully cached; only the meter streams.
 */
function EventCard({ event }: { event: TicketEvent }) {
  const upcoming = event.status === 'upcoming'
  const returnsOnly = event.status === 'returns-only'

  return (
    <article className="card">
      <div className="card__head">
        <p className="card__when">
          {dayLabel(event.startsAt)} <span className="sep">·</span>{' '}
          {timeLabel(event.startsAt)}
        </p>
        {event.published ? (
          <span
            className={
              'badge' +
              (event.status === 'on-sale'
                ? ' badge--live'
                : returnsOnly
                  ? ' badge--sold'
                  : '')
            }
          >
            {event.status === 'on-sale' ? 'ON SALE' : returnsOnly ? 'SOLD OUT' : 'SOON'}
          </span>
        ) : (
          <span className="badge badge--draft">DRAFT</span>
        )}
      </div>

      <h2 className="card__title">{event.title}</h2>
      <p className="card__billing">{event.billing}</p>
      <p className="card__blurb">{event.blurb}</p>

      <div className="card__spacer" />

      <Suspense fallback={<MeterSkeleton event={event} />}>
        <AvailabilityMeter event={event} />
      </Suspense>

      <div className="card__actions">
        {upcoming ? (
          <>
            <span className="btn btn--quiet" style={{ flex: 1 }}>
              {event.onSaleAt ? (
                <Countdown target={event.onSaleAt} />
              ) : (
                'Date to be announced'
              )}
            </span>
            <span className="btn btn--outline" style={{ width: 112 }}>
              Remind me
            </span>
          </>
        ) : returnsOnly ? (
          <Link className="btn btn--outline btn--block" href={`/events/${event.slug}`}>
            Join the queue
          </Link>
        ) : (
          <Link className="btn btn--primary btn--block" href={`/events/${event.slug}`}>
            Choose seats
          </Link>
        )}
      </div>
    </article>
  )
}

/**
 * The one dynamic strip on this page.
 *
 * Reads the *cached* availability summary, not the live seat map: on this page
 * a minute-old number is harmless, and during an on-sale spike serving it from
 * cache is the difference between a warm cache and a stampede on the store.
 * See the note in `lib/events.ts` for where that stops being acceptable.
 */
async function AvailabilityMeter({ event }: { event: TicketEvent }) {
  const summary = await getAvailabilitySummary(event.slug)
  const upcoming = event.status === 'upcoming'
  const returnsOnly = event.status === 'returns-only'
  const pct = (summary.available / summary.capacity) * 100

  const cheapest = 2400 + 400

  return (
    <>
      <div className="card__priceline">
        <span className={'card__from' + (upcoming || returnsOnly ? ' card__from--muted' : '')}>
          {returnsOnly ? eurosShort(cheapest) + '–' + eurosShort(5200) : 'from ' + eurosShort(cheapest)}
        </span>
        <span className="card__remaining">
          {upcoming
            ? summary.capacity + ' held back'
            : returnsOnly
              ? summary.available + ' returns · 3,908 waiting'
              : summary.available + ' of ' + summary.capacity + ' remaining'}
        </span>
      </div>

      <div className={'meter' + (upcoming || returnsOnly ? ' meter--hatched' : '')}>
        <div
          className={
            'meter__fill' +
            (upcoming ? ' meter__fill--hatched' : returnsOnly ? ' meter__fill--dim' : '')
          }
          style={{ width: (upcoming ? 100 : pct).toFixed(1) + '%' }}
        />
      </div>

      <div className="card__scale">
        <span>
          {upcoming
            ? 'NOT YET RELEASED'
            : returnsOnly
              ? 'RETURNS ONLY'
              : Math.round(pct) + '% AVAILABLE'}
        </span>
        <span>
          {upcoming && event.onSaleAt
            ? 'OPENS ' + dayLabel(event.onSaleAt) + ' · ' + timeLabel(event.onSaleAt)
            : returnsOnly
              ? 'QUEUE OPEN · WAIT ~4 MIN'
              : 'TIER 1–3 · €52 / €39 / €28'}
        </span>
      </div>
    </>
  )
}

/** Holds the card's height steady while the number is in flight. */
function MeterSkeleton({ event }: { event: TicketEvent }) {
  return (
    <>
      <div className="card__priceline">
        <span className="card__from card__from--muted">from €28</span>
        <span
          className="card__remaining"
          style={{
            display: 'inline-block',
            width: 120,
            height: 11,
            background: '#1d1b18',
            animation: 'otb-shimmer 1.7s ease-in-out infinite',
          }}
        />
      </div>
      <div className="meter" />
      <div className="card__scale">
        <span>CHECKING AVAILABILITY</span>
        <span>{event.billing.split(' · ')[0]?.toUpperCase()}</span>
      </div>
    </>
  )
}

/** Unpublished events, visible only while Draft Mode is on. */
async function DraftEventCards({ published }: { published: string[] }) {
  const { isEnabled } = await draftMode()
  if (!isEnabled) return null

  const drafts = EVENTS.filter((e) => !e.published && !published.includes(e.slug))
  return (
    <>
      {drafts.map((event) => (
        <EventCard key={event.slug} event={event} />
      ))}
    </>
  )
}

async function DraftBar() {
  const { isEnabled } = await draftMode()
  if (!isEnabled) return null
  return <DraftBanner label="organiser preview" />
}
