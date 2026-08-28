import { test, describe, mock } from 'node:test'
import assert from 'node:assert/strict'

import { memoryStore } from '../src/lib/store/memory.ts'
import { HOLD_TTL_MS, MAX_SEATS_PER_ORDER } from '../src/lib/catalog.ts'
import type { SeatStore } from '../src/lib/store/types.ts'

/**
 * Tests for the part that is not Next.js.
 *
 * Every claim the README makes about double-booking is asserted here. A seat
 * map that looks right and sells the same seat twice is worse than no seat map,
 * so these are the tests that matter most in the project.
 *
 * All of them run against the in-process driver. The Redis driver implements
 * the same interface and the same semantics with a Lua script; running this
 * suite against it needs a live server, so it is gated behind REDIS_URL rather
 * than skipped silently.
 */

/** A slug with no seed config, so every seat starts free and the maths is clean. */
const SLUG = 'test-event'

function fresh(): SeatStore {
  // The memory store is a module singleton so Fast Refresh cannot wipe a demo.
  // Tests want isolation, so each one works on its own event slug.
  return memoryStore()
}

let counter = 0
const uniqueSlug = () => SLUG + ':' + counter++

describe('atomic seat claims', () => {
  test('two buyers racing for one seat produce exactly one winner', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    // Fire both without awaiting in between. Whatever interleaving the runtime
    // chooses, the claim itself must not yield partway through.
    const [a, b] = await Promise.all([
      store.hold(slug, ['J14'], 'alice'),
      store.hold(slug, ['J14'], 'bob'),
    ])

    const winners = [a, b].filter((r) => r.ok)
    const losers = [a, b].filter((r) => !r.ok)

    assert.equal(winners.length, 1, 'exactly one buyer should get J14')
    assert.equal(losers.length, 1)
    assert.equal(losers[0]!.ok, false)
    if (!losers[0]!.ok) {
      assert.equal(losers[0]!.reason, 'taken')
      assert.deepEqual(losers[0]!.conflicts, ['J14'])
    }
  })

  test('a hundred buyers racing for one seat still produce one winner', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => store.hold(slug, ['A1'], 'buyer-' + i)),
    )

    assert.equal(results.filter((r) => r.ok).length, 1)

    const snapshot = await store.snapshot(slug)
    assert.equal(snapshot.held, 1, 'exactly one seat should be held')
  })

  test('a multi-seat claim is all-or-nothing', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['K13'], 'alice')

    // Bob wants K12 and K13. K13 is gone, so he must get neither - a partial
    // claim would deny K12 to everyone else while giving Bob an order he
    // cannot complete.
    const result = await store.hold(slug, ['K12', 'K13'], 'bob')

    assert.equal(result.ok, false)
    if (!result.ok) assert.deepEqual(result.conflicts, ['K13'])

    const snapshot = await store.snapshot(slug)
    assert.equal(snapshot.held, 1, 'only Alice K13 should be held')

    // And K12 is genuinely still available to somebody else.
    const carol = await store.hold(slug, ['K12'], 'carol')
    assert.equal(carol.ok, true)
  })

  test('re-holding your own seat is idempotent, not a conflict', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['B4'], 'alice')
    const again = await store.hold(slug, ['B4'], 'alice')

    assert.equal(again.ok, true)
    if (again.ok) assert.deepEqual(again.hold.seatIds, ['B4'])
  })

  test('a sold seat can never be claimed again', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['C5'], 'alice')
    const sale = await store.purchase(slug, 'alice', 'ORDER-1')
    assert.equal(sale.ok, true)

    const bob = await store.hold(slug, ['C5'], 'bob')
    assert.equal(bob.ok, false)
    if (!bob.ok) assert.equal(bob.reason, 'taken')
  })
})

describe('per-order limits', () => {
  test('the seat cap is enforced across separate claims', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    for (let i = 1; i <= MAX_SEATS_PER_ORDER; i++) {
      const result = await store.hold(slug, ['D' + i], 'alice')
      assert.equal(result.ok, true, 'seat ' + i + ' should be allowed')
    }

    const overflow = await store.hold(slug, ['D' + (MAX_SEATS_PER_ORDER + 1)], 'alice')
    assert.equal(overflow.ok, false)
    if (!overflow.ok) assert.equal(overflow.reason, 'limit')
  })

  test('the cap counts the whole batch, not one seat at a time', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    const batch = Array.from({ length: MAX_SEATS_PER_ORDER + 1 }, (_, i) => 'E' + (i + 1))
    const result = await store.hold(slug, batch, 'alice')

    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.reason, 'limit')

    const snapshot = await store.snapshot(slug)
    assert.equal(snapshot.held, 0, 'a rejected batch must hold nothing')
  })
})

describe('ownership', () => {
  test('one buyer cannot release another buyer’s seat', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['F6'], 'alice')
    await store.release(slug, ['F6'], 'mallory')

    const snapshot = await store.snapshot(slug)
    assert.equal(snapshot.held, 1, 'Mallory must not be able to free F6')

    const stillAlice = await store.myHold(slug, 'alice')
    assert.deepEqual(stillAlice?.seatIds, ['F6'])
  })

  test('purchase only converts the seats the buyer actually holds', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['G7'], 'alice')
    await store.hold(slug, ['G8'], 'bob')

    const sale = await store.purchase(slug, 'alice', 'ORDER-2')
    assert.equal(sale.ok, true)
    if (sale.ok) assert.deepEqual(sale.seatIds, ['G7'])

    const bobStillHolds = await store.myHold(slug, 'bob')
    assert.deepEqual(bobStillHolds?.seatIds, ['G8'])
  })
})

describe('hold expiry', () => {
  test('a hold lapses on its TTL and the seat returns', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] })

    const store = fresh()
    const slug = uniqueSlug()

    const held = await store.hold(slug, ['H9'], 'alice')
    assert.equal(held.ok, true)

    // Just before the deadline it is still Alice's.
    t.mock.timers.tick(HOLD_TTL_MS - 1000)
    assert.equal((await store.snapshot(slug)).held, 1)
    assert.equal((await store.myHold(slug, 'alice'))?.seatIds.length, 1)

    // Past it, the seat is free and somebody else can take it.
    t.mock.timers.tick(2000)
    assert.equal(await store.myHold(slug, 'alice'), null)
    assert.equal((await store.snapshot(slug)).available > 0, true)

    const bob = await store.hold(slug, ['H9'], 'bob')
    assert.equal(bob.ok, true)
  })

  test('adding a seat does not restart the window', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] })

    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['I10'], 'alice')
    const first = await store.myHold(slug, 'alice')

    t.mock.timers.tick(60_000)
    await store.hold(slug, ['I11'], 'alice')
    const second = await store.myHold(slug, 'alice')

    assert.equal(
      second?.expiresAt,
      first?.expiresAt,
      'a buyer must not be able to hold seats indefinitely by adding one',
    )
  })

  test('an expired hold cannot be purchased', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] })

    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['L12'], 'alice')
    t.mock.timers.tick(HOLD_TTL_MS + 1000)

    const sale = await store.purchase(slug, 'alice', 'ORDER-3')
    assert.equal(sale.ok, false)
    if (!sale.ok) assert.ok(['expired', 'empty'].includes(sale.reason))
  })

  test('a hold may be extended exactly once', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] })

    const store = fresh()
    const slug = uniqueSlug()

    await store.hold(slug, ['M13'], 'alice')
    const original = (await store.myHold(slug, 'alice'))!.expiresAt

    t.mock.timers.tick(60_000)
    const extended = await store.extend(slug, 'alice')
    assert.ok(extended!.expiresAt > original, 'first extension should move the deadline')

    t.mock.timers.tick(60_000)
    const again = await store.extend(slug, 'alice')
    assert.equal(
      again!.expiresAt,
      extended!.expiresAt,
      'a second extension must be refused',
    )
  })
})

describe('broadcast', () => {
  test('subscribers are told which seats changed and who caused it', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    const seen: { seat: string; state: string; origin?: string }[] = []
    const unsubscribe = store.subscribe(slug, (event) => {
      for (const change of event.changes) {
        seen.push({ ...change, origin: event.origin })
      }
    })

    await store.hold(slug, ['N14'], 'alice')
    await store.release(slug, ['N14'], 'alice')

    unsubscribe()

    assert.deepEqual(
      seen.map((s) => s.state),
      ['held', 'available'],
    )
    assert.equal(seen[0]!.origin, 'alice')
  })

  test('unsubscribing actually stops delivery', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    let count = 0
    const unsubscribe = store.subscribe(slug, () => {
      count++
    })
    await store.hold(slug, ['O15'], 'alice')
    const afterFirst = count

    unsubscribe()
    await store.hold(slug, ['O16'], 'bob')

    assert.equal(count, afterFirst, 'no events after unsubscribe')
  })
})

describe('orders', () => {
  test('an order is readable back and indexed by email', async () => {
    const store = fresh()
    const slug = uniqueSlug()

    await store.putOrder({
      id: 'OTB-TEST',
      slug,
      sessionId: 'alice',
      seatIds: ['P1'],
      name: 'A Buyer',
      email: 'Buyer@Example.com',
      faceCents: 3500,
      feeCents: 400,
      totalCents: 3900,
      createdAt: 0,
    })

    assert.equal((await store.getOrder('OTB-TEST'))?.id, 'OTB-TEST')

    // Case-insensitive, because the box-office rule is one order per person.
    const found = await store.findOrderByEmail(slug, 'buyer@example.com')
    assert.equal(found?.id, 'OTB-TEST')
  })
})

// Keep the mock registry tidy between files.
mock.reset()
