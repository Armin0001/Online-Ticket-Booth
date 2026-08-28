'use client'

import Link from 'next/link'
import { ViewTransition } from 'react'
import { useNow } from './useNow'
import { getSeat } from '@/lib/venue'
import { HOLD_TTL_MS, MAX_SEATS_PER_ORDER, priceOf } from '@/lib/catalog'
import { euros, mmss } from '@/lib/format'
import { useSeatMap } from './SeatMapProvider'

/**
 * The order rail. Reads entirely from client state, so it reflects an
 * optimistic selection on the same frame as the click that made it.
 */
export function OrderPanel({ slug }: { slug: string }) {
  const { mine, mineSet, expiresAt, error, clear, release, dismiss, codes } =
    useSeatMap()

  const loading = codes === null

  // How many seats other buyers are sitting on right now. Derived from the
  // availability string the client already has, minus our own.
  const heldByOthers = (() => {
    if (codes === null) return null
    let held = 0
    for (const code of codes) if (code === 'h') held++
    return Math.max(0, held - mineSet.size)
  })()
  const seats = mine.map((id) => getSeat(id)).filter((s) => s !== undefined)

  const faceCents = seats.reduce((sum, seat) => sum + priceOf(seat.tier).face, 0)
  const feeCents = seats.reduce((sum, seat) => sum + priceOf(seat.tier).fee, 0)
  const totalCents = faceCents + feeCents

  return (
    // Shares its name with the checkout summary, so the totals morph across
    // the navigation instead of being torn down and rebuilt. The map unmounts
    // on that transition, so only one element ever claims the name.
    //
    // `update="none"` matters: without it every seat click animates this whole
    // rail, and because the streamed availability arrives inside a transition
    // you briefly see the old and new rail cross-faded on top of each other.
    // The morph is wanted across routes, never within one.
    <ViewTransition name="order-summary" update="none">
      <aside className="order" aria-label="Your order">
      <div className="order__head">
        <h2 className="order__cap">YOUR ORDER</h2>
        {!loading && seats.length > 0 ? (
          <span className="order__count">
            {seats.length} of {MAX_SEATS_PER_ORDER} seats
          </span>
        ) : null}
      </div>

      {error ? (
        <p className="order__error" role="alert" onClick={dismiss}>
          {error}
        </p>
      ) : null}

      {seats.length === 0 ? (
        <div className="order__empty">
          <p>No seats selected</p>
          <small>
            {loading ? (
              <>Waiting for seat availability…</>
            ) : (
              <>
                Pick up to {MAX_SEATS_PER_ORDER} seats on the map.
                <br />
                Adjacent seats stay together.
              </>
            )}
          </small>
        </div>
      ) : (
        <ul className="order__list">
          {seats.map((seat) => (
            <li key={seat.id} className="order__seat">
              <span className="order__chip" aria-hidden="true" />
              <span className="order__seatmain">
                <span className="order__seatid">{seat.id}</span>
                <span className="order__seatmeta">
                  Row {seat.row} · {seat.section} · Tier {seat.tier}
                </span>
              </span>
              <span className="order__seatprice">{euros(priceOf(seat.tier).total)}</span>
              <button
                type="button"
                className="order__remove"
                onClick={() => release(seat.id)}
                aria-label={'Release seat ' + seat.id}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <dl className="order__totals">
        <div className="order__line">
          <dt>
            Face value{' '}
            {seats.length > 0 ? (
              <span className="dim">
                {seats.length} × {euros(faceCents / seats.length)}
              </span>
            ) : null}
          </dt>
          <dd>{seats.length > 0 ? euros(faceCents) : '—'}</dd>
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
          <dd>{seats.length > 0 ? euros(feeCents) : '—'}</dd>
        </div>
        <div className="order__hr" />
        <div className="order__total">
          <dt>Subtotal</dt>
          <dd style={{ color: seats.length > 0 ? undefined : 'var(--text-6)' }}>
            {euros(totalCents)}
          </dd>
        </div>
      </dl>

      <HoldTimer expiresAt={expiresAt} />

      {seats.length > 0 ? (
        <>
          <Link className="btn btn--primary btn--block" href={`/events/${slug}/checkout`}>
            Continue to checkout
          </Link>
          <button type="button" className="btn btn--ghost btn--sm" onClick={clear}>
            Clear selection
          </button>
        </>
      ) : (
        <button type="button" className="btn btn--waiting btn--block" disabled>
          Hold seats
        </button>
      )}

      <p className="order__fine">
        {loading ? (
          'Waiting for seat availability…'
        ) : (
          <>
            Seats release automatically when the hold expires.
            {heldByOthers !== null ? (
              <> {heldByOthers} seats are currently held by other buyers.</>
            ) : null}
          </>
        )}
      </p>
      <div className="order__grow" />
      </aside>
    </ViewTransition>
  )
}

/**
 * The hold countdown.
 *
 * Ticks from a server-supplied absolute expiry rather than counting down a
 * duration, so a slow tab or a backgrounded one cannot drift away from what the
 * server believes. When it reaches zero the seats are already gone server-side;
 * this is a display of that fact, not the thing that causes it.
 */
function HoldTimer({ expiresAt }: { expiresAt: number | null }) {
  const now = useNow(250, expiresAt !== null)

  // `now === 0` means the clock has not reached the client yet: render the
  // resting state rather than a number computed at build time.
  if (!expiresAt || now === 0) {
    return (
      <div className="hold hold--idle">
        <div className="hold__cap">HOLD EXPIRES IN</div>
        <div className="hold__value">{mmss(HOLD_TTL_MS)}</div>
      </div>
    )
  }

  const remaining = Math.max(0, expiresAt - now)
  const urgent = remaining < 60_000
  const pct = Math.max(0, Math.min(100, (remaining / HOLD_TTL_MS) * 100))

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
      {urgent ? (
        <p className="hold__note">
          Your seats release automatically when this reaches zero. Finish payment to
          keep them.
        </p>
      ) : null}
    </div>
  )
}
