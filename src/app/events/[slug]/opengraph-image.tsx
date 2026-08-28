import { ImageResponse } from 'next/og'
import { getAvailabilitySummary, getEvent } from '@/lib/events'
import { VENUE_META } from '@/lib/venue'
import { whenLabel } from '@/lib/format'

/**
 * Per-event social card, showing live availability.
 *
 * The number on the card is the *cached* availability summary, not the live
 * seat map — the same read the on-sale index uses. A social card is scraped by
 * crawlers, sometimes in bursts, and it is the last thing that should be
 * hitting the seat store. A count that is a minute old on a Slack unfurl is
 * exactly the trade `cacheLife('onsale')` exists to make.
 *
 * No web fonts: Satori needs font binaries at render time, and fetching them
 * per request turns a card into a network dependency that can fail. The brand
 * carries here through colour, rule work and layout instead.
 */

export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'
export const alt = 'Ticket availability at ' + VENUE_META.name

export default async function OpengraphImage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const event = await getEvent(slug)

  if (!event) {
    return new ImageResponse(
      (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#0E0D0C',
            color: '#EDE8E1',
            fontSize: 48,
            letterSpacing: '0.2em',
          }}
        >
          ONLINE TICKET BOOTH
        </div>
      ),
      size,
    )
  }

  const summary = await getAvailabilitySummary(slug)
  const pct = Math.round((summary.available / summary.capacity) * 100)
  const upcoming = event.status === 'upcoming'
  const returnsOnly = event.status === 'returns-only'

  const statusLine = upcoming
    ? 'NOT YET RELEASED'
    : returnsOnly
      ? summary.available + ' RETURNS RELEASED'
      : summary.available + ' OF ' + summary.capacity + ' SEATS REMAINING'

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          background: '#0E0D0C',
          color: '#EDE8E1',
          padding: '64px 72px',
          justifyContent: 'space-between',
        }}
      >
        {/* Masthead */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 20,
            letterSpacing: '0.3em',
            color: '#B9B1A6',
          }}
        >
          <span>ONLINE TICKET BOOTH</span>
          <span style={{ color: '#F0A03C', letterSpacing: '0.16em' }}>
            {upcoming ? 'SOON' : returnsOnly ? 'RETURNS' : 'ON SALE'}
          </span>
        </div>

        {/* Title block */}
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              fontSize: 26,
              letterSpacing: '0.22em',
              color: '#6B655D',
              marginBottom: 26,
            }}
          >
            {whenLabel(event.startsAt).toUpperCase()}
          </div>
          <div
            style={{
              fontSize: 82,
              lineHeight: 1.05,
              maxWidth: 980,
              letterSpacing: '-0.01em',
            }}
          >
            {event.title}
          </div>
          <div style={{ fontSize: 28, color: '#9A938A', marginTop: 24 }}>
            {event.billing}
          </div>
        </div>

        {/* Availability meter */}
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              marginBottom: 16,
            }}
          >
            <span style={{ fontSize: 24, letterSpacing: '0.14em', color: '#B9B1A6' }}>
              {statusLine}
            </span>
            <span style={{ fontSize: 24, color: '#6B655D', letterSpacing: '0.1em' }}>
              {VENUE_META.hall.toUpperCase()} · {VENUE_META.capacity} SEATS
            </span>
          </div>

          <div style={{ display: 'flex', width: '100%', height: 8, background: '#221F1C' }}>
            <div
              style={{
                width: (upcoming ? 0 : Math.max(pct, 1)) + '%',
                height: 8,
                background: returnsOnly ? 'rgba(240,160,60,0.55)' : '#F0A03C',
              }}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              marginTop: 14,
              fontSize: 20,
              color: '#4E4A44',
              letterSpacing: '0.1em',
            }}
          >
            <span>{upcoming ? 'ALL SEATS HELD BACK' : pct + '% AVAILABLE'}</span>
            <span>TIER 1–3 · €52 / €39 / €28</span>
          </div>
        </div>
      </div>
    ),
    size,
  )
}
