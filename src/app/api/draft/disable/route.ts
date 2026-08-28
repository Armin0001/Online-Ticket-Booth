import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'

/** Leave the organiser preview and go back to seeing what the public sees. */
export async function GET() {
  const draft = await draftMode()
  draft.disable()
  redirect('/')
}
