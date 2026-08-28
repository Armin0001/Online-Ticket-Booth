import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { signAdmission, verifyAdmission } from '../src/lib/queue.ts'
import { EVENTS } from '../src/lib/catalog.ts'

/**
 * `proxy.ts` carries its own copy of the admission-token logic, because the
 * Next.js docs are explicit that proxy must not depend on the app's modules or
 * shared state - it may be deployed to a CDN, separately from the server bundle.
 *
 * Duplicated code that must agree is duplicated code that will eventually
 * disagree, so these tests pin the two together. They are the reason the
 * comment in `proxy.ts` can claim the lists are kept in sync.
 */

const proxySource = readFileSync(
  fileURLToPath(new URL('../src/proxy.ts', import.meta.url)),
  'utf8',
)

describe('admission tokens', () => {
  test('a freshly signed token verifies', async () => {
    const token = await signAdmission('nils-frahm-solo-piano')
    assert.equal(await verifyAdmission(token, 'nils-frahm-solo-piano'), true)
  })

  test('a token for one event does not admit you to another', async () => {
    const token = await signAdmission('nils-frahm-solo-piano')
    assert.equal(await verifyAdmission(token, 'kaveh-mirzaei-quartet'), false)
  })

  test('a tampered signature is rejected', async () => {
    const token = await signAdmission('nils-frahm-solo-piano')
    const parts = token.split('.')
    parts[3] = 'x'.repeat(parts[3]!.length)
    assert.equal(
      await verifyAdmission(parts.join('.'), 'nils-frahm-solo-piano'),
      false,
    )
  })

  test('extending the expiry without re-signing is rejected', async () => {
    const token = await signAdmission('nils-frahm-solo-piano')
    const parts = token.split('.')
    parts[1] = String(Number(parts[1]) + 60 * 60 * 1000)
    assert.equal(
      await verifyAdmission(parts.join('.'), 'nils-frahm-solo-piano'),
      false,
    )
  })

  test('an expired token is rejected', async () => {
    const token = await signAdmission('nils-frahm-solo-piano', -1000)
    assert.equal(await verifyAdmission(token, 'nils-frahm-solo-piano'), false)
  })

  test('garbage is rejected rather than throwing', async () => {
    for (const bad of ['', 'a.b.c', 'a.b.c.d.e', 'not-a-token']) {
      assert.equal(await verifyAdmission(bad, 'nils-frahm-solo-piano'), false)
    }
  })

  test('the token has the four-part shape proxy.ts parses', async () => {
    const token = await signAdmission('nils-frahm-solo-piano')
    const parts = token.split('.')

    assert.equal(parts.length, 4, 'proxy.ts asserts parts.length === 4')
    assert.equal(parts[0], 'nils-frahm-solo-piano')
    assert.ok(Number.isFinite(Number(parts[1])), 'proxy.ts calls Number() on part 2')
    assert.match(parts[3]!, /^[A-Za-z0-9_-]+$/, 'base64url, no padding')
  })
})

describe('proxy.ts stays in step with the catalogue', () => {
  test('the queued-slug list matches the events marked queued', () => {
    const block = /const QUEUED_SLUGS = new Set\(\[([^\]]*)\]\)/.exec(proxySource)
    assert.ok(block, 'could not find QUEUED_SLUGS in proxy.ts')

    const inProxy = [...block[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    const inCatalog = EVENTS.filter((e) => e.queued)
      .map((e) => e.slug)
      .sort()

    assert.deepEqual(
      inProxy,
      inCatalog,
      'proxy.ts QUEUED_SLUGS has drifted from catalog.ts — update both',
    )
  })

  test('proxy.ts uses the same cookie names as the app', () => {
    assert.match(proxySource, /const SESSION_COOKIE = 'otb_sid'/)
    assert.match(proxySource, /const QUEUE_COOKIE = 'otb_queue'/)
  })

  test('proxy.ts imports nothing from the app bundle', () => {
    const imports = [...proxySource.matchAll(/^import .*?from '([^']+)'/gm)].map(
      (m) => m[1]!,
    )
    for (const specifier of imports) {
      assert.ok(
        specifier === 'next/server',
        'proxy.ts must stay self-contained; found an import of ' + specifier,
      )
    }
  })
})
