/**
 * In-process seat store. The default driver: zero setup, one node.
 *
 * ## Why this is correct, and exactly where it stops being correct
 *
 * Double-booking is a compare-and-set problem: read the seat's state, and only
 * if it is still free, write your claim. Anything that can interleave between
 * the read and the write can sell the same seat twice.
 *
 * `claim` below never yields. It contains no `await`, no I/O, no callback - it
 * runs start to finish inside a single turn of the event loop. Node's loop is
 * single-threaded, so no other request can observe or modify the maps midway.
 * That makes it a genuine critical section, and it is why two tabs racing for
 * J14 against one server produce exactly one winner.
 *
 * That guarantee is entirely a property of there being one process. Run a
 * second instance - another region, another container, `next start` twice - and
 * each gets its own Map, each happily sells J14, and the invariant is gone.
 * Nothing in this file can patch around that. It is the point at which you move
 * to the Redis driver in `./redis.ts`, where the critical section becomes a
 * single Lua script on a single server that every instance shares.
 */

import { SEAT_IDS } from '../venue'
import { HOLD_TTL_MS, MAX_SEATS_PER_ORDER } from '../catalog'
import { SEED_CONFIG, seedPlan } from './seed'
import {
  CODE,
  type Hold,
  type HoldResult,
  type PurchaseResult,
  type SeatChange,
  type SeatState,
  type Order,
  type SeatStore,
  type Snapshot,
  type StoreEvent,
} from './types'

type HoldWindow = { expiresAt: number; extended: boolean }

type EventTable = {
  /** seatId -> orderId. Terminal: a sold seat never goes back. */
  sold: Map<string, string>
  /** seatId -> sessionId holding it. */
  holder: Map<string, string>
  /** sessionId -> the single hold window that session owns for this event. */
  windows: Map<string, HoldWindow>
  version: number
}

const now = () => Date.now()

const ORDER = new Map(SEAT_IDS.map((id, i) => [id, i]))

class MemoryStore implements SeatStore {
  readonly driver = 'memory' as const

  private tables = new Map<string, EventTable>()
  private listeners = new Map<string, Set<(e: StoreEvent) => void>>()
  private sweeper: ReturnType<typeof setInterval> | null = null
  private orders = new Map<string, Order>()

  private table(slug: string): EventTable {
    const found = this.tables.get(slug)
    if (found) return found

    const t: EventTable = {
      sold: new Map(),
      holder: new Map(),
      windows: new Map(),
      version: 1,
    }
    this.tables.set(slug, t)

    const cfg = SEED_CONFIG[slug]
    if (cfg) {
      const plan = seedPlan(cfg)
      let n = 0
      for (const [seatId, state] of plan.states) {
        if (state === 'sold') {
          t.sold.set(seatId, 'seed')
        } else if (state === 'held') {
          // Each seeded hold is a distinct synthetic buyer with its own window,
          // so they lapse one at a time rather than all at once.
          const sid = 'seed:' + slug + ':' + n++
          t.holder.set(seatId, sid)
          t.windows.set(sid, {
            expiresAt: now() + (plan.holdTtl.get(seatId) ?? HOLD_TTL_MS),
            extended: false,
          })
        }
      }
    }

    this.startSweeper()
    return t
  }

  // ----------------------------------------------------------------- expiry

  private startSweeper() {
    if (this.sweeper) return
    this.sweeper = setInterval(() => this.sweep(), 1000)
    // Never hold the process open for this.
    this.sweeper.unref?.()
  }

  /** Drop lapsed windows and tell subscribers which seats came back. */
  private sweep() {
    const t0 = now()
    for (const [slug, t] of this.tables) {
      const dead: string[] = []
      for (const [sid, w] of t.windows) if (w.expiresAt <= t0) dead.push(sid)
      if (dead.length === 0) continue

      const changes: SeatChange[] = []
      for (const sid of dead) {
        t.windows.delete(sid)
        for (const [seatId, holder] of t.holder) {
          if (holder === sid) {
            t.holder.delete(seatId)
            changes.push({ seat: seatId, state: 'available' })
          }
        }
      }
      if (changes.length > 0) {
        t.version++
        this.emit({ slug, version: t.version, changes })
      }
    }
  }

  /** The session holding this seat under a live window, if any. */
  private liveHolder(t: EventTable, seatId: string): string | null {
    const sid = t.holder.get(seatId)
    if (!sid) return null
    const w = t.windows.get(sid)
    if (!w || w.expiresAt <= now()) return null
    return sid
  }

  private stateOf(t: EventTable, seatId: string): SeatState {
    if (t.sold.has(seatId)) return 'sold'
    return this.liveHolder(t, seatId) ? 'held' : 'available'
  }

  private seatsOf(t: EventTable, sessionId: string): string[] {
    const out: string[] = []
    for (const [seatId, holder] of t.holder) {
      if (holder === sessionId && this.liveHolder(t, seatId)) out.push(seatId)
    }
    return out.sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0))
  }

  // ------------------------------------------------------------------ reads

  async snapshot(slug: string): Promise<Snapshot> {
    const t = this.table(slug)
    let available = 0
    let held = 0
    let sold = 0
    let codes = ''
    for (const seatId of SEAT_IDS) {
      const st = this.stateOf(t, seatId)
      codes += CODE[st]
      if (st === 'available') available++
      else if (st === 'held') held++
      else sold++
    }
    return { slug, codes, available, held, sold, version: t.version, at: now() }
  }

  async myHold(slug: string, sessionId: string): Promise<Hold | null> {
    const t = this.table(slug)
    const w = t.windows.get(sessionId)
    if (!w || w.expiresAt <= now()) return null
    const seatIds = this.seatsOf(t, sessionId)
    if (seatIds.length === 0) return null
    return { slug, sessionId, seatIds, expiresAt: w.expiresAt, extended: w.extended }
  }

  // ------------------------------------------------------- critical section

  /**
   * The compare-and-set. Synchronous from first read to last write.
   * Do not introduce `await` into this method: it is the whole safety argument.
   */
  private claim(slug: string, seatIds: string[], sessionId: string): HoldResult {
    const t = this.table(slug)

    // Note what this does not do: decide whether the event is on sale. That is
    // catalogue policy and it lives in the action layer. This store's only job
    // is to make seat ownership atomic, which keeps it a concurrency primitive
    // that can be tested on its own rather than against seeded fixture data.
    for (const seatId of seatIds) {
      if (!ORDER.has(seatId)) {
        return {
          ok: false,
          reason: 'unknown-seat',
          conflicts: [seatId],
          message: 'Seat ' + seatId + ' is not in this hall.',
        }
      }
    }

    const existing = this.seatsOf(t, sessionId)
    const adding = seatIds.filter((s) => !existing.includes(s))
    if (existing.length + adding.length > MAX_SEATS_PER_ORDER) {
      return {
        ok: false,
        reason: 'limit',
        conflicts: [],
        message: 'Maximum ' + MAX_SEATS_PER_ORDER + ' seats per order.',
      }
    }

    // --- read phase: does anyone else have a claim on any of these? ---
    const conflicts: string[] = []
    for (const seatId of seatIds) {
      if (t.sold.has(seatId)) {
        conflicts.push(seatId)
        continue
      }
      const holder = this.liveHolder(t, seatId)
      if (holder && holder !== sessionId) conflicts.push(seatId)
    }
    if (conflicts.length > 0) {
      return {
        ok: false,
        reason: 'taken',
        conflicts,
        message:
          conflicts.length === 1
            ? 'Seat ' + conflicts[0] + ' was taken a moment ago.'
            : conflicts.length + ' of those seats were taken a moment ago.',
      }
    }

    // --- write phase: all-or-nothing, still in the same event-loop turn ---
    let w = t.windows.get(sessionId)
    if (!w || w.expiresAt <= now()) {
      // The window opens on the first seat and does not restart when more are
      // added; otherwise a buyer could hold seats forever by toggling one.
      w = { expiresAt: now() + HOLD_TTL_MS, extended: false }
      t.windows.set(sessionId, w)
    }
    for (const seatId of seatIds) t.holder.set(seatId, sessionId)

    t.version++
    return {
      ok: true,
      hold: {
        slug,
        sessionId,
        seatIds: this.seatsOf(t, sessionId),
        expiresAt: w.expiresAt,
        extended: w.extended,
      },
    }
  }

  async hold(slug: string, seatIds: string[], sessionId: string): Promise<HoldResult> {
    const t = this.table(slug)
    const before = seatIds.map((s) => this.stateOf(t, s))
    const result = this.claim(slug, seatIds, sessionId)
    if (result.ok) {
      const changes: SeatChange[] = []
      seatIds.forEach((seatId, i) => {
        if (before[i] !== 'held') changes.push({ seat: seatId, state: 'held' })
      })
      if (changes.length > 0) {
        this.emit({ slug, version: t.version, changes, origin: sessionId })
      }
    }
    return result
  }

  async release(slug: string, seatIds: string[], sessionId: string): Promise<void> {
    const t = this.table(slug)
    const changes: SeatChange[] = []
    for (const seatId of seatIds) {
      if (t.holder.get(seatId) === sessionId && !t.sold.has(seatId)) {
        t.holder.delete(seatId)
        changes.push({ seat: seatId, state: 'available' })
      }
    }
    if (this.seatsOf(t, sessionId).length === 0) t.windows.delete(sessionId)
    if (changes.length > 0) {
      t.version++
      this.emit({ slug, version: t.version, changes, origin: sessionId })
    }
  }

  async extend(slug: string, sessionId: string): Promise<Hold | null> {
    const t = this.table(slug)
    const w = t.windows.get(sessionId)
    if (!w || w.expiresAt <= now()) return null
    if (!w.extended) {
      w.extended = true
      w.expiresAt = now() + HOLD_TTL_MS
    }
    return this.myHold(slug, sessionId)
  }

  async purchase(
    slug: string,
    sessionId: string,
    orderId: string,
  ): Promise<PurchaseResult> {
    const t = this.table(slug)
    const w = t.windows.get(sessionId)
    const seatIds = this.seatsOf(t, sessionId)

    if (seatIds.length === 0) {
      return { ok: false, reason: 'empty', message: 'No seats are being held.' }
    }
    if (!w || w.expiresAt <= now()) {
      return {
        ok: false,
        reason: 'expired',
        message: 'The hold expired before payment completed.',
      }
    }

    // Same one-turn argument as claim(): held -> sold is a single transition.
    for (const seatId of seatIds) {
      t.sold.set(seatId, orderId)
      t.holder.delete(seatId)
    }
    t.windows.delete(sessionId)
    t.version++
    this.emit({
      slug,
      version: t.version,
      changes: seatIds.map((seat) => ({ seat, state: 'sold' as const })),
      origin: sessionId,
    })

    return { ok: true, orderId, seatIds }
  }

  // ------------------------------------------------------------------ orders

  async putOrder(order: Order): Promise<void> {
    this.orders.set(order.id, order)
  }

  async getOrder(id: string): Promise<Order | null> {
    return this.orders.get(id) ?? null
  }

  async findOrderByEmail(slug: string, email: string): Promise<Order | null> {
    const needle = email.toLowerCase()
    for (const order of this.orders.values()) {
      if (order.slug === slug && order.email.toLowerCase() === needle) return order
    }
    return null
  }

  // ----------------------------------------------------------------- pub/sub

  private emit(e: StoreEvent) {
    const set = this.listeners.get(e.slug)
    if (!set) return
    for (const listener of set) {
      try {
        listener(e)
      } catch {
        // A broken subscriber must never take down a mutation.
      }
    }
  }

  subscribe(slug: string, listener: (e: StoreEvent) => void): () => void {
    let set = this.listeners.get(slug)
    if (!set) {
      set = new Set()
      this.listeners.set(slug, set)
    }
    set.add(listener)
    this.table(slug) // ensure seeded and sweeping
    const bucket = set
    return () => {
      bucket.delete(listener)
      if (bucket.size === 0) this.listeners.delete(slug)
    }
  }

  async ready(): Promise<void> {}

  async close(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper)
      this.sweeper = null
    }
    this.listeners.clear()
  }
}

/**
 * Survive Fast Refresh. Without this, every edit in dev resets the hall and the
 * seats you were holding vanish mid-demo.
 */
const g = globalThis as typeof globalThis & { __otbMemoryStore?: MemoryStore }

export function memoryStore(): SeatStore {
  g.__otbMemoryStore ??= new MemoryStore()
  return g.__otbMemoryStore
}
