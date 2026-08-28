'use server'

import { redirect } from 'next/navigation'
import { refresh, revalidateTag, updateTag } from 'next/cache'
import { after } from 'next/server'
import { getStore } from '@/lib/store'
import { ensureSessionId } from '@/lib/session'
import { getSeat } from '@/lib/venue'
import { priceOf, findEvent } from '@/lib/catalog'
import { tags } from '@/lib/events'
import { authorize } from '@/lib/payment'
import { recordPurchase, sendConfirmationEmail } from '@/lib/notify'
import type { Order } from '@/lib/store/types'
import { type CheckoutState } from './types'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/**
 * Take payment and convert the hold into a sale.
 *
 * ## The three cache calls at the end, and why they are three
 *
 * A completed purchase changes one fact - how many seats are left - which is
 * read in three places with three different tolerances for being wrong:
 *
 *  1. `updateTag(cart)`  - the buyer's own order. They are about to look
 *     straight at it, so it must be correct on the very next read. `updateTag`
 *     expires it immediately and makes that read wait for fresh data. This is
 *     read-your-own-writes, and nothing weaker will do.
 *
 *  2. `revalidateTag(availability, 'max')` - the public "142 of 412 remaining"
 *     on the on-sale index. Thousands of people may be loading that right now.
 *     They can be served the cached value while it refreshes behind them; a
 *     count that is a minute old on a marketing page harms nobody, and taking
 *     the cache away during a spike absolutely would.
 *
 *  3. `refresh()` - the seat map the buyer may navigate back to, whose seat
 *     data is uncached and lives in the client router's cache. It re-runs the
 *     dynamic reads without invalidating a single `use cache` entry, so the
 *     prerendered venue shell survives untouched.
 */
export async function checkoutAction(
  _prev: CheckoutState,
  formData: FormData,
): Promise<CheckoutState> {
  const slug = String(formData.get('slug') ?? '')
  const name = String(formData.get('name') ?? '').trim()
  const email = String(formData.get('email') ?? '').trim()
  const mobile = String(formData.get('mobile') ?? '').trim()
  const pan = String(formData.get('card') ?? '')
  const expiry = String(formData.get('expiry') ?? '')
  const cvc = String(formData.get('cvc') ?? '')
  const postcode = String(formData.get('postcode') ?? '').trim()

  const values = { name, email, mobile, card: pan, expiry, cvc, postcode }
  const fail = (
    errors: Record<string, string>,
    codes: Record<string, string> = {},
    message: string | null = null,
  ): CheckoutState => ({ ok: false, errors, codes, message, values, at: Date.now() })

  const event = findEvent(slug)
  if (!event) return fail({}, {}, 'Unknown event.')

  // --- shape validation, all fields at once so the buyer fixes them together ---
  const errors: Record<string, string> = {}
  if (name.length < 2) errors.name = 'Enter the name on the booking.'
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.'
  if (postcode.length < 3) errors.postcode = 'Enter the billing postcode.'
  if (Object.keys(errors).length > 0) return fail(errors)

  const sessionId = await ensureSessionId()
  const store = await getStore()

  // --- the hold must still exist, and this is where it earns its one renewal ---
  const hold = await store.extend(slug, sessionId)
  if (!hold || hold.seatIds.length === 0) {
    return fail(
      {},
      {},
      'The hold expired before payment started. Those seats are back on the map.',
    )
  }

  // --- one order per address per show, matching the box-office rule ---
  const duplicate = await findExistingOrder(slug, email)
  if (duplicate) {
    return fail(
      {
        email:
          'This address already holds ' +
          duplicate.seatIds.length +
          ' seat' +
          (duplicate.seatIds.length === 1 ? '' : 's') +
          ' for this show.',
      },
      { email: '409 · SERVER' },
    )
  }

  // --- totals are computed here, never trusted from the form ---
  let faceCents = 0
  let feeCents = 0
  for (const seatId of hold.seatIds) {
    const seat = getSeat(seatId)
    if (!seat) continue
    const price = priceOf(seat.tier)
    faceCents += price.face
    feeCents += price.fee
  }
  const totalCents = faceCents + feeCents

  const payment = await authorize(totalCents, { pan, expiry, cvc, postcode })
  if (!payment.ok) {
    const field =
      payment.code === 'incorrect_cvc'
        ? 'cvc'
        : payment.code === 'expired_card'
          ? 'expiry'
          : 'card'
    return fail({ [field]: payment.message }, { [field]: '402 · ' + payment.code })
  }

  // --- the seats change hands here, atomically, or not at all ---
  const orderId = 'OTB-' + crypto.randomUUID().slice(0, 8).toUpperCase()
  const sale = await store.purchase(slug, sessionId, orderId)
  if (!sale.ok) {
    // Payment authorised but the seats went. In a real integration this is
    // where you cancel the PaymentIntent rather than capture it.
    return fail({}, {}, sale.message + ' Nothing was charged.')
  }

  const order: Order = {
    id: orderId,
    slug,
    sessionId,
    seatIds: sale.seatIds,
    name,
    email,
    faceCents,
    feeCents,
    totalCents,
    createdAt: Date.now(),
  }
  await store.putOrder(order)

  // 1. The buyer's own order: must be correct on the very next read.
  updateTag(tags.cart(sessionId))
  // 2. The public count: stale-while-revalidate is the right trade here.
  revalidateTag(tags.availability(slug), 'max')
  // 3. Uncached seat data in the client router, without touching the shell.
  refresh()

  // Neither of these should sit between the buyer and their tickets.
  after(async () => {
    await sendConfirmationEmail(order)
    await recordPurchase(order)
  })

  redirect(`/events/${slug}/orders/${orderId}`)
}

/**
 * One order per email per show.
 *
 * Backed by the store's order records. A real deployment does this with a
 * unique index on (event_id, email) and lets the database refuse the second
 * insert, rather than reading first and hoping - a check-then-write here is
 * racy under concurrency in exactly the way seat claims are.
 */
async function findExistingOrder(slug: string, email: string): Promise<Order | null> {
  const store = await getStore()
  return store.findOrderByEmail(slug, email)
}

/**
 * Re-read uncached data on the current route.
 *
 * Bound to the map's re-sync control, and called when the SSE stream reports
 * that someone else bought seats. `refresh()` re-runs the dynamic parts of the
 * route - the seat snapshot, the remaining count - while every `use cache`
 * entry behind the venue shell stays exactly as it was.
 */
export async function resyncAction(): Promise<void> {
  refresh()
}
