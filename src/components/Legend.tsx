import { eurosShort } from '@/lib/format'
import type { VenueSummary } from '@/lib/events'

/**
 * Price tiers and seat states.
 *
 * A Server Component with no dynamic reads, so it lands in the prerendered
 * shell alongside the seat geometry - visible before any availability arrives.
 *
 * Each state carries a shape as well as a colour: sold is a hatched square,
 * held is a dot, yours is a ring. Tier is the one accent at three strengths,
 * which means tier is never the only thing distinguishing two seats you have to
 * tell apart.
 */
export function Legend({ tiers }: { tiers: VenueSummary['tiers'] }) {
  return (
    <div className="legend">
      <div className="legend__group legend__group--tiers">
        <div className="legend__cap">PRICE TIER</div>
        <div className="legend__col">
          {tiers.map((tier) => (
            <div key={tier.tier} className="legend__row">
              <span
                className="swatch"
                style={{
                  background:
                    tier.tier === 1
                      ? 'var(--ember)'
                      : tier.tier === 2
                        ? 'var(--ember-mid)'
                        : 'var(--ember-dim)',
                }}
                aria-hidden="true"
              />
              <span>Tier {tier.tier}</span>
              <span className="legend__price">{eurosShort(tier.total)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="legend__sep" aria-hidden="true" />

      <div className="legend__group">
        <div className="legend__cap">SEAT STATE</div>
        <div className="legend__grid">
          <div className="legend__row">
            <span
              className="swatch swatch--state"
              style={{ background: 'var(--ember)' }}
              aria-hidden="true"
            />
            <span>Available</span>
          </div>
          <div className="legend__row">
            <span
              className="swatch swatch--state"
              style={{ background: 'var(--hatch)', borderRadius: 1 }}
              aria-hidden="true"
            />
            <span>
              Sold <span className="dim">(square)</span>
            </span>
          </div>
          <div className="legend__row">
            <span
              className="swatch swatch--state"
              style={{
                background:
                  'radial-gradient(circle at 50% 50%,#7C766C 0 1.9px,#262320 2.3px)',
              }}
              aria-hidden="true"
            />
            <span>
              Held <span className="dim">(dot)</span>
            </span>
          </div>
          <div className="legend__row">
            <span
              className="swatch swatch--state"
              style={{
                background: 'var(--mine)',
                boxShadow: '0 0 0 2px var(--ink), 0 0 0 3.5px var(--mine)',
              }}
              aria-hidden="true"
            />
            <span>
              Yours <span className="dim">(ring)</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
