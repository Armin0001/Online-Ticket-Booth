'use client'

import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useEffect, useRef, ViewTransition } from 'react'
import { getSeat } from '@/lib/venue'
import { HOLD_TTL_MS, priceOf } from '@/lib/catalog'
import { euros, mmss } from '@/lib/format'
import { useSeatMap, type ResolvedSeatState } from './SeatMapProvider'

/**
 * One seat, in detail.
 *
 * The same component serves two routes:
 *
 *  - `@modal/(.)seats/[seat]` - reached by clicking a seat. The map stays
 *    mounted underneath with its zoom, pan and stream intact.
 *  - `seats/[seat]` - the same URL opened cold: shared, bookmarked, or
 *    refreshed. No map to sit on top of, so it renders as a standalone page.
 *
 * `initialState` comes from the server on both routes. On the modal path the
 * client store almost always has fresher truth and wins; on a cold load it is
 * the only thing there is.
 */
export function SeatDetail({
  slug,
  seatId,
  eventTitle,
  when,
  initialState,
  variant,
}: {
  slug: string
  seatId: string
  eventTitle: string
  when: string
  initialState: ResolvedSeatState
  variant: 'modal' | 'page'
}) {
  const router = useRouter()
  const { stateOf, toggle, codes, mine } = useSeatMap()
  const closeRef = useRef<HTMLButtonElement>(null)

  const seat = getSeat(seatId)

  // Client state once it exists, server state until then.
  const live = codes === null ? initialState : stateOf(seatId)
  const held = mine.includes(seatId)

  const close = () => {
    if (variant === 'modal') router.back()
    else router.push(`/events/${slug}`)
  }

  // Escape closes the sheet, and focus starts inside it.
  useEffect(() => {
    if (variant !== 'modal') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        router.back()
      }
    }
    window.addEventListener('keydown', onKey)
    closeRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [variant, router])

  if (!seat) return null

  const price = priceOf(seat.tier)
  const unavailable = live === 'sold' || (live === 'held' && !held)

  const sheet = (
    <div
      className={'sheet' + (variant === 'page' ? ' sheet--page' : '')}
      role={variant === 'modal' ? 'dialog' : undefined}
      aria-modal={variant === 'modal' ? true : undefined}
      aria-labelledby="seat-detail-title"
      onClick={(event) => event.stopPropagation()}
    >
      <header className="sheet__head">
        <div>
          <div className="sheet__id">
            <span
              className="swatch"
              style={{
                background:
                  live === 'mine'
                    ? 'var(--mine)'
                    : live === 'sold'
                      ? 'var(--hatch)'
                      : seat.tier === 1
                        ? 'var(--ember)'
                        : seat.tier === 2
                          ? 'var(--ember-mid)'
                          : 'var(--ember-dim)',
              }}
              aria-hidden="true"
            />
            <h2 className="sheet__title" id="seat-detail-title">
              Seat {seat.id}
            </h2>
          </div>
          <p className="sheet__meta">
            ROW {seat.row} · {seat.section.toUpperCase()} · TIER {seat.tier}
          </p>
        </div>
        <button
          ref={closeRef}
          type="button"
          className="sheet__close"
          onClick={close}
          aria-label="Close seat details"
        >
          ×
        </button>
      </header>

      <div className="sightline">
        <span className="sightline__cap">
          VIEW FROM THIS SEAT · {eventTitle.toUpperCase()}
        </span>
        <span className="sightline__dist">{seat.distanceToStage} m TO STAGE</span>
      </div>

      <div className="sheet__body">
        {unavailable ? (
          <p className="sheet__unavailable" role="alert">
            {live === 'sold'
              ? 'This seat has been sold.'
              : 'Another buyer is holding this seat. It comes back automatically if they do not finish.'}
          </p>
        ) : null}

        <div className="sheet__line">
          <span>Face value</span>
          <span>{euros(price.face)}</span>
        </div>
        <div className="sheet__line">
          <span>
            Booking fee <span style={{ color: 'var(--text-5)' }}>per seat</span>
          </span>
          <span>{euros(price.fee)}</span>
        </div>

        <div className="sheet__hr" />

        <dl className="sheet__total">
          <dt>Total for this seat</dt>
          <dd>{euros(price.total)}</dd>
        </dl>

        <div className="sheet__actions">
          {unavailable ? (
            <button
              type="button"
              className="btn btn--primary"
              style={{ flex: 1 }}
              onClick={close}
            >
              Choose another seat
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--primary"
              style={{ flex: 1 }}
              onClick={() => {
                toggle(seat.id)
                close()
              }}
            >
              {held ? 'Release this seat' : 'Hold this seat'}
            </button>
          )}
          {variant === 'modal' ? (
            <button
              type="button"
              className="btn btn--ghost"
              style={{ width: 150 }}
              onClick={close}
            >
              Back to map
            </button>
          ) : (
            <Link className="btn btn--ghost" style={{ width: 150 }} href={`/events/${slug}`}>
              Back to map
            </Link>
          )}
        </div>

        <p className="sheet__fine">
          Held for {mmss(HOLD_TTL_MS)} · released automatically · {when}
          {seat.aisleDistance === 0 ? ' · on the aisle' : ''}
        </p>
      </div>
    </div>
  )

  if (variant === 'page') return sheet

  return (
    <ViewTransition name="seat-sheet">
      <div
        className="scrim"
        onClick={close}
        role="presentation"
      >
        {sheet}
      </div>
    </ViewTransition>
  )
}
