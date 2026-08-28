import { NextResponse, type NextRequest } from 'next/server'

/**
 * Proxy — the Next.js 16 replacement for `middleware.ts`.
 *
 * (`middleware.ts` is deprecated in 16. Same position in the request lifecycle,
 * new name, and a clearer contract: this runs before rendering and, deployed,
 * often at the edge.)
 *
 * NOTE ON LOCATION: this file must sit beside the `app` directory, so in a
 * `src/`-based project it belongs at `src/proxy.ts`, not the repository root.
 * Put it at the root here and Next.js silently ignores it - the build still
 * succeeds, the middleware manifest is just empty, and every gate you thought
 * you had is open. Worth knowing, because nothing warns you.
 *
 * Two jobs, both of which have to happen before a page renders:
 *
 *  1. **Mint the anonymous session.** A hold has to belong to somebody. Doing
 *     it here means every request that reaches a Server Component already has
 *     an identity, so no component has to cope with not having one.
 *
 *  2. **Gate the on-sale spike.** Requests for a queued event are rewritten to
 *     the waiting room unless they carry a valid signed admission. A rewrite,
 *     not a redirect: the address bar keeps reading `/events/<slug>`, so a
 *     visitor queues for the URL they asked for and that same URL starts
 *     working the moment they are let in.
 *
 * ## Why this file duplicates the HMAC code in `lib/queue.ts`
 *
 * The Next.js docs are explicit that proxy is invoked separately from the
 * render path and, in optimised deployments, is pushed out to the CDN - so it
 * must not rely on shared modules or shared state. Importing the app's library
 * here would tie an edge-deployed function to the server bundle. The duplicated
 * code is thirty lines of Web Crypto with no dependencies, which is a cheap
 * price for keeping this file self-contained. The two implementations are
 * pinned together by the token format, which is asserted in `queue.test.ts`.
 */

const SESSION_COOKIE = 'otb_sid'
const QUEUE_COOKIE = 'otb_queue'

/**
 * Events behind the waiting room. Duplicated from `lib/catalog.ts` for the
 * reason above; the test suite fails if the two lists diverge.
 */
const QUEUED_SLUGS = new Set(['nils-frahm-solo-piano'])

const ONE_DAY = 60 * 60 * 24

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // --- 1. session -----------------------------------------------------------
  let sessionId = request.cookies.get(SESSION_COOKIE)?.value
  const mintSession = !sessionId
  if (!sessionId) sessionId = crypto.randomUUID()

  // --- 2. queue gate --------------------------------------------------------
  const slug = eventSlug(pathname)
  const response =
    slug && QUEUED_SLUGS.has(slug) && !(await admitted(request, slug))
      ? rewriteToQueue(request, slug)
      : NextResponse.next()

  if (mintSession) {
    response.cookies.set(SESSION_COOKIE, sessionId, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: ONE_DAY,
      secure: process.env.NODE_ENV === 'production',
    })
  }

  return response
}

/** `/events/<slug>` and everything under it. */
function eventSlug(pathname: string): string | null {
  const match = /^\/events\/([^/]+)/.exec(pathname)
  return match ? (match[1] ?? null) : null
}

function rewriteToQueue(request: NextRequest, slug: string) {
  const url = request.nextUrl.clone()
  url.pathname = '/queue'
  url.search = '?event=' + encodeURIComponent(slug)
  return NextResponse.rewrite(url)
}

// ---------------------------------------------------------------------------
// Admission tokens: <slug>.<expiryMs>.<nonce>.<base64url HMAC-SHA256>
// Web Crypto only, so this works in every runtime proxy can be deployed to.
// ---------------------------------------------------------------------------

async function admitted(request: NextRequest, slug: string): Promise<boolean> {
  const token = request.cookies.get(QUEUE_COOKIE)?.value
  if (!token) return false

  const parts = token.split('.')
  if (parts.length !== 4) return false

  const [tokenSlug, expiry, nonce, signature] = parts as [string, string, string, string]
  if (tokenSlug !== slug) return false

  const expiresAt = Number(expiry)
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false

  const expected = await hmac(tokenSlug + '.' + expiry + '.' + nonce)
  return safeEqual(expected, signature)
}

async function hmac(payload: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(process.env.QUEUE_SECRET ?? 'dev-only-change-me'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))
  const bytes = new Uint8Array(signed)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export const config = {
  /**
   * Everything except static assets, the image optimiser, and the API routes.
   *
   * The API exclusion matters: `/api/queue/admit` is how a queued visitor gets
   * their admission in the first place, and the SSE stream must not be rewritten
   * mid-connection. Without a matcher, proxy would also run on every CSS and
   * font request, which is pure latency on assets that need no gate.
   */
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)'],
}
