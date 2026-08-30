import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { SEED_CONFIG, seedPlan } from '../src/lib/store/seed.ts'
import { SEAT_COUNT } from '../src/lib/venue.ts'

/**
 * Every configured event has to seed without throwing.
 *
 * This exists because it didn't, and nothing noticed. The draft event asks for
 * a completely empty hall, the release pass walked past the end of its
 * candidate list, and the resulting TypeError happened inside a Suspense
 * boundary - so the page still rendered its shell, the end-to-end tests still
 * passed on their text assertions, and the only symptom was a seat grid that
 * quietly never arrived.
 *
 * Asserting on the shape of the output rather than just "no throw" is the
 * point: a seed that silently produces the wrong hall is the same class of bug.
 */
describe('seed plans', () => {
  for (const [slug, cfg] of Object.entries(SEED_CONFIG)) {
    test(slug + ' seeds a complete, correctly-sized hall', () => {
      const plan = seedPlan(cfg)

      assert.equal(plan.states.size, SEAT_COUNT, 'every seat needs a state')

      const counts = { available: 0, held: 0, sold: 0 }
      for (const state of plan.states.values()) counts[state]++

      assert.equal(
        counts.available + counts.held + counts.sold,
        SEAT_COUNT,
        'states must account for the whole hall',
      )
      assert.equal(counts.available, cfg.targetAvailable, 'availability target')
      assert.equal(counts.held, cfg.targetHeld, 'hold target')

      // Every held seat needs a TTL, or it would never lapse.
      assert.equal(plan.holdTtl.size, counts.held)
      for (const ttl of plan.holdTtl.values()) {
        assert.ok(ttl > 0, 'a seeded hold needs a positive TTL')
      }
    })
  }

  test('the generator is deterministic', () => {
    const cfg = SEED_CONFIG['nils-frahm-solo-piano']!
    const a = seedPlan(cfg)
    const b = seedPlan(cfg)
    assert.deepEqual([...a.states.entries()], [...b.states.entries()])
  })

  test('it survives targets it cannot possibly meet', () => {
    // Asking for more free seats than the hall has must clamp, not throw.
    const plan = seedPlan({ seed: 1, targetAvailable: 9999, targetHeld: 9999 })
    assert.equal(plan.states.size, SEAT_COUNT)

    let available = 0
    for (const state of plan.states.values()) if (state === 'available') available++
    assert.equal(available, SEAT_COUNT, 'clamped to the whole hall')
  })
})
