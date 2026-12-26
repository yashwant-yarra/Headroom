import { Fragment, useState } from 'react'
import { Icon } from './icons'
import { costOf, layouts, optionOf, settingText, sized, type Layout, type Plan } from './cheapest'
import { api, type Catalog, type Profile } from './sim'
import { checkSlo, type Slo } from './slo'

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

// CheapestPanel looks for the cheapest design that meets the targets under the load test above it.
export function CheapestPanel({ layout, layoutKey, catalog, profile, slo, labelOf, onUse }: {
  layout: Layout
  layoutKey: string // changes with the design
  catalog: Catalog
  profile: Profile | null // null until the load test can run
  slo: Slo
  labelOf: (id: string) => string
  onUse: (layout: Layout, profile: Profile) => void
}) {
  const [spare, setSpare] = useState(20)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<{ plan: Plan; options: Layout[]; key: string; profile: Profile; slo: Slo; spare: number } | null>(null)

  const search = async () => {
    if (!profile) return
    setError(null)
    setFound(null)
    setWorking(true)
    const options = layouts(layout, catalog)
    try {
      const goals = { p99Ms: slo.p99Ms, errorRate: slo.errorRate, spare: spare / 100 }
      const plan = await api<Plan>('/api/cheapest', { options: options.map(optionOf), profile, goals })
      setFound({ plan, options, key: layoutKey, profile, slo: { errorRate: 0.01, ...slo }, spare })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }

  return (
    <details className="fit">
      <summary>Find the cheapest design</summary>
      <p className="field__hint">
        Tries different numbers of replicas, read replicas and shards, a cache in front of each database, autoscaling and queue sizes, until it finds
        the lowest cost that meets the targets above in this load test.{slo.errorRate === undefined && ' You set no target for failures, so it allows 1%.'}
      </p>
      <label className="field">
        <span className="field__label">Room for extra traffic, %</span>
        <input type="number" min={0} max={300} value={spare} onChange={(e) => setSpare(Math.min(300, Math.max(0, Number(e.target.value) || 0)))} />
        <span className="field__hint">Real traffic goes higher than you plan for. With 0, the design only just copes.</span>
      </label>
      <button className="btn" onClick={() => void search()} disabled={working || !profile}><Icon name="search" size={16} /> {working ? 'Trying designs…' : 'Find the cheapest design'}</button>
      {error && <p className="error" role="alert">{error}</p>}
      {found && found.key !== layoutKey && <p className="stale">You've changed the design since this search. Run it again.</p>}
      {found && found.key === layoutKey && (found.plan.met
        ? <Found {...found} onUse={onUse} />
        : <NotFound {...found} labelOf={labelOf} />)}
    </details>
  )
}

function Found({ plan, options, profile, slo, spare, onUse }: {
  plan: Plan; options: Layout[]; profile: Profile; slo: Slo; spare: number; onUse: (layout: Layout, profile: Profile) => void
}) {
  const option = options[plan.option]
  const settings = plan.settings ?? []
  const next = sized(option, settings)
  const cost = costOf(next, plan.then)
  const now = costOf(options[0], plan.now)
  const { costPerMonth: _, ...goals } = slo
  const missed = checkSlo(plan.now, goals, now).filter((c) => !c.pass)
  const added = option.nodes.slice(options[0].nodes.length).map((cache) => {
    const behind = option.edges.filter((e) => e.source === cache.id).map((e) => option.nodes.find((n) => n.id === e.target)?.data.label ?? e.target)
    return `Add a cache in front of ${behind.join(' and ')}. This assumes that it can answer ${Math.round((cache.data.hitRate ?? 0) * 100)}% of reads.`
  })
  const difference = Math.round(cost) - Math.round(now)
  if (!settings.length && !added.length) {
    return <section className="fit__result" aria-live="polite"><h4 className="result__sub">Your design is already the cheapest it found</h4>
      <p className="field__hint">It costs {usd(cost)} a month and has room for {spare}% more traffic. Tried {plan.tried} designs.</p></section>
  }
  return (
    <section className="fit__result" aria-label="Cheapest design" aria-live="polite">
      <h4 className="result__sub">{usd(cost)} a month{difference < 0 ? `, ${usd(-difference)} less than now` : difference > 0 ? `, ${usd(difference)} more than now` : ', as now'}</h4>
      {difference >= 0 && (
        <p className="field__hint">
          {missed.length ? `Your design now misses its targets: ${missed.map((c) => `${c.label.toLowerCase()} ${c.actual}`).join(', ')}.` : `Your design now meets its targets, but without room for ${spare}% more traffic.`}
        </p>
      )}
      <dl className="inspector__live">
        {checkSlo(plan.then, slo, cost).map((c) => (
          <Fragment key={c.label}>
            <dt>{c.pass ? '✓' : '✗'} {c.label} {c.target}</dt>
            <dd className={c.pass ? undefined : 'slo--miss'}>{c.actual}</dd>
          </Fragment>
        ))}
      </dl>
      <ul className="fit__changes">
        {added.map((text) => <li key={text}>{text}</li>)}
        {settings.map((s) => <li key={s.node + s.field}>{settingText(s, option)}</li>)}
      </ul>
      <p className="field__hint">{plan.rushed ? `The design is large, so the search stopped after ${plan.tried} tries. Use this design and search again to look for more savings.` : `The best of ${plan.tried} designs it tried.`}</p>
      <button className="btn btn--primary" onClick={() => onUse(next, profile)}><Icon name="check" size={16} /> Use this design</button>
    </section>
  )
}

function NotFound({ plan, slo, spare, labelOf }: { plan: Plan; slo: Slo; spare: number; labelOf: (id: string) => string }) {
  const { costPerMonth: _, ...goals } = slo
  const checks = checkSlo(plan.then, goals, 0)
  const slow = checks.some((c) => !c.pass && c.label.startsWith('p99'))
  return (
    <section className="fit__result" aria-live="polite">
      <h4 className="result__sub slo--miss">No size meets these targets</h4>
      <p className="field__hint">
        Even with far more of everything, it reaches {checks.map((c) => `${c.label === 'p99 latency' ? c.label : 'a failure rate'} of ${c.actual}`.replace('p99 latency', 'a p99')).join(' and ')}.{' '}
        {plan.full ? `${labelOf(plan.full)} still fills up, and you can't add more of it.`
          : slow ? 'The work itself takes too long. Lower base latencies or put fewer steps in the way.'
            : checks.every((c) => c.pass) ? `It would meet them without the ${spare}% extra traffic.`
              : 'Something fails whatever the size. Look at outages, timeouts and circuit breakers.'}
      </p>
    </section>
  )
}
