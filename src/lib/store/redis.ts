/**
 * Redis seat store. The driver that survives more than one instance.
 *
 * The memory driver's correctness rests on Node running one event loop. Once
 * there are two processes that argument is void. This driver moves the critical
 * section somewhere both processes can share: a Lua script, which Redis runs
 * atomically against a single keyspace. No other command interleaves with it.
 *
 * ## Key layout
 *
 *   otb:{slug}:sold        HASH   seatId -> orderId          (terminal)
 *   otb:{slug}:h:<seat>    STRING sessionId, PX = hold TTL
 *   otb:{slug}:w:<sid>     STRING "0"|"1" (extended), PX = the hold window
 *   otb:{slug}:s:<sid>     SET    seatIds this session holds, PX = same window
 *   otb:{slug}:v           STRING monotonic version counter
 *
 * Every key carries the `{slug}` hash tag, so in Redis Cluster the whole event
 * lands in one slot and a multi-key script over it is legal. Each seat's hold
 * key is passed in KEYS rather than built inside the script, which keeps it
 * correct under Cluster's key declaration rules rather than merely working.
 *
 * ## Why a script and not SET NX PX per seat
 *
 * `SET NX PX` alone is the right primitive for *one* seat. An order is up to
 * six, and it has to be all-or-nothing: six independent SET NX calls can leave
 * a buyer holding four of the six they asked for, having denied two other
 * buyers in the process. The script does the read phase for all six first and
 * only then writes, so a partial claim is not representable.
 */

import type Redis from 'ioredis'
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

/**
 * KEYS[1] sold hash, KEYS[2] window, KEYS[3] session set, KEYS[4..] hold keys
 * ARGV[1] sessionId, ARGV[2] fresh TTL ms, ARGV[3] max seats, ARGV[4..] seatIds
 *
 * Returns {1, remainingMs} on success, {0, conflictSeat...} on contention,
 * {2} when the order would exceed the per-order cap.
 */
const CLAIM_LUA = `
local sid = ARGV[1]
local ttl = tonumber(ARGV[2])
local maxSeats = tonumber(ARGV[3])
local n = #KEYS - 3
local soldKey, winKey, setKey = KEYS[1], KEYS[2], KEYS[3]

local remaining = redis.call('PTTL', winKey)
local fresh = false
if remaining < 0 then
  remaining = ttl
  fresh = true
end

local current = redis.call('SCARD', setKey)
local adding = 0
for i = 1, n do
  if redis.call('SISMEMBER', setKey, ARGV[3 + i]) == 0 then
    adding = adding + 1
  end
end
if current + adding > maxSeats then
  return {2}
end

local conflicts = {}
for i = 1, n do
  local seat = ARGV[3 + i]
  if redis.call('HEXISTS', soldKey, seat) == 1 then
    conflicts[#conflicts + 1] = seat
  else
    local cur = redis.call('GET', KEYS[3 + i])
    if cur and cur ~= sid then
      conflicts[#conflicts + 1] = seat
    end
  end
end
if #conflicts > 0 then
  local out = {0}
  for i = 1, #conflicts do out[#out + 1] = conflicts[i] end
  return out
end

if fresh then
  redis.call('SET', winKey, '0', 'PX', remaining)
end
for i = 1, n do
  redis.call('SET', KEYS[3 + i], sid, 'PX', remaining)
  redis.call('SADD', setKey, ARGV[3 + i])
end
redis.call('PEXPIRE', setKey, remaining)
return {1, remaining}
`

/**
 * KEYS[1] sold hash, KEYS[2] window, KEYS[3] session set, KEYS[4..] hold keys
 * ARGV[1] sessionId, ARGV[2] orderId, ARGV[3..] seatIds
 */
const PURCHASE_LUA = `
local sid = ARGV[1]
local orderId = ARGV[2]
local n = #KEYS - 3
if n == 0 then return {0, 'empty'} end
if redis.call('PTTL', KEYS[2]) < 0 then return {0, 'expired'} end
for i = 1, n do
  local cur = redis.call('GET', KEYS[3 + i])
  if not cur or cur ~= sid then return {0, 'expired'} end
end
for i = 1, n do
  redis.call('HSET', KEYS[1], ARGV[2 + i], orderId)
  redis.call('DEL', KEYS[3 + i])
end
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
return {1}
`

/**
 * Bump the version and publish the event carrying it, in one call.
 *
 * Two reasons this is a script rather than an INCR followed by a PUBLISH.
 * It halves the round trips on the hottest path in the app, and it closes a
 * real gap: with two separate commands, another instance can INCR in between,
 * and the two events then reach subscribers carrying versions in the wrong
 * order - which is exactly what the client's `version <= state.version` guard
 * throws away.
 *
 * KEYS[1] version counter. ARGV[1] channel, ARGV[2] event JSON without version.
 */
const BUMP_PUBLISH_LUA = `
local version = redis.call('INCR', KEYS[1])
local payload = cjson.decode(ARGV[2])
payload.version = version
redis.call('PUBLISH', ARGV[1], cjson.encode(payload))
return version
`

/** KEYS[1] window, KEYS[2] session set, KEYS[3..] hold keys. ARGV[1] ttl ms. */
const EXTEND_LUA = `
local ttl = tonumber(ARGV[1])
if redis.call('PTTL', KEYS[1]) < 0 then return {0} end
if redis.call('GET', KEYS[1]) == '1' then return {0} end
redis.call('SET', KEYS[1], '1', 'PX', ttl)
redis.call('PEXPIRE', KEYS[2], ttl)
for i = 3, #KEYS do
  redis.call('PEXPIRE', KEYS[i], ttl)
end
return {1, ttl}
`

const ns = (slug: string) => 'otb:{' + slug + '}'
const soldKey = (slug: string) => ns(slug) + ':sold'
const holdKey = (slug: string, seat: string) => ns(slug) + ':h:' + seat
const winKey = (slug: string, sid: string) => ns(slug) + ':w:' + sid
const setKey = (slug: string, sid: string) => ns(slug) + ':s:' + sid
const verKey = (slug: string) => ns(slug) + ':v'
const seededKey = (slug: string) => ns(slug) + ':seeded'
const channel = (slug: string) => 'otb:ev:' + slug

class RedisStore implements SeatStore {
  readonly driver = 'redis' as const

  private listeners = new Map<string, Set<(e: StoreEvent) => void>>()
  private subscribed = new Set<string>()
  private seeding = new Map<string, Promise<void>>()

  // Plain fields rather than TypeScript parameter properties. Parameter
  // properties are one of the few TS features that require real emit rather
  // than type erasure, so they cannot be loaded by anything that only strips
  // types - including Node's own `--experimental-strip-types`, which is what
  // the test runner uses. SWC compiles them happily, so the app never notices
  // and only the tests break, which is the worst way to find out.
  private pub: Redis
  private sub: Redis

  constructor(pub: Redis, sub: Redis) {
    this.pub = pub
    this.sub = sub

    this.sub.on('message', (ch: string, payload: string) => {
      const slug = ch.slice('otb:ev:'.length)
      const set = this.listeners.get(slug)
      if (!set) return
      let parsed: StoreEvent
      try {
        parsed = JSON.parse(payload) as StoreEvent
      } catch {
        return
      }
      for (const listener of set) {
        try {
          listener(parsed)
        } catch {
          // A broken subscriber must never take down the connection.
        }
      }
    })
  }

  // ------------------------------------------------------------------ seeding

  /**
   * Seed once per event, ever. `SET NX` on a marker key elects exactly one
   * instance to do it, so booting three replicas at once cannot triple-write.
   */
  private async seed(slug: string): Promise<void> {
    const inflight = this.seeding.get(slug)
    if (inflight) return inflight

    const run = (async () => {
      const won = await this.pub.set(seededKey(slug), '1', 'NX')
      if (won !== 'OK') return

      const cfg = SEED_CONFIG[slug]
      if (!cfg) return
      const plan = seedPlan(cfg)

      const pipe = this.pub.pipeline()
      let n = 0
      for (const [seatId, state] of plan.states) {
        if (state === 'sold') {
          pipe.hset(soldKey(slug), seatId, 'seed')
        } else if (state === 'held') {
          const sid = 'seed:' + slug + ':' + n++
          const ttl = plan.holdTtl.get(seatId) ?? HOLD_TTL_MS
          pipe.set(holdKey(slug, seatId), sid, 'PX', ttl)
          pipe.set(winKey(slug, sid), '0', 'PX', ttl)
          pipe.sadd(setKey(slug, sid), seatId)
          pipe.pexpire(setKey(slug, sid), ttl)
        }
      }
      pipe.set(verKey(slug), '1')
      await pipe.exec()
    })()

    this.seeding.set(slug, run)
    return run
  }

  private async bump(slug: string): Promise<number> {
    return this.pub.incr(verKey(slug))
  }

  private async publish(e: StoreEvent) {
    await this.pub.publish(channel(e.slug), JSON.stringify(e))
  }

  // -------------------------------------------------------------------- reads

  async snapshot(slug: string): Promise<Snapshot> {
    await this.seed(slug)

    const [sold, holders, version] = await Promise.all([
      this.pub.hkeys(soldKey(slug)),
      this.pub.mget(...SEAT_IDS.map((s) => holdKey(slug, s))),
      this.pub.get(verKey(slug)),
    ])

    const soldSet = new Set(sold)
    let available = 0
    let held = 0
    let soldCount = 0
    let codes = ''

    SEAT_IDS.forEach((seatId, i) => {
      let st: SeatState
      if (soldSet.has(seatId)) st = 'sold'
      else if (holders[i]) st = 'held'
      else st = 'available'
      codes += CODE[st]
      if (st === 'available') available++
      else if (st === 'held') held++
      else soldCount++
    })

    return {
      slug,
      codes,
      available,
      held,
      sold: soldCount,
      version: Number(version ?? 1),
      at: Date.now(),
    }
  }

  private async ownedSeats(slug: string, sessionId: string): Promise<string[]> {
    const members = await this.pub.smembers(setKey(slug, sessionId))
    if (members.length === 0) return []
    const order = new Map(SEAT_IDS.map((id, i) => [id, i]))
    return members.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  }

  async myHold(slug: string, sessionId: string): Promise<Hold | null> {
    await this.seed(slug)
    const [pttl, extended] = await Promise.all([
      this.pub.pttl(winKey(slug, sessionId)),
      this.pub.get(winKey(slug, sessionId)),
    ])
    if (pttl < 0) return null
    const seatIds = await this.ownedSeats(slug, sessionId)
    if (seatIds.length === 0) return null
    return {
      slug,
      sessionId,
      seatIds,
      expiresAt: Date.now() + pttl,
      extended: extended === '1',
    }
  }

  // --------------------------------------------------------------- mutations

  async hold(slug: string, seatIds: string[], sessionId: string): Promise<HoldResult> {
    await this.seed(slug)

    // On-sale policy is enforced by the action layer, not here. See memory.ts.
    for (const seatId of seatIds) {
      if (!SEAT_IDS.includes(seatId)) {
        return {
          ok: false,
          reason: 'unknown-seat',
          conflicts: [seatId],
          message: 'Seat ' + seatId + ' is not in this hall.',
        }
      }
    }

    const keys = [
      soldKey(slug),
      winKey(slug, sessionId),
      setKey(slug, sessionId),
      ...seatIds.map((s) => holdKey(slug, s)),
    ]
    const args = [sessionId, String(HOLD_TTL_MS), String(MAX_SEATS_PER_ORDER), ...seatIds]

    const raw = (await this.pub.eval(
      CLAIM_LUA,
      keys.length,
      ...keys,
      ...args,
    )) as (number | string)[]

    if (raw[0] === 2) {
      return {
        ok: false,
        reason: 'limit',
        conflicts: [],
        message: 'Maximum ' + MAX_SEATS_PER_ORDER + ' seats per order.',
      }
    }
    if (raw[0] === 0) {
      const conflicts = raw.slice(1).map(String)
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

    const remaining = Number(raw[1] ?? HOLD_TTL_MS)

    // Everything left to do in one round trip. Sequentially this was an INCR,
    // a PUBLISH, an SMEMBERS and a GET - four waits on a hosted Redis, on the
    // path a buyer takes every time they click a seat.
    const tail = await this.pub
      .pipeline()
      .eval(
        BUMP_PUBLISH_LUA,
        1,
        verKey(slug),
        channel(slug),
        JSON.stringify({
          slug,
          changes: seatIds.map((seat) => ({ seat, state: 'held' })),
          origin: sessionId,
        }),
      )
      .smembers(setKey(slug, sessionId))
      .get(winKey(slug, sessionId))
      .exec()

    const owned = ((tail?.[1]?.[1] as string[]) ?? []).sort(
      (a, b) => SEAT_IDS.indexOf(a) - SEAT_IDS.indexOf(b),
    )

    return {
      ok: true,
      hold: {
        slug,
        sessionId,
        seatIds: owned,
        expiresAt: Date.now() + remaining,
        extended: tail?.[2]?.[1] === '1',
      },
    }
  }

  async release(slug: string, seatIds: string[], sessionId: string): Promise<void> {
    const pipe = this.pub.pipeline()
    for (const seatId of seatIds) {
      // Only delete a hold this session actually owns. A blind DEL would let
      // one buyer release another buyer's seat.
      pipe.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) return 1 end return 0",
        1,
        holdKey(slug, seatId),
        sessionId,
      )
      pipe.srem(setKey(slug, sessionId), seatId)
    }
    const results = await pipe.exec()

    const changes: SeatChange[] = []
    seatIds.forEach((seat, i) => {
      const res = results?.[i * 2]?.[1]
      if (res === 1) changes.push({ seat, state: 'available' })
    })

    if ((await this.pub.scard(setKey(slug, sessionId))) === 0) {
      await this.pub.del(winKey(slug, sessionId))
    }
    if (changes.length > 0) {
      const version = await this.bump(slug)
      await this.publish({ slug, version, changes, origin: sessionId })
    }
  }

  async extend(slug: string, sessionId: string): Promise<Hold | null> {
    const seatIds = await this.ownedSeats(slug, sessionId)
    if (seatIds.length === 0) return null
    const keys = [
      winKey(slug, sessionId),
      setKey(slug, sessionId),
      ...seatIds.map((s) => holdKey(slug, s)),
    ]
    await this.pub.eval(EXTEND_LUA, keys.length, ...keys, String(HOLD_TTL_MS))
    return this.myHold(slug, sessionId)
  }

  async purchase(
    slug: string,
    sessionId: string,
    orderId: string,
  ): Promise<PurchaseResult> {
    const seatIds = await this.ownedSeats(slug, sessionId)
    if (seatIds.length === 0) {
      return { ok: false, reason: 'empty', message: 'No seats are being held.' }
    }

    const keys = [
      soldKey(slug),
      winKey(slug, sessionId),
      setKey(slug, sessionId),
      ...seatIds.map((s) => holdKey(slug, s)),
    ]
    const raw = (await this.pub.eval(
      PURCHASE_LUA,
      keys.length,
      ...keys,
      sessionId,
      orderId,
      ...seatIds,
    )) as (number | string)[]

    if (raw[0] === 0) {
      return {
        ok: false,
        reason: raw[1] === 'empty' ? 'empty' : 'expired',
        message:
          raw[1] === 'empty'
            ? 'No seats are being held.'
            : 'The hold expired before payment completed.',
      }
    }

    const version = await this.bump(slug)
    await this.publish({
      slug,
      version,
      changes: seatIds.map((seat) => ({ seat, state: 'sold' as const })),
      origin: sessionId,
    })
    return { ok: true, orderId, seatIds }
  }

  // ------------------------------------------------------------------ orders

  async putOrder(order: Order): Promise<void> {
    // Orders outlive holds by a long way; in a real deployment this is the one
    // write that belongs in Postgres rather than Redis.
    const ttl = 60 * 60 * 24 * 30
    await this.pub
      .pipeline()
      .set('otb:order:' + order.id, JSON.stringify(order), 'EX', ttl)
      .set(
        'otb:orderidx:' + order.slug + ':' + order.email.toLowerCase(),
        order.id,
        'EX',
        ttl,
      )
      .exec()
  }

  async findOrderByEmail(slug: string, email: string): Promise<Order | null> {
    const id = await this.pub.get('otb:orderidx:' + slug + ':' + email.toLowerCase())
    return id ? this.getOrder(id) : null
  }

  async getOrder(id: string): Promise<Order | null> {
    const raw = await this.pub.get('otb:order:' + id)
    if (!raw) return null
    try {
      return JSON.parse(raw) as Order
    } catch {
      return null
    }
  }

  // ----------------------------------------------------------------- pub/sub

  subscribe(slug: string, listener: (e: StoreEvent) => void): () => void {
    let set = this.listeners.get(slug)
    if (!set) {
      set = new Set()
      this.listeners.set(slug, set)
    }
    set.add(listener)

    if (!this.subscribed.has(slug)) {
      this.subscribed.add(slug)
      void this.sub.subscribe(channel(slug))
    }
    void this.seed(slug)

    const bucket = set
    return () => {
      bucket.delete(listener)
    }
  }

  async ready(): Promise<void> {
    await this.pub.ping()
  }

  async close(): Promise<void> {
    this.listeners.clear()
    this.subscribed.clear()
    await Promise.allSettled([this.pub.quit(), this.sub.quit()])
  }
}

const g = globalThis as typeof globalThis & { __otbRedisStore?: SeatStore }

export async function redisStore(url: string): Promise<SeatStore> {
  if (g.__otbRedisStore) return g.__otbRedisStore

  const { default: IORedis } = await import('ioredis')
  const pub = new IORedis(url, { maxRetriesPerRequest: 3, lazyConnect: false })
  const sub = new IORedis(url, { maxRetriesPerRequest: 3, lazyConnect: false })

  const store = new RedisStore(pub, sub)
  g.__otbRedisStore = store
  return store
}
