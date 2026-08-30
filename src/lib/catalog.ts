/**
 * The event catalogue and house pricing.
 *
 * Pure data and pure functions — no Next.js imports. `events.ts` wraps this in
 * `"use cache"`; the seat store reads it directly. Keeping the data layer free
 * of framework imports is what lets the same module serve a cached Server
 * Component, an uncached Route Handler, and a plain Node script.
 */

import type { Tier } from './venue'

export type EventStatus = 'on-sale' | 'upcoming' | 'returns-only'

export type TicketEvent = {
  slug: string
  title: string
  /** Short form used where the full title will not fit. */
  shortTitle: string
  /** e.g. "Solo piano · 110 min · no interval" */
  billing: string
  blurb: string
  /** ISO 8601, Europe/Paris. */
  startsAt: string
  doorsAt: string
  status: EventStatus
  /** When tickets go on sale. Null once they already have. */
  onSaleAt: string | null
  /** Whether proxy.ts puts this event behind the virtual waiting room. */
  queued: boolean
  /** Unpublished events are visible only through Draft Mode. */
  published: boolean
  /** Flavour for the returns-release story on the index card. */
  note?: string
}

/**
 * House pricing. One scheme for the whole hall, in cents.
 *
 * The artboard's Kaveh card reads "from €34" while its own tier line reads
 * "€52 / €39 / €28" — the two contradict each other. The tier line agrees with
 * the seat-map legend and with the checkout arithmetic (€35.00 face + €4.00 fee
 * = €39.00), so that is the one kept.
 */
export const PRICING: Record<Tier, { face: number; fee: number }> = {
  1: { face: 4800, fee: 400 },
  2: { face: 3500, fee: 400 },
  3: { face: 2400, fee: 400 },
}

export function priceOf(tier: Tier) {
  const p = PRICING[tier]
  return { face: p.face, fee: p.fee, total: p.face + p.fee }
}

/** Most seats a single order may hold. Enforced server-side, in the claim. */
export const MAX_SEATS_PER_ORDER = 6

/**
 * How long a hold survives without payment.
 *
 * Overridable, for two reasons: the store contract suite needs to watch a hold
 * actually lapse without waiting five minutes, and a venue with a different
 * box-office rule shouldn't need a code change. Guarded with a `typeof` check
 * because this module is imported by Client Components too, where `process`
 * may not exist.
 */
const ttlOverride =
  typeof process !== 'undefined' ? process.env.OTB_HOLD_TTL_MS : undefined

export const HOLD_TTL_MS = Number(ttlOverride ?? 5 * 60 * 1000)

/**
 * Dates are 2026, matching the season label on the index. The artboard paired
 * 2026 with 2025's weekdays; each date here is shifted by a day so the weekday
 * names it printed (Fri / Sat / Thu) stay true. Every weekday shown in the UI
 * is derived from these values rather than hard-coded, so they cannot drift.
 */
export const EVENTS: readonly TicketEvent[] = [
  {
    slug: 'kaveh-mirzaei-quartet',
    title: 'Kaveh Mirzaei Quartet',
    shortTitle: 'Kaveh Mirzaei Quartet',
    billing: 'Quartet · 90 min · no interval',
    blurb:
      'Tehran-born pianist, Berlin quartet. First date here since the auditorium reopened; new material from Sāz.',
    startsAt: '2026-09-11T20:00:00+02:00',
    doorsAt: '2026-09-11T19:15:00+02:00',
    status: 'on-sale',
    onSaleAt: null,
    queued: false,
    published: true,
  },
  {
    slug: 'a-winters-tale',
    title: "A Winter's Tale",
    shortTitle: "A Winter's Tale",
    billing: 'Theatre · 165 min · one interval',
    blurb:
      'Ensemble Kortrijk, in English with French surtitles. Sixteen nights, this one only in the round.',
    startsAt: '2026-09-19T19:30:00+02:00',
    doorsAt: '2026-09-19T18:45:00+02:00',
    status: 'upcoming',
    onSaleAt: '2026-09-03T10:00:00+02:00',
    queued: false,
    published: true,
  },
  {
    slug: 'nils-frahm-solo-piano',
    title: 'Nils Frahm — solo piano',
    shortTitle: 'Nils Frahm',
    billing: 'Solo piano · 110 min · no interval',
    blurb:
      'Sold out in 6 minutes on 14 Jul. Returned and unclaimed seats are released to the queue tonight at 19:45.',
    startsAt: '2026-10-01T20:30:00+02:00',
    doorsAt: '2026-10-01T19:45:00+02:00',
    status: 'returns-only',
    onSaleAt: null,
    queued: true,
    published: true,
    note: 'Returns release',
  },
  {
    slug: 'hania-rani-nocturnes',
    title: 'Hania Rani — Nocturnes',
    shortTitle: 'Hania Rani',
    billing: 'Piano and voice · 95 min · no interval',
    blurb:
      'Unannounced. Holding the date while the tour routing is confirmed; do not publish before the agent signs off.',
    startsAt: '2026-10-24T20:00:00+02:00',
    doorsAt: '2026-10-24T19:15:00+02:00',
    status: 'upcoming',
    onSaleAt: '2026-09-30T10:00:00+02:00',
    queued: false,
    // The Draft Mode demo: invisible in production, visible to an organiser
    // previewing through /api/draft.
    published: false,
  },
]

export function findEvent(slug: string): TicketEvent | undefined {
  return EVENTS.find((e) => e.slug === slug)
}

/** Slugs that proxy.ts gates behind the waiting room. Kept in sync by test. */
export const QUEUED_SLUGS = EVENTS.filter((e) => e.queued).map((e) => e.slug)
