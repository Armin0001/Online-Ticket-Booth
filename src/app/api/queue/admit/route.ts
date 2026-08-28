import { cookies } from 'next/headers'
import { findEvent } from '@/lib/catalog'
import { ensureSessionId } from '@/lib/session'
import {
  ADMISSION_TTL_MS,
  CROWD_SIZE,
  QUEUE_COOKIE,
  estimatedWaitMs,
  queuePosition,
  signAdmission,
} from '@/lib/queue'

/**
 * The queue's tick.
 *
 * The waiting room polls this. It answers with a position, and once that
 * position reaches the front it mints the signed admission cookie that
 * `proxy.ts` is checking for on every request to a gated event.
 *
 * The signing is the real part. `proxy.ts` runs before rendering and, on a
 * proper deployment, at the edge - so the admission check has to be something
 * it can do with a key and no I/O. An HMAC over `slug.expiry.nonce` is exactly
 * that: no lookup, no shared state, and unforgeable without the secret.
 */

const JOINED_COOKIE = 'otb_queued_at'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const slug = url.searchParams.get('event') ?? ''

  const event = findEvent(slug)
  if (!event) {
    return Response.json({ error: 'Unknown event.' }, { status: 404 })
  }
  if (!event.queued) {
    return Response.json({ admitted: true, position: 0, waitMs: 0, crowd: 0 })
  }

  const sessionId = await ensureSessionId()
  const jar = await cookies()

  // First poll stamps the arrival time; every later poll measures from it.
  let joinedAt = Number(jar.get(JOINED_COOKIE)?.value ?? '')
  if (!Number.isFinite(joinedAt) || joinedAt <= 0) {
    joinedAt = Date.now()
    jar.set(JOINED_COOKIE, String(joinedAt), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60,
      secure: process.env.NODE_ENV === 'production',
    })
  }

  const position = queuePosition(sessionId, joinedAt)

  if (position > 0) {
    return Response.json({
      admitted: false,
      position,
      waitMs: estimatedWaitMs(position),
      crowd: CROWD_SIZE,
    })
  }

  // At the front. Issue the admission and let proxy.ts stop rewriting.
  const token = await signAdmission(slug)
  jar.set(QUEUE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(ADMISSION_TTL_MS / 1000),
    secure: process.env.NODE_ENV === 'production',
  })
  jar.delete(JOINED_COOKIE)

  return Response.json({
    admitted: true,
    position: 0,
    waitMs: 0,
    crowd: CROWD_SIZE,
  })
}
