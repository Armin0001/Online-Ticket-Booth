'use client'

import Link from 'next/link'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ROW_LABELS,
  SEAT_SIZE,
  SEATS,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  type Seat,
} from '@/lib/venue'
import { priceOf } from '@/lib/catalog'
import { euros } from '@/lib/format'
import { useSeatMap, type ResolvedSeatState } from './SeatMapProvider'

/**
 * The seat plan.
 *
 * Geometry comes from `@/lib/venue`, the same pure module the server used to
 * render the shell, so hydration matches without a single seat coordinate
 * crossing the wire. What the server actually streams is the 412-character
 * availability string and nothing else.
 */

const SECTION_LABELS = [
  { text: 'ORCHESTRA', left: 518, top: 140, width: undefined as number | undefined },
  { text: 'MEZZANINE', left: 0, top: 368, width: STAGE_WIDTH },
  { text: 'BALCONY', left: 0, top: 503, width: STAGE_WIDTH },
]

const MIN_ZOOM = 0.6
const MAX_ZOOM = 3.2

function seatClass(state: ResolvedSeatState | 'loading', seat: Seat, flashing: boolean) {
  if (state === 'loading') return 'seat seat--skeleton'
  if (flashing) return 'seat seat--conflict'
  if (state === 'mine') return 'seat seat--mine'
  if (state === 'sold') return 'seat seat--sold'
  if (state === 'held') return 'seat seat--held'
  return 'seat seat--available seat--t' + seat.tier
}

function describe(seat: Seat, state: ResolvedSeatState | 'loading'): string {
  const price = euros(priceOf(seat.tier).total)
  const where = 'Row ' + seat.row + ' seat ' + seat.num + ', ' + seat.section
  if (state === 'mine') return where + ', held by you, ' + price + '. Select to release.'
  if (state === 'sold') return where + ', sold.'
  if (state === 'held') return where + ', held by another buyer.'
  if (state === 'loading') return where + ', loading.'
  return where + ', tier ' + seat.tier + ', ' + price + '. Available.'
}

export function SeatPlan({
  slug,
  tooltips = true,
}: {
  slug: string
  tooltips?: boolean
}) {
  const { stateOf, toggle, conflicts, codes } = useSeatMap()
  const frameRef = useRef<HTMLDivElement>(null)

  const [frame, setFrame] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [hovered, setHovered] = useState<string | null>(null)
  const [focusIndex, setFocusIndex] = useState(0)

  const loading = codes === null

  // ------------------------------------------------------------------ layout

  useLayoutEffect(() => {
    const element = frameRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setFrame({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The scale at which the whole hall just fits the frame, with a little air.
  const fit = useMemo(() => {
    if (frame.width === 0 || frame.height === 0) return 1
    return Math.min(
      (frame.width - 40) / STAGE_WIDTH,
      (frame.height - 40) / STAGE_HEIGHT,
    )
  }, [frame])

  const scale = fit * zoom
  const offsetX = (frame.width - STAGE_WIDTH * scale) / 2 + pan.x
  const offsetY = (frame.height - STAGE_HEIGHT * scale) / 2 + pan.y

  // ----------------------------------------------------------- zoom and pan

  const clampZoom = (next: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))

  const onWheel = useCallback((event: React.WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    setZoom((z) => clampZoom(z * (event.deltaY > 0 ? 0.92 : 1.08)))
  }, [])

  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)

  const onPointerDown = (event: React.PointerEvent) => {
    // Only start a drag on empty space, so a seat press still registers.
    if ((event.target as HTMLElement).closest('.seat')) return
    drag.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: React.PointerEvent) => {
    const start = drag.current
    if (!start) return
    setPan({
      x: start.panX + (event.clientX - start.x),
      y: start.panY + (event.clientY - start.y),
    })
  }

  const onPointerUp = () => {
    drag.current = null
  }

  // ------------------------------------------------- keyboard: roving tabindex

  const focusable = useMemo(
    () => SEATS.filter((seat) => stateOf(seat.id) === 'mine' || stateOf(seat.id) === 'available'),
    [stateOf],
  )

  useEffect(() => {
    if (focusIndex >= focusable.length) setFocusIndex(0)
  }, [focusable.length, focusIndex])

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step =
      event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowLeft'
          ? -1
          : event.key === 'ArrowDown'
            ? 12
            : event.key === 'ArrowUp'
              ? -12
              : 0
    if (step === 0) return
    event.preventDefault()
    const next = Math.min(focusable.length - 1, Math.max(0, focusIndex + step))
    setFocusIndex(next)
    const seat = focusable[next]
    if (seat) {
      const node = frameRef.current?.querySelector<HTMLElement>('[data-seat="' + seat.id + '"]')
      node?.focus()
    }
  }

  // ---------------------------------------------------------------- tooltip

  const hoveredSeat = hovered ? SEATS.find((s) => s.id === hovered) : null
  const tip = useMemo(() => {
    if (!hoveredSeat || !tooltips) return null
    const x = hoveredSeat.x * scale + offsetX
    const y = hoveredSeat.y * scale + offsetY
    return {
      seat: hoveredSeat,
      // Prefer up-and-right; flip when that would leave the frame.
      left: Math.min(Math.max(8, x + 26), Math.max(8, frame.width - 194)),
      top: y - 148 < 8 ? y + 22 : y - 148,
      lineTop: y - 48,
      lineLeft: x,
      flipped: y - 148 < 8,
    }
  }, [hoveredSeat, tooltips, scale, offsetX, offsetY, frame.width])

  return (
    <div
      ref={frameRef}
      className="plan"
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      role="group"
      aria-label={
        loading ? 'Seat map, loading availability' : 'Seat map, choose your seats'
      }
    >
      <div
        className="plan__layer"
        style={{
          width: STAGE_WIDTH,
          height: STAGE_HEIGHT,
          transform:
            'translate(' + offsetX + 'px,' + offsetY + 'px) scale(' + scale + ')',
        }}
      >
        <div className="plan__proscenium" />
        <div className="plan__stagelabel">STAGE</div>

        {SECTION_LABELS.map((label) => (
          <div
            key={label.text}
            className="plan__section"
            style={{
              left: label.left,
              top: label.top,
              width: label.width,
              textAlign: label.width ? 'center' : undefined,
            }}
          >
            {label.text}
          </div>
        ))}

        {ROW_LABELS.map((label) => (
          <div
            key={label.row}
            className={
              'plan__rowlabel' + (loading ? ' plan__rowlabel--skeleton' : '')
            }
            style={{
              left: (label.x - 16).toFixed(2) + 'px',
              top: (label.y - 6).toFixed(2) + 'px',
            }}
            aria-hidden="true"
          >
            {label.row}
          </div>
        ))}

        {SEATS.map((seat) => {
          const state = stateOf(seat.id)
          const flashing = conflicts.has(seat.id)
          const className = seatClass(state, seat, flashing)
          // Fixed-precision strings, not raw numbers.
          //
          // React would serialise `left: 204.08063464558234` faithfully, but the
          // browser's CSSOM normalises it to `204.081px` when it parses the
          // attribute - so hydration compares its own value against a rounded
          // one and reports a mismatch on all 412 seats. Rounding here makes
          // the server and client strings byte-identical. The original design
          // generator rounded for the same reason.
          const style = {
            left: (seat.x - SEAT_SIZE / 2).toFixed(2) + 'px',
            top: (seat.y - SEAT_SIZE / 2).toFixed(2) + 'px',
            transform: 'rotate(' + seat.rot.toFixed(2) + 'deg)',
            animationDelay: loading ? (seat.rowIndex * 0.055).toFixed(2) + 's' : undefined,
          }
          const focusRank = focusable.findIndex((s) => s.id === seat.id)
          const tabIndex = focusRank === focusIndex ? 0 : -1

          if (state === 'loading' || state === 'sold' || state === 'held') {
            return (
              <div
                key={seat.id}
                className={className}
                style={style}
                data-seat={seat.id}
                aria-hidden={state === 'loading' ? 'true' : undefined}
                title={state === 'loading' ? undefined : describe(seat, state)}
              />
            )
          }

          if (state === 'mine') {
            return (
              <button
                key={seat.id}
                type="button"
                className={className}
                style={style}
                data-seat={seat.id}
                tabIndex={tabIndex}
                aria-label={describe(seat, state)}
                onClick={() => toggle(seat.id)}
                onMouseEnter={() => setHovered(seat.id)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(seat.id)}
                onBlur={() => setHovered(null)}
              />
            )
          }

          // Available: a real link, so it can be opened in a new tab and
          // shared, and so a soft navigation gets intercepted into the modal.
          //
          // Deliberately no per-seat `view-transition-name`: naming all 412
          // would make the browser snapshot 412 layers on every navigation, and
          // the map stays mounted under the sheet anyway, so there is no
          // element for a shared-element morph to travel to.
          return (
            <Link
              key={seat.id}
              href={`/events/${slug}/seats/${seat.id}`}
              className={className}
              style={style}
              data-seat={seat.id}
              tabIndex={tabIndex}
              aria-label={describe(seat, state)}
              onMouseEnter={() => setHovered(seat.id)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(seat.id)}
              onBlur={() => setHovered(null)}
              scroll={false}
            />
          )
        })}
      </div>

      {loading ? (
        <div className="plan__streaming">
          <span className="livechip__dot" />
          <span>streaming · seat grid</span>
        </div>
      ) : null}

      {tip ? (
        <>
          {!tip.flipped ? (
            <div
              style={{
                position: 'absolute',
                left: tip.lineLeft,
                top: tip.lineTop,
                width: 1,
                height: 40,
                background:
                  'linear-gradient(rgba(86,198,214,0),rgba(86,198,214,.65))',
                pointerEvents: 'none',
              }}
            />
          ) : null}
          <div className="tip" style={{ left: tip.left, top: tip.top }} role="status">
            <div className="tip__head">
              <span className="tip__seat">{tip.seat.id}</span>
              <span className="tip__price">{euros(priceOf(tip.seat.tier).total)}</span>
            </div>
            <p className="tip__meta">
              Row {tip.seat.row} · Seat {tip.seat.num}
              <br />
              {tip.seat.section} · Tier {tip.seat.tier}
            </p>
            <div className="tip__foot">
              incl. {euros(priceOf(tip.seat.tier).fee)} fee · aisle +{tip.seat.aisleDistance}
            </div>
          </div>
        </>
      ) : null}

      <ZoomControls zoom={zoom} onZoom={(next) => setZoom(clampZoom(next))} />
    </div>
  )
}

function ZoomControls({
  zoom,
  onZoom,
}: {
  zoom: number
  onZoom: (next: number) => void
}) {
  return (
    <div className="zoom">
      <span className="zoom__level">{Math.round(zoom * 100)}%</span>
      <button
        type="button"
        className="zoom__btn"
        onClick={() => onZoom(zoom * 0.85)}
        aria-label="Zoom out"
      >
        −
      </button>
      <button
        type="button"
        className="zoom__btn"
        onClick={() => onZoom(zoom * 1.18)}
        aria-label="Zoom in"
      >
        +
      </button>
    </div>
  )
}
