'use client'

import { useEffect, useState } from 'react'

/**
 * The current time, but only once there is a client to ask.
 *
 * Reading `Date.now()` while rendering is a prerender hazard: under Cache
 * Components the value would be evaluated once, at build time, and then baked
 * into a static shell that every visitor receives - a hold timer frozen at
 * whatever the clock said when CI ran. Next.js refuses to build it, correctly.
 *
 * So this returns `0` until the component has mounted in a browser, and callers
 * treat `0` as "not known yet" and render a neutral placeholder. One frame
 * later the real time arrives and the countdown starts. The shell stays static,
 * and the clock stays honest.
 */
export function useNow(intervalMs = 250, active = true): number {
  const [now, setNow] = useState(0)

  useEffect(() => {
    if (!active) {
      setNow(0)
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, active])

  return now
}
