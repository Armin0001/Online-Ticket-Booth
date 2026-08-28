import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getEvent, getOrder, getVenue } from '@/lib/events'
import { readSessionId } from '@/lib/session'
import { getSeat, VENUE_META } from '@/lib/venue'
import { priceOf } from '@/lib/catalog'
import { euros, whenLabel } from '@/lib/format'

/**
 * Confirmation.
 *
 * The read here is the payoff for `updateTag` in the checkout action: this page
 * is loaded on the redirect out of payment, a few milliseconds after the order
 * was written, and it must not miss.
 */

export const metadata = {
  title: 'Your tickets',
}

export default function OrderPage({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>
}) {
  // An order id cannot be enumerated at build time, so `params` here is runtime
  // data. Awaiting it inside the boundary keeps the page chrome prerendered.
  return (
    <main className="done">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ fontSize: 13 }}>
          ONLINE TICKET BOOTH
        </Link>
        <nav className="topbar__nav">
          <Link href="/">On sale</Link>
        </nav>
      </header>

      <div className="done__body">
        <Suspense fallback={<TicketSkeleton />}>
          <Ticket params={params} />
        </Suspense>
      </div>

      <footer className="footbar">
        <span>a QR pass is on its way by email · sent after the response shipped</span>
        <span>
          {VENUE_META.domain} · box office {VENUE_META.phone}
        </span>
      </footer>
    </main>
  )
}

async function Ticket({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>
}) {
  const { slug, orderId } = await params

  const event = await getEvent(slug)
  if (!event) notFound()
  const venue = await getVenue()

  const eventTitle = event.title
  const when = whenLabel(event.startsAt)
  const hall = venue.hall

  const sessionId = await readSessionId()
  const order = sessionId ? await getOrder(orderId, sessionId) : null

  if (!order) {
    return (
      <div className="ticket">
        <div className="ticket__head">
          <p className="ticket__kicker">ORDER NOT FOUND</p>
          <h1 className="ticket__title">We cannot find that order</h1>
          <p className="ticket__when">{orderId.toUpperCase()}</p>
        </div>
        <div className="ticket__body">
          <p className="order__fine" style={{ flex: 1 }}>
            Orders are tied to the browser session that placed them. If you paid on
            another device, use the link in your confirmation email.
          </p>
        </div>
        <div className="ticket__foot">
          <Link href={`/events/${slug}`} style={{ color: 'var(--ember)' }}>
            Back to the seat map
          </Link>
        </div>
      </div>
    )
  }

  const seats = order.seatIds.map((id) => getSeat(id)).filter((s) => s !== undefined)

  return (
    <div className="ticket">
      <div className="ticket__head">
        <p className="ticket__kicker">CONFIRMED · {order.id}</p>
        <h1 className="ticket__title">{eventTitle}</h1>
        <p className="ticket__when">
          {when.toUpperCase()} · {hall.toUpperCase()}
        </p>
      </div>

      <div className="ticket__body">
        <div className="ticket__seats">
          {seats.map((seat) => (
            <div key={seat.id} className="summary__seat">
              <span className="order__chip" aria-hidden="true" />
              <span className="summary__seatid">
                {seat.id}{' '}
                <span className="dim">
                  · Row {seat.row} · {seat.section} · Tier {seat.tier}
                </span>
              </span>
              <span className="summary__price">{euros(priceOf(seat.tier).total)}</span>
            </div>
          ))}

          <div className="order__hr" />
          <div className="order__line">
            <dt>Face value</dt>
            <dd>{euros(order.faceCents)}</dd>
          </div>
          <div className="order__line">
            <dt>Service fee</dt>
            <dd>{euros(order.feeCents)}</dd>
          </div>
          <div className="order__total" style={{ marginTop: 6 }}>
            <dt>Paid</dt>
            <dd>{euros(order.totalCents)}</dd>
          </div>
        </div>

        <QrBlock value={order.id} />
      </div>

      <div className="ticket__foot">
        Sent to {order.email} · doors 45 min before curtain
        <br />
        No refunds within 48h of curtain. Bring the QR pass or this order number.
      </div>
    </div>
  )
}

/**
 * A deterministic block pattern standing in for a real QR code.
 *
 * Honest about what it is: a real pass would be a signed payload rendered by a
 * QR library. This keeps the page truthful without pretending to be scannable.
 */
function QrBlock({ value }: { value: string }) {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const cells = Array.from({ length: 64 }, (_, i) => {
    const bit = (Math.imul(hash ^ i, 2654435761) >>> 13) & 1
    return bit === 1
  })

  return (
    <div className="ticket__qr" aria-label={'Pass for order ' + value}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, 1fr)',
          gap: 2,
          width: '100%',
          height: '100%',
        }}
      >
        {cells.map((on, i) => (
          <span
            key={i}
            style={{
              background: on ? 'var(--text)' : 'transparent',
              borderRadius: 1,
            }}
          />
        ))}
      </div>
    </div>
  )
}

function TicketSkeleton() {
  return (
    <div className="ticket">
      <div className="ticket__head">
        <p className="ticket__kicker">CONFIRMING…</p>
        <h1 className="ticket__title">Your tickets</h1>
      </div>
      <div className="ticket__body">
        <div className="ticket__seats">
          <div
            style={{
              height: 60,
              background: '#1d1b18',
              animation: 'otb-shimmer 1.7s ease-in-out infinite',
            }}
          />
        </div>
      </div>
    </div>
  )
}
