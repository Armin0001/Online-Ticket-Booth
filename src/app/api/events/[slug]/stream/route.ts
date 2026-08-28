import { cookies } from 'next/headers'
import { getStore } from '@/lib/store'
import { SESSION_COOKIE } from '@/lib/session'
import { SEAT_IDS } from '@/lib/venue'
import { decodeState, type SeatChange } from '@/lib/store/types'

/**
 * Server-Sent Events: the live seat feed.
 *
 * SSE rather than WebSockets because the traffic is one-directional. Every seat
 * mutation already goes through a Server Action; nothing needs to travel
 * upstream on this channel, and SSE gets automatic reconnection, plain HTTP
 * semantics and no second protocol to operate.
 *
 * ## Two things worth noticing
 *
 * **The stream is per-session.** Each subscriber is told which of the changed
 * seats are *theirs*, which is what lets one tab paint a seat cyan while every
 * other tab paints the same seat grey. That ownership is computed here from the
 * `origin` on each event, so no session id is ever broadcast to anyone else.
 *
 * **There is a resync backstop.** Holds lapse by TTL, and a TTL expiring is not
 * an event anybody publishes - the memory driver's sweeper notices, but Redis
 * simply lets the key vanish. So every ten seconds this route re-snapshots,
 * diffs against what it last sent, and emits the difference. Under the memory
 * driver that is almost always a no-op; under Redis it is what makes an expired
 * hold show up as a seat going live again.
 */

const RESYNC_MS = 10_000
const KEEPALIVE_MS = 25_000

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const sessionId = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
  const store = await getStore()

  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const mine = new Set<string>()
      let lastCodes = ''
      let lastVersion = 0

      const send = (event: string, data: unknown) => {
        if (closed) return
        try {
          controller.enqueue(
            encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'),
          )
        } catch {
          closed = true
        }
      }

      const emit = (version: number, changes: SeatChange[]) => {
        if (changes.length === 0) return
        send('seats', { version, changes, mine: [...mine] })
      }

      // --- opening frame: the current truth, so a reconnect self-heals ---
      const snapshot = await store.snapshot(slug)
      const hold = sessionId ? await store.myHold(slug, sessionId) : null
      for (const seatId of hold?.seatIds ?? []) mine.add(seatId)
      lastCodes = snapshot.codes
      lastVersion = snapshot.version

      send('seats', {
        version: snapshot.version,
        changes: SEAT_IDS.map((seat, i) => ({
          seat,
          state: decodeState(snapshot.codes[i] ?? 'a'),
        })),
        mine: [...mine],
      })

      // --- live mutations ---
      const unsubscribe = store.subscribe(slug, (event) => {
        // Track this subscriber's own seats locally rather than asking the
        // store on every frame - one round trip per event per open tab would
        // be the most expensive thing in the system during an on-sale minute.
        for (const change of event.changes) {
          if (change.state === 'held' && event.origin === sessionId) {
            mine.add(change.seat)
          } else {
            mine.delete(change.seat)
          }
        }
        lastVersion = Math.max(lastVersion, event.version)
        for (const change of event.changes) {
          const i = SEAT_IDS.indexOf(change.seat)
          if (i >= 0) {
            const code = change.state === 'sold' ? 's' : change.state === 'held' ? 'h' : 'a'
            lastCodes = lastCodes.slice(0, i) + code + lastCodes.slice(i + 1)
          }
        }
        emit(event.version, event.changes)
      })

      // --- backstop: catch anything that expired rather than was published ---
      const resync = setInterval(async () => {
        if (closed) return
        try {
          const fresh = await store.snapshot(slug)
          const changes: SeatChange[] = []
          for (let i = 0; i < SEAT_IDS.length; i++) {
            if (fresh.codes[i] !== lastCodes[i]) {
              const seat = SEAT_IDS[i]!
              const state = decodeState(fresh.codes[i] ?? 'a')
              changes.push({ seat, state })
              if (state !== 'held') mine.delete(seat)
            }
          }
          lastCodes = fresh.codes
          if (changes.length > 0) {
            lastVersion = Math.max(lastVersion + 1, fresh.version)
            emit(lastVersion, changes)
          }
        } catch {
          // A failed resync is not fatal; the next one will catch up.
        }
      }, RESYNC_MS)

      // --- keep proxies from closing an idle connection ---
      const keepalive = setInterval(() => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'))
        } catch {
          closed = true
        }
      }, KEEPALIVE_MS)

      const cleanup = () => {
        if (closed) return
        closed = true
        clearInterval(resync)
        clearInterval(keepalive)
        unsubscribe()
        try {
          controller.close()
        } catch {
          // Already closed by the client going away.
        }
      }

      request.signal.addEventListener('abort', cleanup)
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Nginx and some CDNs buffer by default, which would defeat the point.
      'X-Accel-Buffering': 'no',
    },
  })
}
