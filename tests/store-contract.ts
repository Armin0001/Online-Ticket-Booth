import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { HOLD_TTL_MS, MAX_SEATS_PER_ORDER } from '../src/lib/catalog.ts'
import type { SeatStore, StoreEvent } from '../src/lib/store/types.ts'

/**
 * The seat store contract.
 *
 * Both drivers claim to be interchangeable, so both are held to exactly the
 * same assertions. That claim is the entire reason the Redis driver exists: the
 * in-process one is correct only while there is one process, and the moment
 * that stops being true you need the other one to behave identically.
 *
 * Running this file against only one driver would prove the interface compiles,
 * not that the two agree. So it takes a factory and gets run twice.
 *
 * Everything here uses a real clock and a short `OTB_HOLD_TTL_MS`, because
 * Redis expires keys on its own clock and no amount of faking timers in Node
 * will convince it otherwise.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Poll until a condition holds. Redis pub/sub is not synchronous. */
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return false
}

export function runStoreContract(
  driverName: string,
  makeStore: () => Promise<SeatStore>,
) {
  // Unique per run, so repeated runs against a persistent Redis never collide.
  const run = Date.now().toString(36)
  let counter = 0
  const uniqueSlug = () => 'contract-' + run + '-' + counter++

  describe(driverName + ': atomic seat claims', () => {
    test('two buyers racing for one seat produce exactly one winner', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      const [a, b] = await Promise.all([
        store.hold(slug, ['J14'], 'alice'),
        store.hold(slug, ['J14'], 'bob'),
      ])

      const winners = [a, b].filter((r) => r.ok)
      const losers = [a, b].filter((r) => !r.ok)

      assert.equal(winners.length, 1, 'exactly one buyer should get J14')
      assert.equal(losers.length, 1)
      const loser = losers[0]!
      assert.equal(loser.ok, false)
      if (!loser.ok) {
        assert.equal(loser.reason, 'taken')
        assert.deepEqual(loser.conflicts, ['J14'])
      }
    })

    test('a hundred buyers racing for one seat still produce one winner', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      const results = await Promise.all(
        Array.from({ length: 100 }, (_, i) => store.hold(slug, ['A1'], 'buyer-' + i)),
      )

      assert.equal(results.filter((r) => r.ok).length, 1)
      assert.equal((await store.snapshot(slug)).held, 1)
    })

    test('a multi-seat claim is all-or-nothing', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['K13'], 'alice')

      // Bob wants K12 and K13. K13 is gone, so he must get neither: a partial
      // claim would deny K12 to everyone else while giving Bob an order he
      // cannot complete.
      const result = await store.hold(slug, ['K12', 'K13'], 'bob')
      assert.equal(result.ok, false)
      if (!result.ok) assert.deepEqual(result.conflicts, ['K13'])

      assert.equal((await store.snapshot(slug)).held, 1, 'only K13 should be held')

      // K12 is genuinely still available to somebody else.
      assert.equal((await store.hold(slug, ['K12'], 'carol')).ok, true)
    })

    test('re-holding your own seat is idempotent, not a conflict', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['B4'], 'alice')
      const again = await store.hold(slug, ['B4'], 'alice')

      assert.equal(again.ok, true)
      if (again.ok) assert.deepEqual(again.hold.seatIds, ['B4'])
    })

    test('a sold seat can never be claimed again', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['C5'], 'alice')
      assert.equal((await store.purchase(slug, 'alice', 'ORDER-1')).ok, true)

      const bob = await store.hold(slug, ['C5'], 'bob')
      assert.equal(bob.ok, false)
      if (!bob.ok) assert.equal(bob.reason, 'taken')
    })
  })

  describe(driverName + ': per-order limits', () => {
    test('the seat cap is enforced across separate claims', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      for (let i = 1; i <= MAX_SEATS_PER_ORDER; i++) {
        assert.equal((await store.hold(slug, ['D' + i], 'alice')).ok, true)
      }

      // Check the precondition before asserting the cap.
      //
      // Against a hosted Redis these six claims cost real network time, and if
      // the (deliberately short) test window lapses partway through, the buyer
      // no longer holds six seats and the seventh is legitimately allowed. That
      // is a slow environment, not a broken cap, and it should say so rather
      // than failing as if the limit were unenforced.
      const before = await store.myHold(slug, 'alice')
      assert.equal(
        before?.seatIds.length,
        MAX_SEATS_PER_ORDER,
        'the hold window lapsed mid-test - raise OTB_HOLD_TTL_MS for this store',
      )

      const overflow = await store.hold(
        slug,
        ['D' + (MAX_SEATS_PER_ORDER + 1)],
        'alice',
      )
      assert.equal(overflow.ok, false)
      if (!overflow.ok) assert.equal(overflow.reason, 'limit')
    })

    test('the cap counts the whole batch, not one seat at a time', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      const batch = Array.from(
        { length: MAX_SEATS_PER_ORDER + 1 },
        (_, i) => 'E' + (i + 1),
      )
      const result = await store.hold(slug, batch, 'alice')

      assert.equal(result.ok, false)
      if (!result.ok) assert.equal(result.reason, 'limit')
      assert.equal(
        (await store.snapshot(slug)).held,
        0,
        'a rejected batch must hold nothing',
      )
    })
  })

  describe(driverName + ': ownership', () => {
    test('one buyer cannot release another buyer’s seat', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['F6'], 'alice')
      await store.release(slug, ['F6'], 'mallory')

      assert.equal((await store.snapshot(slug)).held, 1, 'Mallory must not free F6')
      assert.deepEqual((await store.myHold(slug, 'alice'))?.seatIds, ['F6'])
    })

    test('purchase only converts the seats the buyer actually holds', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['G7'], 'alice')
      await store.hold(slug, ['G8'], 'bob')

      const sale = await store.purchase(slug, 'alice', 'ORDER-2')
      assert.equal(sale.ok, true)
      if (sale.ok) assert.deepEqual(sale.seatIds, ['G7'])

      assert.deepEqual((await store.myHold(slug, 'bob'))?.seatIds, ['G8'])
    })
  })

  describe(driverName + ': hold expiry', () => {
    test('a hold lapses on its TTL and the seat returns', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      assert.equal((await store.hold(slug, ['H9'], 'alice')).ok, true)
      assert.equal((await store.snapshot(slug)).held, 1)

      // Wait out the (deliberately short) window, plus slack for the sweeper.
      await sleep(HOLD_TTL_MS + 1400)

      assert.equal(await store.myHold(slug, 'alice'), null, 'hold should have lapsed')
      assert.equal((await store.snapshot(slug)).held, 0)

      // And somebody else can now take it.
      assert.equal((await store.hold(slug, ['H9'], 'bob')).ok, true)
    })

    test('adding a seat does not restart the window', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['I10'], 'alice')
      const first = await store.myHold(slug, 'alice')

      await sleep(400)
      await store.hold(slug, ['I11'], 'alice')
      const second = await store.myHold(slug, 'alice')

      assert.ok(first && second)
      // Redis reports the deadline from a live PTTL, so allow a little drift;
      // what must not happen is the deadline moving *outwards*.
      assert.ok(
        second.expiresAt <= first.expiresAt + 50,
        'a buyer must not extend a hold indefinitely by adding seats',
      )
      assert.equal(second.seatIds.length, 2)
    })

    test('an expired hold cannot be purchased', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['L12'], 'alice')
      await sleep(HOLD_TTL_MS + 1400)

      const sale = await store.purchase(slug, 'alice', 'ORDER-3')
      assert.equal(sale.ok, false)
      if (!sale.ok) assert.ok(['expired', 'empty'].includes(sale.reason))
    })

    test('a hold may be extended exactly once', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      await store.hold(slug, ['M13'], 'alice')
      const original = (await store.myHold(slug, 'alice'))!.expiresAt

      await sleep(400)
      const extended = await store.extend(slug, 'alice')
      assert.ok(extended)
      assert.ok(
        extended.expiresAt > original,
        'the first extension should move the deadline out',
      )

      await sleep(400)
      const again = await store.extend(slug, 'alice')
      assert.ok(again)
      assert.ok(
        again.expiresAt <= extended.expiresAt + 50,
        'a second extension must be refused',
      )
    })
  })

  describe(driverName + ': broadcast', () => {
    test('subscribers are told which seats changed and who caused it', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      const seen: StoreEvent[] = []
      const unsubscribe = store.subscribe(slug, (e) => seen.push(e))

      await store.hold(slug, ['N14'], 'alice')
      await waitFor(() => seen.some((e) => e.changes.some((c) => c.state === 'held')))

      await store.release(slug, ['N14'], 'alice')
      await waitFor(() =>
        seen.some((e) => e.changes.some((c) => c.state === 'available')),
      )

      unsubscribe()

      const states = seen.flatMap((e) => e.changes.map((c) => c.state))
      assert.ok(states.includes('held'), 'a hold should be broadcast')
      assert.ok(states.includes('available'), 'a release should be broadcast')

      const heldEvent = seen.find((e) => e.changes.some((c) => c.state === 'held'))
      assert.equal(heldEvent?.origin, 'alice', 'the event names who caused it')
    })

    test('unsubscribing actually stops delivery', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()

      let count = 0
      const unsubscribe = store.subscribe(slug, () => {
        count++
      })

      await store.hold(slug, ['O15'], 'alice')
      await waitFor(() => count > 0)
      const afterFirst = count

      unsubscribe()
      await store.hold(slug, ['O16'], 'bob')
      await sleep(300)

      assert.equal(count, afterFirst, 'no events after unsubscribe')
    })
  })

  describe(driverName + ': orders', () => {
    test('an order is readable back and indexed by email', async () => {
      const store = await makeStore()
      const slug = uniqueSlug()
      const id = 'OTB-' + run.toUpperCase() + counter

      await store.putOrder({
        id,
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

      assert.equal((await store.getOrder(id))?.id, id)

      // Case-insensitive, because the rule is one order per person per show.
      assert.equal((await store.findOrderByEmail(slug, 'buyer@example.com'))?.id, id)
      assert.equal(await store.findOrderByEmail(slug, 'someone@else.com'), null)
    })
  })
}
