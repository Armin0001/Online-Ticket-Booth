/** Public seat states. Ordered by how they render, not by severity. */
export type SeatState = 'available' | 'held' | 'sold'

/** Compact per-seat codes, one char per seat, in `SEAT_IDS` order. */
export const CODE = { available: 'a', held: 'h', sold: 's' } as const
export type SeatCode = (typeof CODE)[keyof typeof CODE]

export function decodeState(code: string): SeatState {
  return code === 's' ? 'sold' : code === 'h' ? 'held' : 'available'
}

export type Snapshot = {
  slug: string
  /**
   * 412 characters, one per seat, in `SEAT_IDS` order. A whole-hall diff is
   * 412 bytes — small enough to send on every SSE tick without thinking about it.
   */
  codes: string
  available: number
  held: number
  sold: number
  /** Monotonic per-event counter. Lets clients drop out-of-order SSE frames. */
  version: number
  at: number
}

export type Hold = {
  slug: string
  sessionId: string
  seatIds: string[]
  expiresAt: number
  /** A hold may be extended exactly once, when payment starts. */
  extended: boolean
}

export type HoldFailure = {
  ok: false
  reason: 'taken' | 'limit' | 'not-on-sale' | 'unknown-seat'
  /** Seats that caused the failure, so the UI can flash exactly those. */
  conflicts: string[]
  message: string
}

export type HoldResult = { ok: true; hold: Hold } | HoldFailure

export type PurchaseResult =
  | { ok: true; orderId: string; seatIds: string[] }
  | { ok: false; reason: 'expired' | 'empty'; message: string }

export type Order = {
  id: string
  slug: string
  sessionId: string
  seatIds: string[]
  name: string
  email: string
  faceCents: number
  feeCents: number
  totalCents: number
  createdAt: number
}

export type SeatChange = { seat: string; state: SeatState }

export type StoreEvent = {
  slug: string
  version: number
  changes: SeatChange[]
  /** Session that caused the change, so its own tab can ignore the echo. */
  origin?: string
}

export interface SeatStore {
  readonly driver: 'memory' | 'redis'
  snapshot(slug: string): Promise<Snapshot>
  hold(slug: string, seatIds: string[], sessionId: string): Promise<HoldResult>
  release(slug: string, seatIds: string[], sessionId: string): Promise<void>
  myHold(slug: string, sessionId: string): Promise<Hold | null>
  /** Renew the TTL once, at the start of payment. */
  extend(slug: string, sessionId: string): Promise<Hold | null>
  purchase(slug: string, sessionId: string, orderId: string): Promise<PurchaseResult>
  putOrder(order: Order): Promise<void>
  getOrder(id: string): Promise<Order | null>
  /** Enforces one order per address per show. */
  findOrderByEmail(slug: string, email: string): Promise<Order | null>
  subscribe(slug: string, listener: (e: StoreEvent) => void): () => void
  ready(): Promise<void>
  /** Release connections and timers. Used by tests and graceful shutdown. */
  close(): Promise<void>
}
