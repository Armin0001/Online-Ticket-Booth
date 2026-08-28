import 'react'

/**
 * `<ViewTransition>` ships in the React build Next.js vendors for the App
 * Router, but it is not in the published `react` type definitions yet.
 *
 * Verified against this exact install:
 *   node -e "console.log(Object.keys(
 *     require('next/dist/compiled/react/cjs/react.development.js')
 *   ).filter(k => /View/.test(k)))"
 *   => [ 'ViewTransition' ]
 *
 * Declaring the real shape here keeps the call sites type-checked. Delete this
 * file once the export lands in `@types/react`.
 */
declare module 'react' {
  type ViewTransitionClass = string | Record<string, string>

  interface ViewTransitionProps {
    children?: import('react').ReactNode
    /** Shared name, for morphing one element into another across a navigation. */
    name?: string
    enter?: ViewTransitionClass
    exit?: ViewTransitionClass
    update?: ViewTransitionClass
    share?: ViewTransitionClass
    default?: ViewTransitionClass
    onEnter?: (element: Element, types: string[]) => void
    onExit?: (element: Element, types: string[]) => void
    onShare?: (element: Element, types: string[]) => void
    onUpdate?: (element: Element, types: string[]) => void
  }

  export const ViewTransition: import('react').ExoticComponent<ViewTransitionProps>
}
