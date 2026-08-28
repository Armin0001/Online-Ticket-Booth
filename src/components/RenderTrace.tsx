'use client'

import { useEffect, useState } from 'react'
import type { RenderTrace as ServerTrace } from '@/lib/trace'

/**
 * The render trace overlay.
 *
 * Every number here is measured, not asserted. The point of the panel is to
 * make the architecture checkable by a stranger in ten seconds, which it only
 * does if a sceptical stranger can trust it:
 *
 *  - TTFB, first paint and hydration come from the Performance timeline.
 *  - The seat-grid arrival is a `performance.mark` set by `HydrateSeats` at the
 *    moment the streamed payload reaches client state.
 *  - HIT and MISS come from the server: a `use cache` body only executes on a
 *    miss, so `lib/trace.ts` counts executions rather than guessing from timing.
 *
 * Toggle with Alt+Shift+R, or the pill in the corner. The choice is remembered
 * per browser.
 */

type ClientTiming = {
  ttfb: number | null
  paint: number | null
  seats: number | null
  hydrated: number | null
}

const STORAGE_KEY = 'otb:render-trace'

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on'
  } catch {
    // Private mode, blocked storage, thumbnailing - all fine, just default off.
    return false
  }
}

export function RenderTrace({ trace }: { trace: ServerTrace }) {
  const [open, setOpen] = useState(false)
  const [timing, setTiming] = useState<ClientTiming>({
    ttfb: null,
    paint: null,
    seats: null,
    hydrated: null,
  })

  useEffect(() => {
    setOpen(readStored())
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === 'KeyR') {
        event.preventDefault()
        setOpen((was) => {
          const next = !was
          try {
            localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off')
          } catch {
            // Not worth failing the toggle over.
          }
          return next
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Sample the timeline once this component is running, which by definition is
  // after hydration of everything above it.
  useEffect(() => {
    const sample = () => {
      const nav = performance.getEntriesByType('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined
      const fcp = performance
        .getEntriesByType('paint')
        .find((entry) => entry.name === 'first-contentful-paint')
      const seatMark = performance.getEntriesByName('otb:seats-streamed')[0]

      setTiming({
        ttfb: nav ? Math.round(nav.responseStart - nav.startTime) : null,
        paint: fcp ? Math.round(fcp.startTime) : null,
        seats: seatMark ? Math.round(seatMark.startTime) : null,
        hydrated: Math.round(performance.now()),
      })
    }

    sample()

    // The seat-grid mark is set by HydrateSeats, which may mount after this
    // component on a cold load. Poll briefly rather than sampling once and
    // reporting "streaming" forever - an overlay that goes stale is worse than
    // no overlay, because it is the thing people are using to check the claims.
    let attempts = 0
    const timer = setInterval(() => {
      attempts++
      sample()
      if (attempts >= 12 || performance.getEntriesByName('otb:seats-streamed').length > 0) {
        clearInterval(timer)
      }
    }, 250)

    return () => clearInterval(timer)
  }, [])

  if (!open) {
    return (
      <button
        type="button"
        className="trace__toggle"
        onClick={() => {
          setOpen(true)
          try {
            localStorage.setItem(STORAGE_KEY, 'on')
          } catch {
            // ignore
          }
        }}
      >
        <span className="trace__led" aria-hidden="true" />
        RENDER TRACE
      </button>
    )
  }

  const paint = timing.paint ?? 0
  const seats = timing.seats ?? paint
  const hydrated = Math.max(timing.hydrated ?? seats, seats)
  const total = Math.max(hydrated, 1)

  const pct = (value: number) => Math.max(1, (value / total) * 100)

  return (
    <section className="trace" aria-label="Render trace">
      <header className="trace__head">
        <div className="trace__title">
          <span className="trace__led" aria-hidden="true" />
          RENDER TRACE
        </div>
        <div className="trace__keys">
          <span>⌥⇧R</span>
          <button
            type="button"
            className="trace__close"
            onClick={() => {
              setOpen(false)
              try {
                localStorage.setItem(STORAGE_KEY, 'off')
              } catch {
                // ignore
              }
            }}
            aria-label="Close render trace"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="trace__section">
        <div className="trace__bar">
          <div
            className="trace__seg trace__seg--shell"
            style={{ width: pct(paint) + '%' }}
            title="Prerendered shell"
          />
          <div
            className="trace__seg trace__seg--stream"
            style={{ width: pct(seats - paint) + '%' }}
            title="Seat grid streamed"
          />
          <div
            className="trace__seg trace__seg--hydrate"
            style={{ width: pct(hydrated - seats) + '%' }}
            title="Hydration"
          />
        </div>
        <div className="trace__scale">
          <span>0ms</span>
          <span>{seats}ms</span>
          <span>{hydrated}ms</span>
        </div>

        <div className="trace__rows">
          <div className="trace__row">
            <span>
              <span style={{ color: '#5b6a6e' }}>■</span> Shell{' '}
              <span className="muted">prerendered</span>
            </span>
            <span>{paint}ms</span>
          </div>
          <div className="trace__row">
            <span>
              <span style={{ color: 'var(--ember)' }}>■</span> Seat grid{' '}
              <span className="muted">
                {timing.seats === null ? 'streaming' : 'streamed'}
              </span>
            </span>
            <span>{timing.seats === null ? '—' : seats + 'ms'}</span>
          </div>
          <div className="trace__row">
            <span>
              <span style={{ color: '#2aa5b8' }}>■</span> Hydration complete
            </span>
            <span>{hydrated}ms</span>
          </div>
        </div>
      </div>

      <div className="trace__section">
        <div className="trace__cap">CACHE TAGS</div>
        <div className="trace__rows">
          {trace.entries.map((entry, i) => (
            <div className="trace__row" key={entry.tag + i}>
              <span>{entry.tag}</span>
              <span>
                {entry.kind === 'uncached' ? (
                  <span className="trace__uncached">UNCACHED</span>
                ) : entry.hit ? (
                  <span className="trace__hit">HIT</span>
                ) : (
                  <span className="trace__miss">MISS</span>
                )}{' '}
                <span className="trace__ms">{entry.ms}ms</span>
              </span>
            </div>
          ))}
          {trace.entries.length === 0 ? (
            <div className="trace__row">
              <span className="muted">no reads recorded on this render</span>
            </div>
          ) : null}
        </div>
      </div>

      <footer className="trace__foot">
        <span>
          TTFB <strong>{timing.ttfb === null ? '—' : timing.ttfb + 'ms'}</strong>
        </span>
        <span>{trace.region}</span>
        <span>{trace.driver}</span>
        <span>{trace.build}</span>
      </footer>
    </section>
  )
}
