/**
 * The `@modal` slot when no seat route is active.
 *
 * A `default.tsx` is required for a parallel slot: without it, a hard load of
 * any sibling route (checkout, the order page) has no state for this slot and
 * Next.js 404s the whole route rather than the missing half.
 */
export default function ModalSlotDefault() {
  return null
}
