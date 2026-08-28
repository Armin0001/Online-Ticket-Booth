import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { EVENTS } from '@/lib/catalog'
import { getAvailability, getEvent, getVenue } from '@/lib/events'
import { getStore } from '@/lib/store'
import { readSessionId } from '@/lib/session'
import { PAYMENT_MODE } from '@/lib/payment'
import { whenLabel } from '@/lib/format'
import { CheckoutForm } from '@/components/CheckoutForm'
import { CheckoutSummary } from '@/components/CheckoutSummary'
import { HydrateSeats } from '@/components/HydrateSeats'

/**
 * Checkout.
 *
 * The chrome, the step indicator and the event's name are cached reads and
 * paint immediately. What the buyer is actually holding, and how long they have
 * left to pay for it, is uncached and streams - and keeps streaming, because
 * the same SSE connection the map used is still open on this page.
 */

/**
 * There are three events, so there are three checkout shells, and all three can
 * be built ahead of time. Without this, reading `params` here would be runtime
 * data and Cache Components would (correctly) refuse to prerender the route.
 */
export function generateStaticParams() {
  return EVENTS.filter((e) => e.published).map((e) => ({ slug: e.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const event = await getEvent(slug)
  return { title: event ? 'Checkout · ' + event.shortTitle : 'Checkout' }
}

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params

  const event = await getEvent(slug)
  if (!event) notFound()
  const venue = await getVenue()

  return (
    <main className="checkout">
      <header className="checkout__top">
        <Link href="/" className="wordmark" style={{ fontSize: 15 }}>
          OTB
        </Link>
        <span className="map__divider" aria-hidden="true" />
        <span style={{ fontWeight: 500, fontSize: 14 }}>Checkout</span>
        <div className="map__spacer" />
        <ol className="steps">
          <li className="is-done">SEATS ✓</li>
          <li aria-hidden="true">—</li>
          <li className="is-current" aria-current="step">
            DETAILS
          </li>
          <li aria-hidden="true">—</li>
          <li>PAYMENT</li>
        </ol>
        <div className="map__spacer" />
        <span className="checkout__psd2">3-D SECURE 2 · PSD2</span>
      </header>

      <div className="checkout__body">
        <CheckoutForm slug={slug} paymentMode={PAYMENT_MODE} />
        <CheckoutSummary
          slug={slug}
          title={event.title}
          when={whenLabel(event.startsAt) + ' · ' + venue.hall}
          orderRef={slug.slice(0, 5)}
        />
      </div>

      {/* Same handoff as the map: the buyer's live hold, streamed in behind a
          boundary so the form above is usable the instant the shell lands. */}
      <Suspense fallback={null}>
        <LiveHold slug={slug} />
      </Suspense>
    </main>
  )
}

async function LiveHold({ slug }: { slug: string }) {
  const sessionId = await readSessionId()
  const store = await getStore()

  const [snapshot, hold] = await Promise.all([
    getAvailability(slug),
    sessionId ? store.myHold(slug, sessionId) : Promise.resolve(null),
  ])

  return (
    <HydrateSeats
      slug={slug}
      codes={snapshot.codes}
      mine={hold?.seatIds.join(',') ?? ''}
      expiresAt={hold?.expiresAt ?? null}
      version={snapshot.version}
    />
  )
}
