/**
 * Venue geometry for the Online Ticket Booth hall.
 *
 * This module is *isomorphic and pure*: same input, same output, on the server
 * and in the browser. That is load-bearing, not incidental.
 *
 * Because the geometry is deterministic, it never travels over the wire. The
 * server renders the seat positions into the prerendered shell and the client
 * recomputes the identical positions during hydration. The only thing that
 * actually streams from the server is a 412-character availability string.
 *
 * The numbers below are the design's numbers. The curve, the two aisle breaks
 * per row, the extra 30px gaps before the Mezzanine and Balcony — all preserved
 * so the running app is pixel-faithful to the approved artboard.
 */

const LETTERS = 'ABCDEFGHIJKLMNOPQRST'.split('')

/** Seats per row, front (A) to back (T). Sums to 412. */
const COUNTS = [
  16, 16, 18, 18, 18, 20, 20, 20, 22, 22, 22, 24, 24, 24, 24, 26, 26, 18, 18, 16,
]

const PITCH = 22 // horizontal spacing between seat centres, in arc-length px
const ROWP = 21 // radial distance between rows
const RB = 1500 // radius of row A
const CX = 310 // centre x of the seating arc
const YA = 120 // y of row A
const CY = YA + RB // centre y of the seating arc
export const SEAT_SIZE = 14

/**
 * The stage lip in design units, and the scale that converts design px to
 * metres. Calibrated so K12 — the seat the design annotates — comes out at the
 * 14.2 m the artboard states.
 */
const STAGE_LIP_Y = 94
const PX_PER_METRE = 16.64

/** Design canvas the geometry is authored in. Everything scales from here. */
export const STAGE_WIDTH = 620
export const STAGE_HEIGHT = 640

export type Section = 'Orchestra' | 'Mezzanine' | 'Balcony'
export type Tier = 1 | 2 | 3

export type Seat = {
  /** Stable public id, e.g. "K12". */
  id: string
  row: string
  num: number
  /** Row index, 0 = front row A. */
  rowIndex: number
  section: Section
  tier: Tier
  x: number
  y: number
  /** Rotation in degrees so each seat faces the stage. */
  rot: number
  /** Straight-line distance to the front of the stage, in metres. */
  distanceToStage: number
  /** How many seats you are from the nearest aisle. 0 = on the aisle. */
  aisleDistance: number
}

export type RowLabel = { row: string; x: number; y: number }

function sectionFor(rowIndex: number): Section {
  // The radius drops by an extra 30px at rows 12 and 17; those breaks are the
  // physical divisions in the hall, so the section boundaries follow them.
  if (rowIndex < 12) return 'Orchestra'
  if (rowIndex < 17) return 'Mezzanine'
  return 'Balcony'
}

function tierFor(rowIndex: number): Tier {
  if (rowIndex < 8) return 1
  if (rowIndex < 14) return 2
  return 3
}

function buildVenue(): { seats: Seat[]; rowLabels: RowLabel[] } {
  const seats: Seat[] = []
  const rowLabels: RowLabel[] = []

  for (let i = 0; i < COUNTS.length; i++) {
    const n = COUNTS[i]!
    const R = RB - i * ROWP - (i >= 12 ? 30 : 0) - (i >= 17 ? 30 : 0)

    // Two aisles per row. `slots` reserves a gap-width slot for each, so the
    // seats either side of an aisle sit a full pitch apart.
    const slots = n + 2
    const half = ((slots - 1) / 2) * PITCH
    const leftBlock = Math.max(3, Math.round(n * 0.23))
    const centreBlock = n - leftBlock * 2

    const section = sectionFor(i)
    const tier = tierFor(i)

    for (let j = 0; j < n; j++) {
      const slot = j + (j >= leftBlock ? 1 : 0) + (j >= leftBlock + centreBlock ? 1 : 0)
      const a = (slot * PITCH - half) / R
      const x = CX + R * Math.sin(a)
      const y = CY - R * Math.cos(a)

      // Seats sitting against an aisle (or the outer edge of the row).
      const aisleSeats = [
        0,
        leftBlock - 1,
        leftBlock,
        leftBlock + centreBlock - 1,
        leftBlock + centreBlock,
        n - 1,
      ]
      const aisleDistance = Math.min(...aisleSeats.map((k) => Math.abs(j - k)))

      seats.push({
        id: `${LETTERS[i]}${j + 1}`,
        row: LETTERS[i]!,
        num: j + 1,
        rowIndex: i,
        section,
        tier,
        x,
        y,
        rot: (a * 180) / Math.PI,
        distanceToStage:
          Math.round((Math.hypot(x - CX, y - STAGE_LIP_Y) / PX_PER_METRE) * 10) / 10,
        aisleDistance,
      })
    }

    const aLabel = (-half - 18) / R
    rowLabels.push({
      row: LETTERS[i]!,
      x: CX + R * Math.sin(aLabel),
      y: CY - R * Math.cos(aLabel),
    })
  }

  return { seats, rowLabels }
}

const VENUE = buildVenue()

export const SEATS: readonly Seat[] = VENUE.seats
export const ROW_LABELS: readonly RowLabel[] = VENUE.rowLabels
export const SEAT_COUNT = VENUE.seats.length

const BY_ID = new Map(VENUE.seats.map((s) => [s.id, s]))

export function getSeat(id: string): Seat | undefined {
  return BY_ID.get(id)
}

/** Canonical seat ordering. Every serialised availability string uses it. */
export const SEAT_IDS: readonly string[] = VENUE.seats.map((s) => s.id)

export const VENUE_META = {
  name: 'Online Ticket Booth',
  hall: 'The Booth Auditorium',
  address: 'Rue des Écoles 41',
  restored: 1927,
  capacity: SEAT_COUNT,
  phone: '+33 1 44 27 09 12',
  domain: 'onlineticketbooth.com',
} as const
