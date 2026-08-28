import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'
import { findEvent } from '@/lib/catalog'

/**
 * Organiser preview.
 *
 * Draft Mode is what lets an organiser look at an unpublished event through the
 * real route, with the real components and the real seat map, rather than at a
 * separate preview screen that quietly drifts from production.
 *
 *   /api/draft?secret=...&slug=hania-rani-nocturnes
 *
 * The secret is compared in constant time and never appears in the page. In a
 * real deployment this endpoint sits behind the CMS's own auth and the secret
 * is the handshake between the two, not the whole security model.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const secret = url.searchParams.get('secret') ?? ''
  const slug = url.searchParams.get('slug') ?? ''

  const expected = process.env.DRAFT_SECRET ?? 'dev-only-change-me'
  if (!safeEqual(secret, expected)) {
    return new Response('Invalid preview secret.', { status: 401 })
  }

  if (slug && !findEvent(slug)) {
    return new Response('Unknown event.', { status: 404 })
  }

  const draft = await draftMode()
  draft.enable()

  redirect(slug ? `/events/${slug}` : '/')
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
