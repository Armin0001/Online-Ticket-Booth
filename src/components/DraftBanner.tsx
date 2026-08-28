/**
 * Shown only while Draft Mode is on.
 *
 * Draft Mode is what lets an organiser look at an unpublished event exactly as
 * a buyer eventually will - same route, same components, same seat map - rather
 * than at a separate "preview" screen that drifts from the real one. The cost
 * of that is that the page is unmistakably not public, hence this bar.
 */
export function DraftBanner({ label }: { label: string }) {
  return (
    <div className="draftbar" role="status">
      <span>DRAFT PREVIEW · {label.toUpperCase()}</span>
      <span>Not visible to the public.</span>
      <a href="/api/draft/disable">Exit preview</a>
    </div>
  )
}
