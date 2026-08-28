import 'server-only'
import { cookies } from 'next/headers'

/**
 * Anonymous sessions. No accounts, no passwords - a buyer is whoever holds this
 * opaque id, which is all a hold needs to be attributable.
 *
 * `proxy.ts` mints the cookie before the page renders, so by the time any
 * Server Component runs it exists. Server Actions can also mint it, which
 * covers requests that reach an action without a matching page render first.
 */
export const SESSION_COOKIE = 'otb_sid'

const ONE_DAY = 60 * 60 * 24

export function newSessionId(): string {
  return crypto.randomUUID()
}

/** Read the caller's session. Returns null if the cookie is not set yet. */
export async function readSessionId(): Promise<string | null> {
  const jar = await cookies()
  return jar.get(SESSION_COOKIE)?.value ?? null
}

/**
 * Read the session, minting and persisting one if absent.
 * Only callable where Next.js allows a cookie write: Server Actions and Route
 * Handlers. Server Components must use `readSessionId`.
 */
export async function ensureSessionId(): Promise<string> {
  const jar = await cookies()
  const existing = jar.get(SESSION_COOKIE)?.value
  if (existing) return existing

  const id = newSessionId()
  jar.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ONE_DAY,
    secure: process.env.NODE_ENV === 'production',
  })
  return id
}
