import 'server-only'
import type { Order } from './store/types'
import { findEvent } from './catalog'
import { euros, whenLabel } from './format'

/**
 * Work that happens after the response has shipped.
 *
 * Everything here is called from inside `after()`. None of it is on the path
 * between a buyer pressing Pay and a buyer seeing their tickets, so none of it
 * should be allowed to add latency to that - or to fail it. A mail provider
 * having a bad minute must not turn a completed, paid order into an error page.
 */

export type MailResult = { delivered: boolean; provider: string; ms: number }

/**
 * Send the QR pass. No provider is wired up: this logs what would be sent.
 * Swap the body for Resend/Postmark/SES and the call sites do not change.
 */
export async function sendConfirmationEmail(order: Order): Promise<MailResult> {
  const started = Date.now()

  const body = [
    'To: ' + order.email,
    'Subject: Your tickets — order ' + order.id,
    '',
    'Seats: ' + order.seatIds.join(', '),
    'Total: ' + euros(order.totalCents),
    'Doors:  ' + whenLabel(new Date(order.createdAt).toISOString()),
  ].join('\n')

  // Stand-in for provider latency, so the after() timing in the logs is honest.
  await new Promise((resolve) => setTimeout(resolve, 40))

  console.log('[after] confirmation email\n' + body)

  return { delivered: true, provider: 'stub', ms: Date.now() - started }
}

/** Fire-and-forget analytics. Same rule: never on the critical path. */
export async function recordPurchase(order: Order): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10))
  console.log(
    '[after] analytics purchase',
    JSON.stringify({
      order: order.id,
      event: order.slug,
      seats: order.seatIds.length,
      cents: order.totalCents,
    }),
  )
}

/** Told when a hold is abandoned; feeds the "returns released" story. */
export async function recordRelease(slug: string, seats: number): Promise<void> {
  console.log('[after] analytics release', JSON.stringify({ event: slug, seats }))
}
