import type { ReactNode } from 'react'
import { SeatMapProvider } from '@/components/SeatMapProvider'

/**
 * Event scope.
 *
 * Two things live here rather than on the page:
 *
 *  - The `@modal` parallel slot. Rendering it alongside `children` is what lets
 *    an intercepted seat route paint *over* the seat map instead of replacing
 *    it, so the map stays mounted and keeps its zoom, its pan and its SSE
 *    connection while the sheet is open.
 *
 *  - `SeatMapProvider`. Seat state belongs to the event, not to one screen. The
 *    map, the modal and the checkout page all read the same live selection and
 *    the same hold countdown, so a hold that lapses while the buyer is filling
 *    in a card number is visible on the page they are actually looking at.
 */
export default function EventLayout({
  children,
  modal,
}: {
  children: ReactNode
  modal: ReactNode
}) {
  // Deliberately does not await `params`. See the note in SeatMapProvider:
  // a runtime read here would sit above every boundary in the subtree and stop
  // the intercepted seat route from prerendering a shell at all.
  return (
    <SeatMapProvider>
      {children}
      {modal}
    </SeatMapProvider>
  )
}
