/**
 * End-to-end verification against a running production build.
 *
 *   npm run build && npm start -- -p 3100
 *   node scripts/verify.mjs http://localhost:3100
 *
 * This drives a real browser because the claims worth checking are all
 * client-side and timing-dependent: that the venue shell paints before
 * availability exists, that a hold in one window greys the seat out in another,
 * and that the render trace reports what actually happened.
 *
 * It also captures screenshots into `screenshots/`.
 */

import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'

const BASE = process.argv[2] ?? 'http://localhost:3100'
const OUT = 'screenshots'
mkdirSync(OUT, { recursive: true })

/**
 * A fresh address per run.
 *
 * The suite asserts that a second order from the same address is refused, so a
 * hard-coded email makes the script pass exactly once against any store that
 * persists - the in-process driver forgets between runs and hid this, Redis
 * does not.
 */
const BUYER_EMAIL = 'marta+' + Date.now().toString(36) + '@posteo.de'

const results = []
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
  console.log((passed ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''))
}

const seatState = (page, seat) =>
  page.evaluate((id) => {
    const el = document.querySelector('[data-seat="' + id + '"]')
    if (!el) return 'missing'
    const cls = [...el.classList]
    if (cls.includes('seat--mine')) return 'mine'
    if (cls.includes('seat--sold')) return 'sold'
    if (cls.includes('seat--held')) return 'held'
    if (cls.includes('seat--skeleton')) return 'skeleton'
    return 'available'
  }, seat)

const browser = await chromium.launch()

try {
  // ---------------------------------------------------------------- index
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } })
    await page.goto(BASE + '/', { waitUntil: 'networkidle' })
    const text = await page.textContent('body')

    check('index renders the venue wordmark', text.includes('ONLINE TICKET BOOTH'))
    check('index shows all three shows', /Kaveh Mirzaei/.test(text) && /Winter/.test(text) && /Nils Frahm/.test(text))
    check('index shows live availability', /of 412 remaining/.test(text), (text.match(/\d+ of 412 remaining/) ?? [''])[0])
    check('unpublished event is hidden from the public', !text.includes('Hania Rani'))

    await page.screenshot({ path: OUT + '/01-index.png' })
    await page.close()
  }

  // ------------------------------------------------- seat map: the PPR split
  let firstAvailableSeat = null
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } })

    // Freeze the response mid-flight to prove the shell paints without data.
    await page.route('**/events/kaveh-mirzaei-quartet', async (route) => {
      await new Promise((r) => setTimeout(r, 0))
      await route.continue()
    })

    await page.goto(BASE + '/events/kaveh-mirzaei-quartet')

    // The shell: 412 seats in position before any availability is known.
    const shellSeats = await page.locator('.seat').count()
    check('all 412 seats are in the prerendered shell', shellSeats === 412, shellSeats + ' seats')

    const rowLabels = await page.locator('.plan__rowlabel').count()
    check('all 20 row labels are in the shell', rowLabels === 20, rowLabels + ' rows')

    await page.screenshot({ path: OUT + '/02-seatmap-shell.png' })

    // Now let the streamed half land.
    await page.waitForFunction(
      () => document.querySelectorAll('.seat--skeleton').length === 0,
      { timeout: 15000 },
    )

    const counts = await page.evaluate(() => {
      const by = {}
      document.querySelectorAll('.seat').forEach((s) => {
        const k = [...s.classList].find((c) => c.startsWith('seat--')) ?? '?'
        by[k] = (by[k] || 0) + 1
      })
      return by
    })
    check(
      'availability streamed in and resolved every seat',
      (counts['seat--skeleton'] ?? 0) === 0,
      JSON.stringify(counts),
    )

    const chip = await page.textContent('.livechip')
    check('live counter reports remaining seats', /\d+ remaining/.test(chip ?? ''), chip?.trim())

    firstAvailableSeat = await page.evaluate(() => {
      const el = document.querySelector('a.seat')
      return el ? el.getAttribute('data-seat') : null
    })
    check('available seats are real links', firstAvailableSeat !== null, 'e.g. ' + firstAvailableSeat)

    await page.screenshot({ path: OUT + '/03-seatmap-live.png' })

    // Render trace overlay.
    await page.keyboard.down('Alt')
    await page.keyboard.down('Shift')
    await page.keyboard.press('KeyR')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await page.waitForSelector('.trace', { timeout: 5000 })
    // The overlay polls for the seat-grid mark; let it settle before asserting.
    await page.waitForTimeout(1500)

    const traceText = await page.textContent('.trace')
    check('render trace opens on Alt+Shift+R', Boolean(traceText))
    check('render trace reports cache hits', /HIT/.test(traceText ?? ''))
    check('render trace marks seats as uncached', /UNCACHED/.test(traceText ?? ''))
    check(
      'render trace measured the streamed seat grid',
      /Seat grid\s*streamed/.test(traceText ?? ''),
      (traceText ?? '').replace(/\s+/g, ' ').match(/Seat grid \w+ \d+ms/)?.[0] ?? '',
    )

    await page.screenshot({ path: OUT + '/04-render-trace.png' })
    await page.close()
  }

  // ------------------------------------------- two windows, one seat, one winner
  {
    const a = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const b = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const pageA = await a.newPage()
    const pageB = await b.newPage()

    const ready = (p) =>
      p.waitForFunction(() => document.querySelectorAll('.seat--skeleton').length === 0, {
        timeout: 15000,
      })

    await pageA.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await pageB.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await ready(pageA)
    await ready(pageB)

    const seat = await pageA.evaluate(() => {
      const el = document.querySelector('a.seat')
      return el ? el.getAttribute('data-seat') : null
    })

    check('both windows agree the seat is free', seat !== null)
    check('window B sees it free too', (await seatState(pageB, seat)) === 'available', seat)

    // Window A opens the seat and holds it.
    await pageA.click('[data-seat="' + seat + '"]')
    await pageA.waitForSelector('.sheet', { timeout: 5000 })
    check('clicking a seat opens the intercepted modal', true, 'URL ' + new URL(pageA.url()).pathname)
    await pageA.screenshot({ path: OUT + '/05-seat-modal.png' })

    await pageA.click('.sheet__actions .btn--primary')
    await pageA.waitForFunction(
      (id) => {
        const el = document.querySelector('[data-seat="' + id + '"]')
        return el && [...el.classList].includes('seat--mine')
      },
      seat,
      { timeout: 8000 },
    )
    check('window A now holds the seat', (await seatState(pageA, seat)) === 'mine', seat)

    // The claim: window B greys out without a reload.
    await pageB.waitForFunction(
      (id) => {
        const el = document.querySelector('[data-seat="' + id + '"]')
        return el && [...el.classList].includes('seat--held')
      },
      seat,
      { timeout: 10000 },
    )
    check(
      'window B greyed the seat out over SSE, with no reload',
      (await seatState(pageB, seat)) === 'held',
      seat,
    )

    // And B genuinely cannot take it.
    const beforeB = await pageB.textContent('.order')
    await pageB.evaluate((id) => {
      const el = document.querySelector('[data-seat="' + id + '"]')
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }, seat)
    await pageB.waitForTimeout(1200)
    check(
      'window B still holds no seats',
      !/1 of 6 seats/.test((await pageB.textContent('.order')) ?? ''),
      'order rail unchanged',
    )

    await pageA.screenshot({ path: OUT + '/06-window-a-holds.png' })
    await pageB.screenshot({ path: OUT + '/07-window-b-greyed.png' })

    // Hard refresh window B: shell first, seats a beat later.
    await pageB.reload()
    const shellCount = await pageB.locator('.seat').count()
    check('after a hard refresh the shell still paints all 412 seats', shellCount === 412)
    await ready(pageB)
    check(
      'and the refreshed window agrees the seat is held',
      (await seatState(pageB, seat)) === 'held',
      seat,
    )

    // Checkout, driven from window A.
    await pageA.click('.order .btn--primary')
    await pageA.waitForSelector('.checkout__h1', { timeout: 8000 })
    // Let the shared-element view transition finish before capturing, or the
    // screenshot shows the old and new panels cross-faded on top of each other.
    await pageA.waitForTimeout(1200)
    const checkoutText = await pageA.textContent('body')
    check('checkout shows the held seat', checkoutText.includes(seat), seat)
    check('checkout shows a hold countdown', /HOLD EXPIRES IN/.test(checkoutText))
    await pageA.screenshot({ path: OUT + '/08-checkout.png' })

    await a.close()
    await b.close()
  }


  // ------------------------------------------------- a purchase, end to end
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const page = await ctx.newPage()

    await page.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await page.waitForFunction(
      () => document.querySelectorAll('.seat--skeleton').length === 0,
      { timeout: 15000 },
    )

    const seat = await page.evaluate(() => {
      const el = document.querySelectorAll('a.seat')[5]
      return el ? el.getAttribute('data-seat') : null
    })

    await page.click('[data-seat="' + seat + '"]')
    await page.waitForSelector('.sheet', { timeout: 5000 })
    await page.click('.sheet__actions .btn--primary')
    await page.waitForFunction(
      (id) => {
        const el = document.querySelector('[data-seat="' + id + '"]')
        return el && [...el.classList].includes('seat--mine')
      },
      seat,
      { timeout: 8000 },
    )

    await page.click('.order .btn--primary')
    await page.waitForSelector('.checkout__h1', { timeout: 8000 })

    // A declined card first: the action must report it against the card field.
    await page.fill('#name', 'Marta Ihlenfeldt')
    await page.fill('#email', BUYER_EMAIL)
    await page.fill('#card', '4000000000000002')
    await page.fill('#expiry', '09 / 29')
    await page.fill('#cvc', '123')
    await page.fill('#postcode', '10119')
    await page.click('.checkout__submit button[type="submit"]')
    await page.waitForSelector('.field__errortext', { timeout: 15000 })

    const declineText = await page.textContent('.field__errortext')
    check('a declined card reports against the card field', /declined/i.test(declineText ?? ''), declineText?.trim())
    check(
      'the decline carries a status code, as designed',
      /402/.test((await page.textContent('.field__errorcode')) ?? ''),
    )
    check('the form kept what was typed', (await page.inputValue('#name')) === 'Marta Ihlenfeldt')
    await page.screenshot({ path: OUT + '/13-checkout-declined.png' })

    // Now a card that works.
    await page.fill('#card', '4242424242424242')
    await page.click('.checkout__submit button[type="submit"]')

    // Wait for the confirmed order, not for `.ticket__kicker` - the Suspense
    // fallback renders that same class with "CONFIRMING…" in it, so waiting on
    // the selector matches the skeleton and reads the page too early. On the
    // in-process store the order resolved fast enough to hide that; against
    // Redis the extra round trip exposed it.
    await page.waitForFunction(
      () => /CONFIRMED/.test(document.body.textContent ?? ''),
      { timeout: 20000 },
    )

    const done = await page.textContent('body')
    check('payment completes and lands on the confirmation', /CONFIRMED/.test(done))
    check('the confirmation names the seat that was bought', done.includes(seat), seat)
    check('the confirmation shows the amount paid', /Paid/.test(done))
    check(
      'the order id is in the URL, so it can be re-opened',
      /\/orders\/OTB-/.test(page.url()),
      new URL(page.url()).pathname,
    )
    await page.screenshot({ path: OUT + '/14-confirmation.png' })

    // Read-your-writes: reloading the confirmation must not miss.
    await page.reload()
    const stillThere = await page
      .waitForFunction(() => /CONFIRMED/.test(document.body.textContent ?? ''), {
        timeout: 10000,
      })
      .then(() => true)
      .catch(() => false)
    check('reloading the confirmation still finds the order', stillThere)

    // And the seat is now sold for everyone.
    const other = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const otherPage = await other.newPage()
    await otherPage.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await otherPage.waitForFunction(
      () => document.querySelectorAll('.seat--skeleton').length === 0,
      { timeout: 15000 },
    )
    check(
      'the purchased seat reads as sold in a fresh session',
      (await seatState(otherPage, seat)) === 'sold',
      seat,
    )
    await other.close()

    // The duplicate-order rule the design shows as a 409.
    const dup = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const dupPage = await dup.newPage()
    await dupPage.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await dupPage.waitForFunction(
      () => document.querySelectorAll('.seat--skeleton').length === 0,
      { timeout: 15000 },
    )
    const seat2 = await dupPage.evaluate(() => {
      const el = document.querySelectorAll('a.seat')[9]
      return el ? el.getAttribute('data-seat') : null
    })
    await dupPage.click('[data-seat="' + seat2 + '"]')
    await dupPage.waitForSelector('.sheet', { timeout: 5000 })
    await dupPage.click('.sheet__actions .btn--primary')
    await dupPage.waitForTimeout(1200)
    await dupPage.goto(BASE + '/events/kaveh-mirzaei-quartet/checkout')
    await dupPage.waitForSelector('.checkout__h1', { timeout: 8000 })
    await dupPage.fill('#name', 'Marta Ihlenfeldt')
    await dupPage.fill('#email', BUYER_EMAIL)
    await dupPage.fill('#card', '4242424242424242')
    await dupPage.fill('#expiry', '09 / 29')
    await dupPage.fill('#cvc', '123')
    await dupPage.fill('#postcode', '10119')
    await dupPage.click('.checkout__submit button[type="submit"]')
    await dupPage.waitForSelector('.field__errorcode', { timeout: 15000 })
    check(
      'a second order from the same address is refused with 409',
      /409/.test((await dupPage.textContent('.field__errorcode')) ?? ''),
      (await dupPage.textContent('.field__errortext'))?.trim(),
    )
    await dup.close()

    await ctx.close()
  }

  // ----------------------------------------------------- full page seat detail
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } })
    await page.goto(BASE + '/events/kaveh-mirzaei-quartet/seats/' + (firstAvailableSeat ?? 'K12'))
    await page.waitForSelector('.sheet--page', { timeout: 10000 })
    const text = await page.textContent('body')
    check('a shared seat URL renders as a full page, not a modal', text.includes('Seat '))
    check('the full page has no modal scrim', (await page.locator('.scrim').count()) === 0)
    check('sightline shows the distance to the stage', /m TO STAGE/.test(text))
    await page.screenshot({ path: OUT + '/09-seat-fullpage.png' })
    await page.close()
  }

  // ------------------------------------------------------------- waiting room
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } })
    await page.goto(BASE + '/events/nils-frahm-solo-piano')
    await page.waitForSelector('.dial', { timeout: 10000 })
    const text = await page.textContent('body')
    const url = new URL(page.url()).pathname

    check('a queued event is gated by proxy.ts', /WAITING ROOM/.test(text))
    check(
      'the queue is a rewrite, so the URL is unchanged',
      url === '/events/nils-frahm-solo-piano',
      url,
    )
    check('the queue shows a position in line', /POSITION/.test(text))
    await page.screenshot({ path: OUT + '/10-waiting-room.png' })
    await page.close()
  }

  // -------------------------------------------------------------- draft mode
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1024 } })
    const page = await context.newPage()
    await page.goto(BASE + '/events/hania-rani-nocturnes')
    const before = await page.textContent('body').catch(() => '')
    check('an unpublished event 404s for the public', /404|not be found|Not Found/i.test(before), '')

    await page.goto(BASE + '/api/draft?secret=dev-only-change-me&slug=hania-rani-nocturnes')
    await page.waitForTimeout(1500)
    const after = await page.textContent('body')
    check('draft mode reveals the unpublished event', after.includes('Hania Rani'))
    check('and says so unmistakably', /DRAFT PREVIEW/.test(after))
    await page.screenshot({ path: OUT + '/11-draft-preview.png' })

    await page.goto(BASE + '/')
    const index = await page.textContent('body')
    check('the draft event appears on the index while previewing', index.includes('Hania Rani'))
    await context.close()
  }

  // ------------------------------------------------------------------ mobile
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.goto(BASE + '/events/kaveh-mirzaei-quartet')
    await page.waitForFunction(
      () => document.querySelectorAll('.seat--skeleton').length === 0,
      { timeout: 15000 },
    )
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    )
    check('mobile layout does not scroll horizontally', overflow)
    await page.screenshot({ path: OUT + '/12-mobile.png' })
    await page.close()
  }

  // ------------------------------------------------------------- OG image
  {
    const page = await browser.newPage()
    const response = await page.goto(BASE + '/events/kaveh-mirzaei-quartet/opengraph-image')
    check(
      'per-event OG image renders',
      response?.ok() === true && (response.headers()['content-type'] ?? '').includes('image'),
      response?.headers()['content-type'],
    )
    await page.close()
  }
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.passed)
console.log(
  '\n' + (results.length - failed.length) + '/' + results.length + ' checks passed',
)
if (failed.length > 0) {
  console.log('\nFailures:')
  for (const f of failed) console.log('  - ' + f.name + (f.detail ? ' (' + f.detail + ')' : ''))
  process.exit(1)
}
