'use client'

import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useOptimistic,
  useReducer,
  useRef,
  type ReactNode,
} from 'react'
import { SEAT_IDS } from '@/lib/venue'
import { decodeState, type SeatState } from '@/lib/store/types'
import {
  clearSelectionAction,
  holdSeatAction,
  releaseSeatAction,
} from '@/actions/seats'
import type { SeatActionState } from '@/actions/types'
import { resyncAction } from '@/actions/checkout'

/**
 * Client-side seat state.
 *
 * Three sources feed this, and the order matters:
 *
 *  1. The server stream (`HydrateSeats`) sets the baseline once the uncached
 *     seat read resolves. Before that, `codes` is null and the map renders as
 *     the shimmering skeleton - which is the prerendered shell doing its job.
 *  2. Server Action results are authoritative. Whatever the server says the
 *     caller holds, wins, including when it says "you lost that race".
 *  3. SSE frames from other buyers. Applied only when newer than what we have,
 *     which is what the version counter is for.
 *
 * On top of the confirmed state sits a `useOptimistic` overlay so a click
 * paints instantly and unwinds by itself if the server disagrees.
 *
 * ## Why the slug arrives with the data rather than as a prop
 *
 * This provider lives in the event layout, above every Suspense boundary in the
 * subtree - so anything it reads at render time is read above those boundaries
 * too. Awaiting `params` in the layout and calling `useParams()` here were both
 * tried, and Cache Components rejects both, correctly: either one turns the
 * entire subtree into runtime data and costs the seat map its static shell.
 *
 * So the slug travels with the streamed payload instead. Nothing above a
 * boundary needs to know it, and the components that need it for links take it
 * as a prop from the page, which knows its own params at build time.
 */

export type ResolvedSeatState = SeatState | 'mine'

type Confirmed = {
  /** Known once the streamed payload lands. */
  slug: string | null
  /** 412 chars, or null while the seat grid is still streaming. */
  codes: string | null
  mine: string[]
  expiresAt: number | null
  version: number
  error: string | null
  /** Seats that just lost a race; drives the red flash. */
  conflicts: string[]
  /** When the confirmed state last changed, for the freshness stamp. */
  updatedAt: number
}

type Action =
  | {
      type: 'hydrate'
      slug: string
      codes: string
      mine: string[]
      expiresAt: number | null
      version: number
    }
  | {
      type: 'sse'
      version: number
      changes: { seat: string; state: SeatState }[]
      mine: string[]
    }
  | { type: 'result'; result: SeatActionState }
  | { type: 'expire' }
  | { type: 'dismiss' }

const INDEX = new Map(SEAT_IDS.map((id, i) => [id, i]))

function withCode(codes: string, seatId: string, state: SeatState): string {
  const i = INDEX.get(seatId)
  if (i === undefined) return codes
  const code = state === 'sold' ? 's' : state === 'held' ? 'h' : 'a'
  return codes.slice(0, i) + code + codes.slice(i + 1)
}

function reducer(state: Confirmed, action: Action): Confirmed {
  switch (action.type) {
    case 'hydrate':
      return {
        ...state,
        slug: action.slug,
        codes: action.codes,
        mine: action.mine,
        expiresAt: action.expiresAt,
        version: Math.max(state.version, action.version),
        updatedAt: Date.now(),
      }

    case 'sse': {
      // Out-of-order or replayed frame: ignore it rather than rewind the map.
      if (state.codes === null || action.version <= state.version) return state
      let codes = state.codes
      for (const change of action.changes) {
        codes = withCode(codes, change.seat, change.state)
      }
      // Seats we hold that someone else now owns are no longer ours.
      const lost = new Set(
        action.changes.filter((c) => !action.mine.includes(c.seat)).map((c) => c.seat),
      )
      return {
        ...state,
        codes,
        version: action.version,
        mine: state.mine.filter((s) => !lost.has(s) || action.mine.includes(s)),
        updatedAt: Date.now(),
      }
    }

    case 'result': {
      const { result } = action
      let codes = state.codes
      if (codes) {
        // Anything the server says we hold is held; anything we dropped is free.
        for (const seatId of state.mine) {
          if (!result.seatIds.includes(seatId)) {
            codes = withCode(codes, seatId, 'available')
          }
        }
        for (const seatId of result.seatIds) codes = withCode(codes, seatId, 'held')
        for (const seatId of result.conflicts) codes = withCode(codes, seatId, 'held')
      }
      return {
        ...state,
        codes,
        mine: result.seatIds,
        expiresAt: result.expiresAt,
        error: result.ok ? null : result.message,
        conflicts: result.conflicts,
        updatedAt: Date.now(),
      }
    }

    case 'expire':
      return { ...state, mine: [], expiresAt: null }

    case 'dismiss':
      return { ...state, error: null, conflicts: [] }
  }
}

/** The optimistic overlay: one seat being added or removed, right now. */
type Patch = { seat: string; kind: 'hold' | 'release' }

function applyPatch(state: Confirmed, patch: Patch): Confirmed {
  if (patch.kind === 'hold') {
    if (state.mine.includes(patch.seat)) return state
    return {
      ...state,
      mine: [...state.mine, patch.seat].sort(
        (a, b) => (INDEX.get(a) ?? 0) - (INDEX.get(b) ?? 0),
      ),
      // A first selection starts the clock immediately in the UI; the server's
      // real expiry lands a moment later and replaces this.
      expiresAt: state.expiresAt ?? Date.now() + 5 * 60 * 1000,
      error: null,
    }
  }
  const mine = state.mine.filter((s) => s !== patch.seat)
  return { ...state, mine, expiresAt: mine.length === 0 ? null : state.expiresAt }
}

type SeatMapValue = {
  /** Null until the streamed payload lands. */
  slug: string | null
  /** Null while streaming. */
  codes: string | null
  mine: string[]
  mineSet: Set<string>
  expiresAt: number | null
  error: string | null
  conflicts: Set<string>
  isPending: boolean
  /** Seats still free. Derived from the availability string, not sent. */
  remaining: number | null
  updatedAt: number
  stateOf: (seatId: string) => ResolvedSeatState | 'loading'
  toggle: (seatId: string) => void
  release: (seatId: string) => void
  clear: () => void
  dismiss: () => void
  hydrate: (payload: {
    slug: string
    codes: string
    mine: string[]
    expiresAt: number | null
    version: number
  }) => void
}

const Ctx = createContext<SeatMapValue | null>(null)

export function useSeatMap(): SeatMapValue {
  const value = useContext(Ctx)
  if (!value) throw new Error('useSeatMap must be used inside <SeatMapProvider>')
  return value
}

export function SeatMapProvider({ children }: { children: ReactNode }) {
  const [confirmed, dispatch] = useReducer(reducer, {
    slug: null,
    codes: null,
    mine: [],
    expiresAt: null,
    version: 0,
    error: null,
    conflicts: [],
    updatedAt: 0,
  })

  const [optimistic, addOptimistic] = useOptimistic(confirmed, applyPatch)

  // Refs, not state: the SSE handler and the actions need the current values
  // without the subscription being torn down and rebuilt on every seat click.
  const mineRef = useRef<string[]>(confirmed.mine)
  mineRef.current = confirmed.mine

  const confirmedRef = useRef<Confirmed>(confirmed)
  confirmedRef.current = confirmed

  const hydrate = useCallback(
    (payload: {
      slug: string
      codes: string
      mine: string[]
      expiresAt: number | null
      version: number
    }) => {
      startTransition(() => dispatch({ type: 'hydrate', ...payload }))
    },
    [],
  )

  // ------------------------------------------------------------------ stream

  const slug = confirmed.slug

  useEffect(() => {
    if (!slug) return

    const source = new EventSource('/api/events/' + slug + '/stream')
    let resyncTimer: ReturnType<typeof setTimeout> | null = null

    source.addEventListener('seats', (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as {
        version: number
        changes: { seat: string; state: SeatState }[]
        mine: string[]
      }
      startTransition(() =>
        dispatch({
          type: 'sse',
          version: data.version,
          changes: data.changes,
          mine: data.mine,
        }),
      )

      // Someone else's purchase changes the remaining count, which is
      // server-rendered and uncached. Ask the server to re-read it - debounced,
      // because an on-sale minute produces a lot of these.
      if (data.changes.some((c) => c.state === 'sold')) {
        if (resyncTimer) clearTimeout(resyncTimer)
        resyncTimer = setTimeout(() => {
          startTransition(async () => {
            await resyncAction()
          })
        }, 1200)
      }
    })

    return () => {
      if (resyncTimer) clearTimeout(resyncTimer)
      source.close()
    }
  }, [slug])

  // ------------------------------------------------------------------ expiry

  useEffect(() => {
    if (!confirmed.expiresAt) return
    const remaining = confirmed.expiresAt - Date.now()
    if (remaining <= 0) {
      dispatch({ type: 'expire' })
      return
    }
    const timer = setTimeout(() => dispatch({ type: 'expire' }), remaining)
    return () => clearTimeout(timer)
  }, [confirmed.expiresAt])

  // ----------------------------------------------------------------- actions

  /** The previous state an action receives. Built from confirmed, never optimistic. */
  const prevState = (current: Confirmed): SeatActionState => ({
    ok: true,
    seatIds: current.mine,
    expiresAt: current.expiresAt,
    message: null,
    conflicts: [],
    at: current.updatedAt,
  })

  const run = useCallback(
    (seatId: string, kind: 'hold' | 'release') => {
      const current = confirmedRef.current
      if (!current.slug) return

      const form = new FormData()
      form.set('slug', current.slug)
      form.set('seat', seatId)

      startTransition(async () => {
        addOptimistic({ seat: seatId, kind })
        const action = kind === 'hold' ? holdSeatAction : releaseSeatAction
        const result = await action(prevState(current), form)
        startTransition(() => dispatch({ type: 'result', result }))
      })
    },
    [addOptimistic],
  )

  const clear = useCallback(() => {
    const current = confirmedRef.current
    if (!current.slug) return

    const form = new FormData()
    form.set('slug', current.slug)

    startTransition(async () => {
      for (const seatId of mineRef.current) {
        addOptimistic({ seat: seatId, kind: 'release' })
      }
      const result = await clearSelectionAction(prevState(current), form)
      startTransition(() => dispatch({ type: 'result', result }))
    })
  }, [addOptimistic])

  const dismiss = useCallback(() => dispatch({ type: 'dismiss' }), [])

  const mineSet = useMemo(() => new Set(optimistic.mine), [optimistic.mine])
  const conflicts = useMemo(() => new Set(optimistic.conflicts), [optimistic.conflicts])

  const remaining = useMemo(() => {
    if (optimistic.codes === null) return null
    let free = 0
    for (const code of optimistic.codes) if (code === 'a') free++
    return free
  }, [optimistic.codes])

  const stateOf = useCallback(
    (seatId: string): ResolvedSeatState | 'loading' => {
      if (optimistic.codes === null) return 'loading'
      if (mineSet.has(seatId)) return 'mine'
      const i = INDEX.get(seatId)
      if (i === undefined) return 'sold'
      return decodeState(optimistic.codes[i] ?? 'a')
    },
    [optimistic.codes, mineSet],
  )

  const toggle = useCallback(
    (seatId: string) => {
      if (mineSet.has(seatId)) run(seatId, 'release')
      else run(seatId, 'hold')
    },
    [mineSet, run],
  )

  const release = useCallback((seatId: string) => run(seatId, 'release'), [run])

  const value = useMemo<SeatMapValue>(
    () => ({
      slug: optimistic.slug,
      codes: optimistic.codes,
      mine: optimistic.mine,
      mineSet,
      expiresAt: optimistic.expiresAt,
      error: optimistic.error,
      conflicts,
      isPending: optimistic !== confirmed,
      remaining,
      updatedAt: optimistic.updatedAt,
      stateOf,
      toggle,
      release,
      clear,
      dismiss,
      hydrate,
    }),
    [
      optimistic,
      confirmed,
      mineSet,
      conflicts,
      remaining,
      stateOf,
      toggle,
      release,
      clear,
      dismiss,
      hydrate,
    ],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
