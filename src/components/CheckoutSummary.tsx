'use client'

import Link from 'next/link'
import { ViewTransition } from 'react'
import { useNow } from './useNow'
import { getSeat } from '@/lib/venue'
import { HOLD_TTL_MS, priceOf } from '@/lib/catalog'
import { euros, mmss } from '@/lib/format'
import { useSeatMap } from './SeatMapProvider'

/**
 * The order rail on the checkout page.
 *
 * Shares its `view-transition-name` with the order panel on the map, so
 * navigating from one to the other morphs the same block of numbers into place
 * instead of replacing it. The map unmounts on that navigation, which is what
 * makes it a genuine shared-element transition rather than two elements
 * fighting over one name.
 */
export function CheckoutSummary({
  slug,
  title,
  when,
  orderRef,
}: {
  slug: string
  title: string
  when: string
  orderRef: string
}) {
  const { mine, expiresAt } = useSeatMap()

  const seats = mine.map((id) => getSeat(id)).filter((s) => s !== undefined)
  const faceCents = seats.reduce((sum, seat) => sum + priceOf(seat.tier).face, 0)
  const feeCents = seats.reduce((sum, seat) => sum + priceOf(seat.tier).fee, 0)

  return (
    <aside className="checkout__aside">
      <ViewTransition name="order-summary" update="none">
        <div className="summary">
          <h2 className="summary__title">{title}</h2>
          <p className="summary__when">{when.toUpperCase()}</p>

          <div className="summary__hr" />

          {seats.length === 0 ? (
            <p className="order__fine">
              No seats held.{' '}
              <Link href={`/events/${slug}`} style={{ color: 'var(--ember)' }}>
                Back to the map
              </Link>
            </p>
          ) : (
            <ul className="summary__seats">
              {seats.map((seat) => (
                <li key={seat.id} className="summary__seat">
                  <span className="order__chip" aria-hidden="true" />
                  <span className="summary__seatid">
                    {seat.id}{' '}
                    <span className="dim">
                      · Row {seat.row} · {seat.section} · Tier {seat.tier}
                    </span>
                  </span>
                  <span className="summary__price">{euros(priceOf(seat.tier).total)}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="summary__hr" />

          <dl className="summary__totals">
            <div className="order__line">
              <dt>
                Face value{' '}
                {seats.length > 0 ? (
                  <span className="dim">
                    {seats.length} × {euros(faceCents / seats.length)}
                  </span>
                ) : null}
              </dt>
              <dd>{euros(faceCents)}</dd>
            </div>
            <div className="order__line">
              <dt>
                Service fee{' '}
                {seats.length > 0 ? (
                  <span className="dim">
                    {seats.length} × {euros(feeCents / seats.length)}
                  </span>
                ) : null}
              </dt>
              <dd>{euros(feeCents)}</dd>
            </div>
            <div className="order__hr" />
            <div className="order__total summary__total">
              <dt>Total</dt>
              <dd>{euros(faceCents + feeCents)}</dd>
            </div>
          </dl>
        </div>
      </ViewTransition>

      <ExpiryPanel expiresAt={expiresAt} seatIds={mine} />

      <p className="order__fine">
        order {orderRef}
        <br />
        seat lock renews once, on payment start
      </p>
    </aside>
  )
}

/**
 * The expiring-hold panel.
 *
 * Deliberately loud below a minute: this is the one piece of state on the page
 * whose lapse costs the buyer their seats, and it is the reason the checkout
 * page subscribes to the same hold the map does rather than trusting a value
 * captured when the page loaded.
 */
function ExpiryPanel({
  expiresAt,
  seatIds,
}: {
  expiresAt: number | null
  seatIds: string[]
}) {
  const now = useNow(250, expiresAt !== null)

  if (!expiresAt || seatIds.length === 0 || now === 0) return null

  const remaining = Math.max(0, expiresAt - now)
  const urgent = remaining < 60_000
  const pct = Math.max(0, Math.min(100, (remaining / HOLD_TTL_MS) * 100))
  const releaseAt = new Date(expiresAt).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Paris',
  })

  return (
    <div
      className={'hold' + (urgent ? ' hold--urgent' : '')}
      role="timer"
      aria-live={urgent ? 'assertive' : 'off'}
    >
      <div className="hold__head">
        <span className="hold__cap">HOLD EXPIRES IN</span>
        <span className="hold__value">{mmss(remaining)}</span>
      </div>
      <div className="hold__track">
        <div className="hold__fill" style={{ width: pct + '%' }} />
      </div>
      <p className="hold__note" style={{ color: urgent ? undefined : 'var(--text-4)' }}>
        {seatIds.join(' and ')} release automatically at {releaseAt}. Finish payment to
        keep them.
      </p>
    </div>
  )
}
