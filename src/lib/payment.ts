import 'server-only'

/**
 * Payment, in test mode.
 *
 * ## Why the card fields post to this app and not to Stripe
 *
 * They shouldn't, in production, and this is deliberately the seam where that
 * gets fixed. Taking a raw PAN on your own server drags you inside PCI DSS
 * scope; the correct wiring is Stripe Elements (or Checkout), where the card is
 * tokenised in the browser and the server only ever sees a PaymentMethod id.
 *
 * This module keeps that swap to one function. `authorize()` takes an amount
 * and an opaque instrument and returns an outcome. Replacing the simulator with
 * a real PaymentIntent confirm changes this file and nothing else - the action,
 * the form state, and the error rendering all stay as they are.
 *
 * The simulator recognises Stripe's published test numbers so the failure modes
 * behave the way anyone who has integrated Stripe expects.
 */

export type PaymentOutcome =
  | { ok: true; reference: string; authenticated: boolean }
  | { ok: false; code: PaymentErrorCode; message: string }

export type PaymentErrorCode =
  | 'invalid_number'
  | 'card_declined'
  | 'insufficient_funds'
  | 'expired_card'
  | 'incorrect_cvc'
  | 'processing_error'

/** Stripe's documented test cards, plus the one shown in the design. */
const TEST_CARDS: Record<string, PaymentOutcome> = {
  '4242424242424242': { ok: true, reference: '', authenticated: false },
  '4000002500003155': { ok: true, reference: '', authenticated: true },
  '4988438843884305': { ok: true, reference: '', authenticated: true },
  '4000000000000002': {
    ok: false,
    code: 'card_declined',
    message: 'The card was declined.',
  },
  '4000000000009995': {
    ok: false,
    code: 'insufficient_funds',
    message: 'The card has insufficient funds.',
  },
  '4000000000000069': {
    ok: false,
    code: 'expired_card',
    message: 'The card has expired.',
  },
  '4000000000000127': {
    ok: false,
    code: 'incorrect_cvc',
    message: 'The security code is incorrect.',
  },
}

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

/** Luhn. Catches typos before anything reaches a provider. */
export function luhnValid(pan: string): boolean {
  if (pan.length < 12 || pan.length > 19) return false
  let sum = 0
  let double = false
  for (let i = pan.length - 1; i >= 0; i--) {
    let digit = pan.charCodeAt(i) - 48
    if (digit < 0 || digit > 9) return false
    if (double) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
    double = !double
  }
  return sum % 10 === 0
}

export function expiryValid(value: string): boolean {
  const match = /^(\d{2})\s*\/?\s*(\d{2})$/.exec(value.trim())
  if (!match) return false
  const month = Number(match[1])
  const year = 2000 + Number(match[2])
  if (month < 1 || month > 12) return false
  // Valid through the last day of the stated month.
  return new Date(year, month, 1).getTime() > Date.now()
}

export type Instrument = {
  pan: string
  expiry: string
  cvc: string
  postcode: string
}

export async function authorize(
  amountCents: number,
  instrument: Instrument,
): Promise<PaymentOutcome> {
  const pan = digitsOnly(instrument.pan)

  if (!luhnValid(pan)) {
    return {
      ok: false,
      code: 'invalid_number',
      message: 'That card number is not valid.',
    }
  }
  if (!expiryValid(instrument.expiry)) {
    return { ok: false, code: 'expired_card', message: 'That expiry date has passed.' }
  }
  if (!/^\d{3,4}$/.test(instrument.cvc.trim())) {
    return {
      ok: false,
      code: 'incorrect_cvc',
      message: 'The security code should be 3 or 4 digits.',
    }
  }

  const known = TEST_CARDS[pan]

  // Network latency, so the pending state in the UI is exercised rather than
  // being a frame that never renders.
  await new Promise((resolve) => setTimeout(resolve, known?.ok === false ? 220 : 420))

  if (known && !known.ok) return known

  // Any other Luhn-valid number is treated as a success, which keeps the demo
  // usable without a lookup table of every test PAN.
  return {
    ok: true,
    reference: 'pi_test_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20),
    authenticated: known?.ok === true ? known.authenticated : false,
  }
}

export const PAYMENT_MODE = process.env.STRIPE_SECRET_KEY
  ? 'stripe-test'
  : 'simulator'
