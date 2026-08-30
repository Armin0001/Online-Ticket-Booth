# Online Ticket Booth

Live seat selection for a fictional 412-seat theatre. Three shows, real holds
that expire, and a seat map that updates in every open tab the moment somebody
takes a seat.

**[Live demo →](https://online-ticket-booth.vercel.app)**

![The seat map](screenshots/03-seatmap-live.png)

```bash
npm install
npm run dev     # localhost:3000
```

Nothing else to set up. No database, no Redis, no API keys. The seat store falls
back to an in-process driver and seeds itself, so you get a hall that already
has people in it.

---

## Why I built this one

I wanted a project where the newer App Router features were the obvious answer
rather than something I bolted on to have used them. Ticketing turns out to be
almost unfair in that respect, because three awkward properties come as standard:

- **A hard static/dynamic split.** The building doesn't move. The seat geometry,
  the pricing tiers, the show metadata: none of it changes between deploys.
  Availability changes by the second.
- **Mutations with real contention.** Two people click J14 at the same moment.
  Exactly one of them can have it, and the loser needs to find out immediately.
- **A traffic spike you can predict to the minute.** Tickets go on sale at 10:00
  and the entire internet arrives at once.

Every architectural decision below falls out of one of those three. If you'd
like the short version: the parts that never change are cached hard and
prerendered, the parts that must be true *right now* are uncached and stream,
and the line between them is drawn where the cost of being wrong changes.

---

## The demo, in about 20 seconds

Open two windows side by side on `/events/kaveh-mirzaei-quartet`.

1. Window A clicks seat J14. A sheet opens over the map. The URL changes to
   `/events/kaveh-mirzaei-quartet/seats/J14` and is fully shareable, but the map
   underneath never unmounts — it keeps its zoom, its pan, and its open
   connection. Hold the seat and it goes cyan.
2. Window B greys J14 out straight away. No reload, no polling, and it can't
   take the seat if it tries.
3. Hard-refresh window B. The venue chrome, the price legend and all 412 seats
   paint immediately, in their exact positions, shimmering. Availability lands a
   beat later and the seats take their colours.
4. Hit `Alt+Shift+R` for the render trace overlay, which tells you which parts
   of the page were prerendered, when the seat data actually arrived, when
   hydration finished, and which cache tags were hit.

Step 3 is Partial Prerendering doing its thing. Step 2 is the part that isn't
really a framework problem at all. Step 4 exists so you can check steps 1–3
instead of taking my word for them.

---

## Next.js features, and where each one lives

Everything here is Next.js 16 with `cacheComponents` enabled and React 19.2.

### Caching and rendering

| Feature | Where | What it's doing |
| --- | --- | --- |
| `cacheComponents: true` | [`next.config.ts`](next.config.ts) | The foundation. Data fetching is dynamic by default and `use cache` becomes the opt-in. Also turns on PPR, so `experimental.ppr` and `experimental_ppr` are gone. |
| **Partial Prerendering** | [`events/[slug]/page.tsx`](src/app/events/[slug]/page.tsx) | The seat map ships as a static shell with the availability streamed into it. `next build` marks the route `◐`. |
| `"use cache"` | [`lib/events.ts`](src/lib/events.ts) | Function-level, in five places: the venue, event metadata, the on-sale list, the public availability summary, and a single order. |
| `cacheLife()` | same | `'max'` for the hall and for placed orders (both immutable), `'hours'` for show metadata, and a custom `onsale` profile for the two public counts. Set explicitly at every site, never inherited. |
| Custom cache profile | [`next.config.ts`](next.config.ts) | `onsale`: 30s stale, 60s revalidate, 1h expire. |
| `cacheTag()` | [`lib/events.ts`](src/lib/events.ts) | Tags per venue, per event, per availability summary and per cart. |
| **Deliberately uncached** | `getAvailability()` | See [below](#the-one-thing-i-refused-to-cache). It's the most considered decision in the project. |
| `<Suspense>` streaming | seat map, checkout, index cards, order page | Every dynamic read sits behind a boundary. Under Cache Components that's not a style choice, it's the rule. |
| React `cache()` | [`lib/trace.ts`](src/lib/trace.ts) | Request-scoped collector for the render trace, without threading a context object through everything. |

### Mutations

| Feature | Where | What it's doing |
| --- | --- | --- |
| Server Actions | [`actions/`](src/actions) | Hold, release, clear, checkout, resync. |
| `useOptimistic` | [`SeatMapProvider`](src/components/SeatMapProvider.tsx) | A seat click paints instantly and unwinds itself when the server disagrees. |
| `useActionState` | [`CheckoutForm`](src/components/CheckoutForm.tsx) | Field-level errors for a declined card, an expired hold, or an address that already has an order. |
| `useTransition` | same two | Optimistic updates have to happen inside a transition. |
| `updateTag()` | [`checkoutAction`](src/actions/checkout.ts) | Read-your-own-writes on the buyer's order. Server Actions only. |
| `revalidateTag(tag, 'max')` | same | Stale-while-revalidate on the public seat count. Note the profile argument is required in 16. |
| `refresh()` | [`resyncAction`](src/actions/checkout.ts) | Re-runs the route's uncached reads without invalidating a single cache entry. |

### Routing

| Feature | Where | What it's doing |
| --- | --- | --- |
| Parallel routes | [`@modal`](src/app/events/[slug]/@modal) | A slot rendered alongside the page, so the sheet paints over a map that stays mounted. |
| Intercepting routes | [`@modal/(.)seats/[seat]`](src/app/events/%5Bslug%5D/@modal/%28.%29seats/%5Bseat%5D/page.tsx) | Modal on a soft nav, real page on a hard load or a shared link. Same URL either way. |
| `default.tsx` | [`@modal/default.tsx`](src/app/events/[slug]/@modal/default.tsx) | Required, or a hard load of any sibling route 404s the whole thing. |
| `generateStaticParams` | event page, checkout | Three shows, so three shells get built ahead of time. |
| Typed routes | [`next.config.ts`](next.config.ts) | `typedRoutes: true`. Every `href` is checked against the real route tree, which is why they're all template literals. |
| `notFound()` / `redirect()` | throughout | |

### The request, before it reaches a page

| Feature | Where | What it's doing |
| --- | --- | --- |
| `proxy.ts` | [`src/proxy.ts`](src/proxy.ts) | The Next 16 replacement for `middleware.ts`, which is deprecated. Mints the anonymous session and gates the on-sale spike. |
| `NextResponse.rewrite` | same | Queued events serve the waiting room *without* changing the URL, so you queue for the page you asked for. |
| `config.matcher` | same | Skips static assets and the API, which matters: the admit endpoint is how a queued visitor gets let in. |
| Route Handlers | [`api/`](src/app/api) | Draft mode on and off, queue admission, and the seat stream. |
| **Streaming Route Handler (SSE)** | [`api/events/[slug]/stream`](src/app/api/events/[slug]/stream/route.ts) | A long-lived `ReadableStream` with keepalives. Per-session, so each tab is told which of the changed seats are its own. |
| `after()` | [`checkoutAction`](src/actions/checkout.ts) | Confirmation email and analytics run once the response has shipped. |
| `cookies()` / `headers()` | session, queue, stream | |

### Everything else

| Feature | Where | What it's doing |
| --- | --- | --- |
| `ImageResponse` | [`opengraph-image.tsx`](src/app/events/[slug]/opengraph-image.tsx) | Per-event OG card rendered on demand with live availability on it. |
| Draft Mode | [`api/draft`](src/app/api/draft/route.ts) | An organiser previews an unpublished show through the real route, with the real seat map, not a separate preview screen that drifts. |
| `generateMetadata` | event, seat, checkout | Per-seat titles and descriptions, so a shared seat link unfurls properly. |
| `next/font/google` | [`layout.tsx`](src/app/layout.tsx) | Inter Tight, Bodoni Moda and IBM Plex Mono, exposed as CSS variables. |
| React 19.2 `<ViewTransition>` | [`OrderPanel`](src/components/OrderPanel.tsx) ↔ [`CheckoutSummary`](src/components/CheckoutSummary.tsx) | The order rail morphs into the checkout summary. Shared element, same name, and the map unmounts on that navigation so only one element ever claims it. |
| `server-only` | store, session, events | Keeps server modules out of a client bundle by accident. |
| Turbopack | default in 16 | |

What the build reports:

```
○ /                                Static, revalidate 1m
◐ /events/kaveh-mirzaei-quartet    Partial Prerender
○ /events/a-winters-tale           Static  (gate page, nothing dynamic on it)
◐ /events/[slug]/(.)seats/[seat]   Partial Prerender
◐ /events/[slug]/checkout          Partial Prerender
◐ /queue                           Partial Prerender
ƒ /events/[slug]/opengraph-image   Dynamic
ƒ Proxy (Middleware)
```

---

## The static/dynamic split

This is the bit I'd point at first.

On `/events/[slug]`, everything you can see before availability is known is
prerendered. The header, the breadcrumbs, the price legend, the order rail in
its empty state — and, the part people don't expect, all 412 seats, in their
exact positions, shimmering.

That works because the seat geometry is pure. [`lib/venue.ts`](src/lib/venue.ts)
is deterministic maths with no I/O: same input, same output, on the server and
in the browser. So the server renders the seats into the static shell, the
client recomputes identical positions during hydration, and no seat coordinate
ever crosses the wire. What actually streams is a 412-character string, one
letter per seat.

The whole PPR behaviour of that route follows from one function not having
`use cache` on it. That's it. There's no `experimental_ppr`, no special export;
the boundary is drawn by which reads are cached.

---

## The one thing I refused to cache

`getAvailability()` in [`lib/events.ts`](src/lib/events.ts) is uncached on
purpose, and a shorter `cacheLife` wouldn't have been an acceptable compromise.

It isn't expensive data that happens to change often. It's the answer to *can I
have J14*, and it's only true at the instant you read it. Cache it for one
second and you've built a machine for showing two people the same free seat and
taking both their clicks. The failure isn't a stale pixel, it's two tickets to
one chair and a refund.

The contrast is what makes the argument, though. The same underlying fact —
how many seats are left — is *also* read by `getAvailabilitySummary()`, and that
one **is** cached with a 60-second profile. On the on-sale index it's a
marketing number on a page thousands of people are hammering at 10:00. Sixty
seconds of staleness costs nothing there. Taking the cache away during that
spike would cost plenty.

Same number, two call sites, opposite treatment, because the consequence of
being wrong is different in each place.

That's also why the invalidation APIs aren't interchangeable. After a purchase,
[`checkoutAction`](src/actions/checkout.ts) does three different things:

```ts
updateTag(tags.cart(sessionId))              // 1
revalidateTag(tags.availability(slug), 'max') // 2
refresh()                                     // 3
```

1. The buyer's own order, which they'll read milliseconds later on the redirect
   out of payment. It has to be fresh. Nothing weaker than immediate expiry will
   do, and `updateTag` is the only one that makes the next read wait.
2. The public count. Serve the cached value and refresh behind it. This is
   exactly the case `'max'` is for.
3. The seat data in the client router, which is uncached anyway. `refresh()`
   re-runs it without touching a single `use cache` entry, so the prerendered
   venue shell survives.

---

## Double booking is the actual hard problem

Everything above is framework. This part isn't, and it's the part that has to be
right.

Selling a seat is a compare-and-set. Read whether it's free; only if it still is,
write your claim. Anything that can interleave between the read and the write
can sell J14 twice.

**In-process driver** ([`store/memory.ts`](src/lib/store/memory.ts)) is the
default. `claim()` contains no `await`, no I/O, no callbacks. It runs start to
finish inside a single turn of the event loop, and Node's loop is single
threaded, so nothing can observe or modify the maps halfway through. That makes
it a genuine critical section, which is why two tabs racing produce exactly one
winner.

It's worth being blunt about the limits of that: the guarantee is *entirely* a
property of there being one process. Start a second instance and each gets its
own `Map`, each happily sells J14, and the invariant is gone. Nothing in that
file can fix it, which is the point at which you need the other driver.

**Redis driver** ([`store/redis.ts`](src/lib/store/redis.ts)) moves the critical
section into a Lua script, which Redis runs atomically against a keyspace every
instance shares. Set `REDIS_URL` and it takes over.

It is held to the same contract as the in-process driver and verified against
real servers — local Redis 7 and a hosted Redis 8 — not just written and hoped
over. Both the unit contract and the full 45-check browser suite pass with the
app running on it, and the seat state, holds, orders and version counter all
live in Redis rather than in the process:

```
sold seats:      247
live hold keys:  35
orders stored:   5
version counter: 19
```

Two details I'd defend in a review:

- **`SET NX PX` on its own isn't enough.** It's the right primitive for *one*
  seat. An order is up to six and has to be all-or-nothing. Six independent
  `SET NX` calls can leave a buyer holding four of the six they asked for,
  having denied two other buyers in the process. The script does the read phase
  for all six and only then writes, so a partial claim isn't representable.
- **Keys carry a `{slug}` hash tag** so the whole event lands in one slot and a
  multi-key script is legal under Redis Cluster. Each seat's hold key is passed
  in `KEYS` rather than built inside the script, which makes it correct under
  Cluster's rules rather than merely working on a single node.
- **A hold costs two round trips, not five.** Claiming a seat used to be an
  `EVAL`, then an `INCR`, a `PUBLISH`, an `SMEMBERS` and a `GET`, one after the
  other. Against a hosted instance at ~50ms that is a quarter of a second of
  waiting on the path a buyer takes every single click. The tail is now one
  pipeline, and the version bump publishes inside its own script — which also
  closes a gap, because a separate `INCR` and `PUBLISH` let another instance
  interleave and deliver events with versions out of order, exactly the frames
  the client's guard silently drops.

If Redis is configured but unreachable, the app fails loudly instead of quietly
falling back to the in-process store. A silent downgrade would keep it serving
while the double-booking guarantee was gone, which is the worst outcome
available.

Holds expire on a TTL. The window opens on your first seat and does **not**
restart when you add another, otherwise you could sit on six seats forever by
toggling one of them. It can be extended exactly once, when payment starts.

---

## The render trace

![Render trace overlay](screenshots/04-render-trace.png)

`Alt+Shift+R`, or the pill in the corner. Nobody reviewing a portfolio reads the
README before they poke at the app, so the architecture may as well announce
itself.

Every number in it is measured rather than asserted, which mattered to me
because an overlay you can't trust is worse than no overlay:

- TTFB, first paint and hydration come off the Performance timeline.
- The seat-grid arrival is a `performance.mark` set at the moment the streamed
  payload reaches client state.
- HIT and MISS come from the server, and not from timing. A `use cache` body
  only executes on a miss, so [`lib/trace.ts`](src/lib/trace.ts) counts
  executions: sample a counter either side of the await, and if it moved, the
  body ran.

---

## Tests

```bash
npm test           # 33 tests (the Redis suite skips)
npm run verify     # 45 end-to-end checks against a production build
npm run check:redis # preflight an instance before pointing the app at it

# with a Redis instance, the same store contract runs against both drivers
docker run -p 6379:6379 redis:7
REDIS_URL=redis://127.0.0.1:6379/9 npm test     # 49 tests
```

[`scripts/check-redis.mjs`](scripts/check-redis.mjs) is worth a mention: it
checks that a candidate Redis can do the things this app actually needs — Lua,
multi-key scripts, millisecond expiry, `SET NX`, pub/sub — rather than just
answering `PING`. Managed free tiers do restrict some of those, and finding out
from a seat map that quietly stops updating is worse than finding out here. It
prints host and port but never the password.

The centrepiece is [`tests/store-contract.ts`](tests/store-contract.ts): one set
of assertions, run twice, once per driver. That's deliberate. The two drivers
claim to be interchangeable, and testing only the one that ships by default
would prove the interface compiles, not that the two agree.

The assertions worth reading: a hundred concurrent buyers racing for one seat
produce exactly one winner, a six-seat order is all-or-nothing, adding a seat
doesn't restart your hold window, a hold can't be extended twice, and one buyer
can't release another buyer's seat. All of them pass against real Redis 7 as
well as the in-process map.

There's also a test that reads `proxy.ts` as text and fails if its list of
queued shows has drifted from the catalogue. Proxy has to stay self-contained
(the docs are explicit that it may be deployed away from the server bundle), so
it carries its own copy of the HMAC logic and its own slug list. Duplicated
code that must agree is duplicated code that will eventually disagree, so it's
pinned by a test.

There's also a test that reads `proxy.ts` as text and fails if its list of
queued shows has drifted from the catalogue. Proxy has to stay self-contained
(the docs are explicit that it may be deployed away from the server bundle), so
it carries its own copy of the HMAC logic and its own slug list. Duplicated
code that must agree is duplicated code that will eventually disagree, so it's
pinned by a test.

`npm run verify` drives a real browser against `npm start`, because the
interesting claims are all client-side and timing-dependent. It asserts the demo
above actually happens, walks a full purchase including a declined card and the
one-order-per-address rule, and drops screenshots in `screenshots/`.

---

## Things that cost me an afternoon

Writing these down mostly for the next person, including future me.

- **`proxy.ts` has to sit next to `app/`.** In a `src/` project that means
  `src/proxy.ts`, not the repo root. Put it at the root and Next just ignores
  it. The build still succeeds, the middleware manifest is empty, and every gate
  you thought you had is wide open. Nothing warns you. I lost a while to this
  one because everything looked fine.
- **A `'use server'` module can only export async functions.** I had the initial
  state object for `useActionState` sitting next to the action that produces it,
  which seemed tidy. Every export of that file becomes a server reference, so
  the object arrived on the client as `undefined` and the first
  `state.errors[...]` read threw. They live in
  [`actions/types.ts`](src/actions/types.ts) now.
- **Nothing above a Suspense boundary may read runtime data.** The event layout
  wraps every route in its subtree, so awaiting `params` there — or calling
  `useParams()` in the provider — costs the seat map its static shell. I tried
  both. Cache Components rejects both, correctly. The slug travels with the
  streamed payload instead.
- **`Date.now()` during render is a build error now, and it should be.** A
  countdown or a hold timer evaluated at build time gets baked into the static
  shell and is wrong for everyone who loads it afterwards. Clocks are deferred
  to after mount via [`useNow`](src/components/useNow.ts).
- **High-precision floats in inline styles cause hydration mismatches.** The
  browser's CSSOM normalises `204.08063464558234px` to `204.081px`, so React
  compares its own value against a rounded one and complains. On 412 seats at
  once, which makes for a fun console. Fixed-precision strings fix it.
- **Don't rebuild while `next start` is running.** Obvious in hindsight. The
  server keeps serving HTML that references chunk hashes that no longer exist,
  everything 404s, and nothing hydrates.
- **An exception inside a Suspense boundary can pass your tests.** The seed
  generator threw for the draft event — it walked past the end of its candidate
  list whenever the target was a nearly-empty hall. Because the throw happened
  inside a boundary, the page still rendered its shell, my end-to-end
  assertions were on shell text, and everything went green while the seat grid
  silently never arrived. Fixed, and there's now a
  [seed test](tests/seed.test.ts) that asserts the shape of the output for every
  configured event rather than just "didn't throw".
- **TypeScript parameter properties break type-stripping.** `constructor(private
  pub: Redis)` is one of the few TS features needing real emit rather than type
  erasure. SWC compiles it happily, so the app never noticed — but Node's
  `--experimental-strip-types` refused to load the file, which meant the Redis
  driver couldn't be tested at all. Plain field assignment instead.
- **Test against something that persists.** The e2e suite asserted that a second
  order from the same address is refused, using a hard-coded email. That passes
  exactly once against any store with a memory. The in-process driver forgets
  between runs and hid it; Redis didn't.

---

## Scope, and what I'd do next

Deliberate limits, so nobody has to go looking:

- **412 seats.** The hall in the design is 412 and its copy depends on that
  throughout. The seat generator is a port of the design's own, seed included,
  so a fresh boot reproduces the artwork exactly: 142 of 412 left for the
  quartet, 138 returns and 42 held for the Frahm release.
- **Payment is a simulator** that recognises Stripe's published test numbers.
  The card fields post to this app, which in production would drag it inside PCI
  scope. The correct wiring is Stripe Elements so the card is tokenised in the
  browser and the server only ever sees a PaymentMethod id. That swap is
  confined to `authorize()` in [`lib/payment.ts`](src/lib/payment.ts), which is
  why it's a single function.
- **Orders live in the seat store.** They're the one thing here that genuinely
  belongs in Postgres, and the one-order-per-address rule belongs in a unique
  index rather than the read-then-write in `checkoutAction` — which is racy
  under concurrency in precisely the way seat claims are. It's the first thing
  I'd change.
- **The queue's ordering is simulated.** A session hashes to a stable place in
  line so refreshing doesn't move you. The admission itself is real: an
  HMAC-signed cookie that proxy verifies with no I/O, which is the property that
  makes it cheap enough to run at the edge.
- **Dates are fixed in 2026** and will eventually be in the past.
- **Dark only.** That's the brand, not an oversight.

---

## Deploying

Four environment variables, and one of them is not optional the moment there is
more than one instance.

| Variable | Value |
| --- | --- |
| `REDIS_URL` | `redis://default:PASSWORD@host:port` (`rediss://` if the provider uses TLS) |
| `QUEUE_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `DRAFT_SECRET` | same again, a different value |
| `NEXT_PUBLIC_SITE_URL` | the deployed origin, so OG image URLs resolve absolutely |

**On serverless, `REDIS_URL` is required, not a nicety.** The in-process driver
is correct only while there is one process. On Vercel or any other
lambda-per-request platform each instance gets its own `Map`, two buyers routed
to different instances can each be sold the same seat, and the SSE stream only
ever sees mutations that happened on its own instance. The app will look
completely fine and be quietly wrong. Check which store a deployment is
actually using before believing it:

```bash
curl -s https://your-app/events/kaveh-mirzaei-quartet | grep -o '"driver\\":\\"[a-z]*'
```

That reads `redis` or `memory`, and it is the same value the render trace
overlay shows in its footer.

Two more things worth knowing before picking a host:

- **SSE and short-lived functions do not mix.** The seat stream holds an open
  connection with 25-second keepalives. Serverless execution caps cut it, and
  the client reconnects in a loop; seats still sell correctly and the
  ten-second resync backstop keeps the map converging, but the instant
  cross-tab update degrades into polling. A long-running host (Railway, Render,
  Fly, a container) is a better fit, and on a single such instance the
  in-process driver is legitimate again.
- **Don't ship the secret defaults.** `QUEUE_SECRET` and `DRAFT_SECRET` fall
  back to `'dev-only-change-me'`. Leave them and anyone can forge a queue
  admission or open your unpublished-event preview.

---

## Configuration

All optional for local development. See [`.env.example`](.env.example).

| Variable | If you leave it unset |
| --- | --- |
| `REDIS_URL` | In-process store. Single instance only. Set it to `redis://host:port/db` to run the shared-state driver. |
| `QUEUE_SECRET` | A dev default is used for signing admissions. |
| `DRAFT_SECRET` | A dev default is used for `/api/draft`. |
| `STRIPE_SECRET_KEY` | The built-in test-card simulator is used. |

Cache Components needs the Node runtime, so there's no `runtime = 'edge'`
anywhere.
