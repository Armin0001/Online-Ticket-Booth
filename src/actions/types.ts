/**
 * Action state shapes and their initial values.
 *
 * These live here, and not next to the actions that produce them, because a
 * `'use server'` module may only export async functions. Next.js turns every
 * export of such a file into a callable server reference, so a plain object
 * exported from one does not survive the transform - it arrives at the client
 * as `undefined`, and the first `state.errors[...]` read throws.
 *
 * Keeping the constants in a normal module makes the boundary explicit:
 * `actions/*.ts` exports behaviour, `actions/types.ts` exports data.
 */

// ---------------------------------------------------------------- seat holds

export type SeatActionState = {
  ok: boolean
  /** Seats the caller now holds, so the client can reconcile optimistic state. */
  seatIds: string[]
  expiresAt: number | null
  message: string | null
  /** Seats that lost a race. The client flashes exactly these. */
  conflicts: string[]
  /** Monotonic, so a stale response cannot overwrite a newer one. */
  at: number
}

export const emptySeatState: SeatActionState = {
  ok: true,
  seatIds: [],
  expiresAt: null,
  message: null,
  conflicts: [],
  at: 0,
}

// ------------------------------------------------------------------ checkout

export type CheckoutState = {
  ok: boolean
  /** Field name -> message. Rendered inline, next to the input at fault. */
  errors: Record<string, string>
  /** Shown against the field, e.g. "409 · SERVER". */
  codes: Record<string, string>
  message: string | null
  /** Echoed back so a failed submit does not wipe the form. */
  values: Record<string, string>
  at: number
}

export const emptyCheckoutState: CheckoutState = {
  ok: true,
  errors: {},
  codes: {},
  message: null,
  values: {},
  at: 0,
}
