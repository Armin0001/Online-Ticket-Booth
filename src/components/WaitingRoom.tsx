'use client'

import { useEffect, useState } from 'react'
import { untilLabel } from '@/lib/format'

/**
 * The virtual waiting room.
 *
 * Polling, not SSE, and on purpose: the whole point of this page is that the
 * origin is under load. Thousands of parked tabs each holding an open streaming
 * connection is the opposite of relief. A cheap poll every five seconds, which
 * a CDN could serve if it had to, is the shape that survives an on-sale minute.
 *
 * The page cannot let itself in. It asks; the server decides, and admission
 * arrives as a signed cookie that `proxy.ts` verifies on the next request.
 */
export function WaitingRoom({
  slug,
  title,
  when,
  crowd,
}: {
  slug: string
  title: string
  when: string
  crowd: number
}) {
  const [position, setPosition] = useState<number | null>(null)
  const [waitMs, setWaitMs] = useState<number | null>(null)
  const [admitted, setAdmitted] = useState(false)

  useEffect(() => {
    let cancelled = false

    const poll = async () => {
      try {
        const response = await fetch(
          '/api/queue/admit?event=' + encodeURIComponent(slug),
          { cache: 'no-store' },
        )
        if (!response.ok || cancelled) return
        const data = (await response.json()) as {
          admitted: boolean
          position: number
          waitMs: number
        }
        if (cancelled) return

        setPosition(data.position)
        setWaitMs(data.waitMs)

        if (data.admitted) {
          setAdmitted(true)
          // A full navigation, so proxy.ts re-evaluates with the new cookie.
          window.location.assign('/events/' + slug)
        }
      } catch {
        // Offline or a blip: the next tick tries again.
      }
    }

    void poll()
    const timer = setInterval(poll, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [slug])

  // How far ahead of the crowd you are, not how far you have moved since
  // arriving. Basing it on movement means the ring reads 0% on the first poll,
  // which tells a waiting person nothing; this fills as the line shortens.
  const progress =
    position === null ? 0 : Math.max(0, Math.min(1, 1 - position / crowd))
  const angle = progress * 360
  const rad = (angle - 90) * (Math.PI / 180)
  const beadLeft = 120 + 114 * Math.cos(rad)
  const beadTop = 120 + 114 * Math.sin(rad)

  return (
    <div className="queue__body">
      <p className="queue__label">WAITING ROOM</p>
      <p className="queue__lede">{admitted ? 'Letting you in…' : "You're in line for"}</p>
      <h1 className="queue__title">{title}</h1>
      <p className="queue__when">{when.toUpperCase()}</p>

      <div
        className="dial"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={crowd}
        aria-valuenow={crowd - (position ?? crowd)}
        aria-valuetext={
          position === null
            ? 'Finding your place in line'
            : 'Position ' + position + ' of ' + crowd
        }
        aria-label="Queue progress"
      >
        <div
          className="dial__ring"
          style={{
            background:
              'conic-gradient(from 0deg, var(--ember) 0 ' +
              (progress * 100).toFixed(1) +
              '%, #1C1A17 ' +
              (progress * 100).toFixed(1) +
              '% 100%)',
          }}
        />
        <div className="dial__well" />
        <div className="dial__bead" style={{ left: beadLeft, top: beadTop }} />
        <div className="dial__face">
          <span className="dial__cap">POSITION</span>
          <span className="dial__value">
            {position === null ? '—' : position.toLocaleString('en-GB')}
          </span>
          <span className="dial__of">of {crowd.toLocaleString('en-GB')}</span>
        </div>
      </div>

      <p className="queue__eta">
        Estimated wait{' '}
        <strong>{waitMs === null ? '—' : untilLabel(waitMs) === 'now' ? 'moments' : untilLabel(waitMs)}</strong>
      </p>

      <p className="queue__note">
        Your place is held. Keep this tab open — closing it releases your position,
        and you&rsquo;d re-enter the queue at the back.
      </p>
    </div>
  )
}
