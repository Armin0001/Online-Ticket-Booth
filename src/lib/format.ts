/**
 * Display formatting. Pure, isomorphic, and pinned to Europe/Paris so the
 * server and the browser always agree - a locale-dependent or timezone-
 * dependent string here is a hydration mismatch waiting to happen.
 */

const TZ = 'Europe/Paris'

export function euros(cents: number): string {
  return (
    '€' +
    (cents / 100).toLocaleString('en-IE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  )
}

/** "€52" - no decimals, for tier chips and "from" prices. */
export function eurosShort(cents: number): string {
  return '€' + Math.round(cents / 100)
}

// en-US rather than en-GB purely for the abbreviations: en-GB renders
// September as "Sept", and the design's date rail is built on three-letter
// months. The parts are reassembled by hand below, so locale ordering is moot.
const dayFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** "THU 2 OCT" */
export function dayLabel(iso: string): string {
  const parts = dayFmt.formatToParts(new Date(iso))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return (get('weekday') + ' ' + get('day') + ' ' + get('month')).toUpperCase()
}

/** "20:30" */
export function timeLabel(iso: string): string {
  return timeFmt.format(new Date(iso))
}

/** "THU 2 OCT · 20:30" */
export function whenLabel(iso: string): string {
  return dayLabel(iso) + ' · ' + timeLabel(iso)
}

/** "4:52" - a hold countdown. Clamped at zero. */
export function mmss(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return m + ':' + String(s).padStart(2, '0')
}

/** "2d 14h" / "14h 20m" / "6m" - a coarse countdown to an on-sale moment. */
export function untilLabel(ms: number): string {
  if (ms <= 0) return 'now'
  const mins = Math.floor(ms / 60000)
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const minutes = mins % 60
  if (days > 0) return days + 'd ' + hours + 'h'
  if (hours > 0) return hours + 'h ' + minutes + 'm'
  return minutes + 'm'
}

/** "2s ago" / "4m ago" - freshness stamps. */
export function agoLabel(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000))
  if (secs < 60) return secs + 's ago'
  const mins = Math.round(secs / 60)
  if (mins < 60) return mins + 'm ago'
  return Math.round(mins / 60) + 'h ago'
}
