'use client'

import { useActionState } from 'react'
import { getSeat } from '@/lib/venue'
import { priceOf } from '@/lib/catalog'
import { euros } from '@/lib/format'
import { checkoutAction } from '@/actions/checkout'
import { emptyCheckoutState } from '@/actions/types'
import { useSeatMap } from './SeatMapProvider'
import { useNow } from './useNow'

/**
 * The details and payment form.
 *
 * `useActionState` is doing real work here rather than being demonstrated:
 * the action is the only thing that knows whether this email already has an
 * order, whether the card was declined and whether the hold survived long
 * enough to pay. All three come back as field-level errors on the same state
 * object, and the form re-renders with the buyer's typing intact.
 *
 * Nothing about the price is trusted from this form. The action recomputes the
 * total from the seats the store says are held, which is the only place that
 * number can be established safely.
 */
export function CheckoutForm({
  slug,
  paymentMode,
}: {
  slug: string
  paymentMode: string
}) {
  const [state, formAction, pending] = useActionState(checkoutAction, emptyCheckoutState)
  const { mine, expiresAt } = useSeatMap()

  const now = useNow(1000, expiresAt !== null)

  const seats = mine.map((id) => getSeat(id)).filter((s) => s !== undefined)
  const total = seats.reduce((sum, seat) => sum + priceOf(seat.tier).total, 0)
  const expired = expiresAt !== null && now > 0 && expiresAt < now
  const canPay = seats.length > 0 && !expired && !pending

  const field = (name: string) => ({
    invalid: Boolean(state.errors[name]),
    error: state.errors[name],
    code: state.codes[name],
    defaultValue: state.values[name],
  })

  return (
    <form action={formAction} className="checkout__main" noValidate>
      <input type="hidden" name="slug" value={slug} />

      <h1 className="checkout__h1">Your details</h1>
      <p className="checkout__lede">
        {seats.length === 0 ? (
          'No seats are being held. Choose seats on the map to continue.'
        ) : (
          <>
            {seats.length} seat{seats.length === 1 ? '' : 's'}, {seats[0]!.section} row{' '}
            {seats[0]!.row}. Tickets arrive as a QR pass by email.
          </>
        )}
      </p>

      {state.message ? (
        <p className="order__error" role="alert" style={{ marginTop: 20 }}>
          {state.message}
        </p>
      ) : null}

      <fieldset className="fieldset" disabled={pending}>
        <legend className="fieldset__cap">CONTACT</legend>

        <div className="grid2">
          <Field label="Full name" name="name" autoComplete="name" {...field('name')} />
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            {...field('email')}
          />
        </div>

        <div style={{ marginTop: 16 }}>
          <Field
            label="Mobile"
            hint="— for last-minute changes only"
            name="mobile"
            type="tel"
            autoComplete="tel"
            style={{ maxWidth: 320 }}
            {...field('mobile')}
          />
        </div>
      </fieldset>

      <fieldset className="fieldset" disabled={pending}>
        <legend className="fieldset__cap">PAYMENT</legend>

        <div style={{ marginTop: 14 }}>
          <Field
            label="Card number"
            name="card"
            mono
            inputMode="numeric"
            autoComplete="cc-number"
            placeholder="4242 4242 4242 4242"
            {...field('card')}
          />
        </div>

        <div className="grid3">
          <Field
            label="Expiry"
            name="expiry"
            mono
            placeholder="09 / 29"
            autoComplete="cc-exp"
            {...field('expiry')}
          />
          <Field
            label="CVC"
            name="cvc"
            mono
            inputMode="numeric"
            placeholder="•••"
            autoComplete="cc-csc"
            {...field('cvc')}
          />
          <Field
            label="Postcode"
            name="postcode"
            mono
            autoComplete="postal-code"
            placeholder="10119"
            {...field('postcode')}
          />
        </div>

        <label className="checkbox">
          <input type="checkbox" name="marketing" value="yes" />
          <span>
            Email me when returns are released for Online Ticket Booth shows. Roughly
            one message a month.
          </span>
        </label>
      </fieldset>

      <div className="checkout__submit">
        <button type="submit" className="btn btn--primary" disabled={!canPay}>
          {pending
            ? 'Authorising…'
            : expired
              ? 'Hold expired'
              : 'Pay ' + euros(total)}
        </button>
        <p className="checkout__terms">
          QR pass by email · doors 45 min before curtain
          <br />
          no refunds within 48h of curtain
        </p>
      </div>

      {paymentMode === 'simulator' ? (
        <p className="checkout__terms" style={{ marginTop: 22 }}>
          TEST MODE · no money moves. 4242 4242 4242 4242 succeeds ·
          4000 0000 0000 0002 declines · 4000 0000 0000 9995 has no funds.
          <br />
          Any future expiry and any 3-digit CVC.
        </p>
      ) : null}
    </form>
  )
}

function Field({
  label,
  hint,
  name,
  type = 'text',
  mono,
  invalid,
  error,
  code,
  style,
  ...rest
}: {
  label: string
  hint?: string
  name: string
  type?: string
  mono?: boolean
  invalid?: boolean
  error?: string
  code?: string
  style?: React.CSSProperties
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'style' | 'name' | 'type'>) {
  const errorId = name + '-error'
  return (
    <div className={invalid ? 'field field--invalid' : 'field'} style={style}>
      <label className="field__label" htmlFor={name}>
        {label} {hint ? <span className="dim">{hint}</span> : null}
      </label>
      <input
        id={name}
        name={name}
        type={type}
        className={'field__input' + (mono ? ' field__input--mono' : '')}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        {...rest}
      />
      {invalid ? (
        <div className="field__error" id={errorId}>
          <span className="field__errortext">{error}</span>
          {code ? <span className="field__errorcode">{code}</span> : null}
        </div>
      ) : null}
    </div>
  )
}
