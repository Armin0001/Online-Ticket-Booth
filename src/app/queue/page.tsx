import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getEvent, getVenue } from '@/lib/events'
import { CROWD_SIZE } from '@/lib/queue'
import { whenLabel } from '@/lib/format'
import { WaitingRoom } from '@/components/WaitingRoom'

/**
 * The waiting room.
 *
 * Nobody navigates here. `proxy.ts` *rewrites* to this route when a request for
 * a gated event arrives without a valid admission token, which means the
 * address bar still reads `/events/nils-frahm-solo-piano` throughout - the
 * visitor is queueing for the URL they asked for, and when they are let in the
 * same URL simply starts working.
 *
 * The event name comes from `searchParams`, which is runtime data, so it is
 * read below a boundary. That matters more here than anywhere else in the app:
 * this is the page that exists specifically to be hit by everyone at once, so
 * its shell had better be static.
 */

export const metadata = {
  title: 'Waiting room',
}

export default function QueuePage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>
}) {
  return (
    <main className="queue">
      <header className="queue__bar">
        <span className="wordmark" style={{ fontSize: 15 }}>
          ONLINE TICKET BOOTH
        </span>
        <span className="queue__kicker">QUEUE</span>
      </header>

      <Suspense fallback={<QueueSkeleton />}>
        <Line searchParams={searchParams} />
      </Suspense>

      <footer className="footbar" style={{ borderTopColor: 'var(--line-4)' }}>
        <span>signed admission cookie · verified in proxy.ts, no round trip</span>
        <span>position refreshes every 5s</span>
      </footer>
    </main>
  )
}

async function Line({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>
}) {
  const { event: slug } = await searchParams
  if (!slug) notFound()

  const [event, venue] = await Promise.all([getEvent(slug), getVenue()])
  if (!event) notFound()

  return (
    <WaitingRoom
      slug={slug}
      title={event.title}
      when={whenLabel(event.startsAt) + ' · ' + venue.hall}
      crowd={CROWD_SIZE}
    />
  )
}

function QueueSkeleton() {
  return (
    <div className="queue__body">
      <p className="queue__label">WAITING ROOM</p>
      <p className="queue__lede">Finding your place in line…</p>
      <div className="dial" aria-hidden="true">
        <div
          className="dial__ring"
          style={{ background: 'conic-gradient(from 0deg, #1C1A17 0 100%)' }}
        />
        <div className="dial__well" />
        <div className="dial__face">
          <span className="dial__cap">POSITION</span>
          <span className="dial__value">—</span>
        </div>
      </div>
    </div>
  )
}
