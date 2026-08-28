'use client'

import { useEffect, useState } from 'react'
import { untilLabel } from '@/lib/format'

/**
 * A live countdown to an on-sale moment.
 *
 * Client-only, and it has to be. "Two days from now" is not a fact about the
 * page, it is a fact about when someone is looking at it - computing it on the
 * server would bake the build machine's clock into a static shell and show
 * every later visitor a countdown frozen at deploy time. Cache Components
 * refuses to prerender that, which is the correct answer.
 *
 * So it renders a placeholder until it has mounted and can ask the browser what
 * time it is. That is one frame, and it is the difference between a number that
 * is right and a number that is merely present.
 */
export function Countdown({
  target,
  prefix = 'On sale in ',
  placeholder = 'soon',
  passedLabel = 'On sale now',
}: {
  target: string
  prefix?: string
  placeholder?: string
  /** Once the moment arrives, "On sale in now" is not a sentence. */
  passedLabel?: string
}) {
  const [label, setLabel] = useState<string | null>(null)
  const [passed, setPassed] = useState(false)

  useEffect(() => {
    const at = new Date(target).getTime()
    const update = () => {
      const remaining = at - Date.now()
      setPassed(remaining <= 0)
      setLabel(untilLabel(remaining))
    }
    update()
    const timer = setInterval(update, 30_000)
    return () => clearInterval(timer)
  }, [target])

  if (passed) return <>{passedLabel}</>

  return (
    <>
      {prefix}
      {label ?? placeholder}
    </>
  )
}
