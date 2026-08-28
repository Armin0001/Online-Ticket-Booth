/**
 * Virtual waiting room tokens.
 *
 * An on-sale moment is a thundering herd: everyone arrives in the same second
 * and they all want the same 138 seats. The waiting room turns that spike into
 * a queue the hall can actually serve, and the admission ticket is a signed
 * cookie so the check costs a HMAC verify rather than a database round trip.
 *
 * Token shape:  <slug>.<expiryMs>.<nonce>.<base64url HMAC-SHA256>
 *
 * Web Crypto only - no Node built-ins - because the same verification logic has
 * to run inside `proxy.ts`, which may execute in a runtime without them.
 */

export const QUEUE_COOKIE = 'otb_queue'

/** How long an admission is good for once granted. */
export const ADMISSION_TTL_MS = 15 * 60 * 1000

function secret(): string {
  return process.env.QUEUE_SECRET ?? 'dev-only-change-me'
}

function b64url(bytes: ArrayBuffer): string {
  const bin = String.fromCharCode(...new Uint8Array(bytes))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function hmac(payload: string, key: string): Promise<string> {
  const enc = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return b64url(await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(payload)))
}

/** Constant-time-ish comparison. Avoids leaking the signature byte by byte. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function signAdmission(
  slug: string,
  ttlMs: number = ADMISSION_TTL_MS,
): Promise<string> {
  const expiry = Date.now() + ttlMs
  const nonce = crypto.randomUUID().slice(0, 8)
  const payload = slug + '.' + expiry + '.' + nonce
  return payload + '.' + (await hmac(payload, secret()))
}

/**
 * Verify an admission token for a given event.
 * Shared by the admit Route Handler and the queue page. `proxy.ts` carries its
 * own copy of this logic on purpose - see the note in that file.
 */
export async function verifyAdmission(
  token: string | undefined,
  slug: string,
): Promise<boolean> {
  if (!token) return false
  const parts = token.split('.')
  if (parts.length !== 4) return false
  const [tokenSlug, expiry, nonce, signature] = parts as [string, string, string, string]
  if (tokenSlug !== slug) return false
  if (!Number.isFinite(Number(expiry)) || Number(expiry) < Date.now()) return false
  const expected = await hmac(tokenSlug + '.' + expiry + '.' + nonce, secret())
  return safeEqual(expected, signature)
}

/**
 * Deterministic queue position for a session.
 *
 * A real waiting room keeps an ordered set in Redis and pops from the head.
 * This one hashes the session id into the crowd so a given visitor always sees
 * the same place in line and the same estimate, which is what makes the page
 * believable across refreshes. The admission decision itself is still a real
 * signed token; only the ordering is simulated.
 */
export const CROWD_SIZE = 3908

export function queuePosition(sessionId: string, joinedAt: number): number {
  let h = 2166136261
  for (let i = 0; i < sessionId.length; i++) {
    h ^= sessionId.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const start = (Math.abs(h) % 1400) + 200
  // The line moves at roughly 5 places a second.
  const elapsed = Math.max(0, Date.now() - joinedAt)
  return Math.max(0, start - Math.floor(elapsed / 200))
}

/** Seconds of wait implied by a position, at the same 5-per-second rate. */
export function estimatedWaitMs(position: number): number {
  return position * 200
}
