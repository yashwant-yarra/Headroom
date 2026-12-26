import { useState } from 'react'
import { Icon, IconButton } from './icons'
import { challengeIssue } from './challengeRules'
import { costOf, layouts, optionOf, sized, type Plan } from './cheapest'
import { toGraph, type Design } from './design'
import { challengeLink } from './navigation'
import { MAX_NAME, MAX_TASK, packChallenge, shareable, targetsText } from './sharedChallenge'
import { api, type Catalog, type Profile, type Report } from './sim'
import { checkSlo, hasSlo, type SloCheck } from './slo'

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const list = new Intl.ListFormat('en-GB')

// searched is false if the design is too large to look for an answer.
type Made = { key: string; link: string; missed: SloCheck[]; searched: boolean; cheapest: number | null; possible: boolean }

// ChallengeMaker turns the design, its load test and its targets into a challenge to share by link.
export function ChallengeMaker({ design, snapshot, catalog, profile, onCopy }: {
  design: Design // with the targets
  snapshot: string // changes with the design
  catalog: Catalog
  profile: Profile | null // null until the load test can run
  onCopy: (link: string) => void
}) {
  const [name, setName] = useState('')
  const [task, setTask] = useState('')
  const [emptied, setEmptied] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<Made | null>(null)
  const slo = design.slo ?? {}
  const queues = design.nodes.some((n) => n.data.kind === 'queue' || n.data.kind === 'pubsub')
  const catchUp = queues && emptied
  const key = JSON.stringify([snapshot, profile, name, task, catchUp])

  const make = async () => {
    if (!profile) return
    setError(null)
    setMade(null)
    setWorking(true)
    const test = shareable(profile)
    const graph = toGraph(design.nodes, design.edges, design.requestTypes)
    const options = layouts({ nodes: design.nodes, edges: design.edges, requestTypes: design.requestTypes ?? [] }, catalog)
    try {
      const [now, plan] = await Promise.all([
        api<Report>('/api/loadtest', { graph, profile: test }),
        api<Plan>('/api/cheapest', { options: options.map(optionOf), profile: test, goals: { p99Ms: slo.p99Ms, errorRate: slo.errorRate } }).catch(() => null),
      ])
      const best = plan && sized(options[plan.option], plan.settings ?? [])
      const cheapest = plan?.met ? costOf(best!, plan.then) : null
      setMade({
        key,
        link: location.origin + challengeLink(packChallenge({ name, task, design, profile: test, catchUp })),
        missed: checkSlo(now, slo, costOf(options[0], now), catchUp).filter((c) => !c.pass),
        searched: plan !== null,
        cheapest,
        possible: cheapest !== null && checkSlo(plan!.then, slo, cheapest, catchUp).every((c) => c.pass) && !challengeIssue(best!, design, catalog, test.outages),
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }

  return (
    <details className="fit">
      <summary>Make this a challenge</summary>
      <p className="field__hint">
        Share the design as it is now with the load test and targets above, and let others fix it. They can change the design, but not what a component can do or cost.
      </p>
      <label className="field">
        <span className="field__label">Name</span>
        <input type="text" maxLength={MAX_NAME} value={name} placeholder="Survive ticket day" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">What happened, and what should they do? (optional)</span>
        <textarea className="fit__prose" rows={3} maxLength={MAX_TASK} value={task} onChange={(e) => setTask(e.target.value)} />
      </label>
      {queues && (
        <label className="fit__check">
          <input type="checkbox" checked={emptied} onChange={(e) => setEmptied(e.target.checked)} />
          <span>Queues have to be empty, or nearly, by the end</span>
        </label>
      )}
      <p className="field__hint">{hasSlo(slo) ? `Targets: ${targetsText(slo, catchUp)}.` : 'Set at least one target above.'}</p>
      <button className="btn" onClick={() => void make()} disabled={working || !profile || !name.trim() || !hasSlo(slo)}>{working ? 'Checking it…' : 'Check it and make a link'}</button>
      {error && <p className="error" role="alert">{error}</p>}
      {made && made.key !== key && <p className="stale">You've changed the challenge since you made the link. Make a new one.</p>}
      {made && made.key === key && <Result made={made} limit={slo.costPerMonth} onCopy={onCopy} />}
    </details>
  )
}

function Result({ made: { link, missed, searched, cheapest, possible }, limit, onCopy }: { made: Made; limit?: number; onCopy: (link: string) => void }) {
  if (!missed.length) {
    return (
      <section className="fit__result" aria-live="polite">
        <h4 className="result__sub slo--miss">There is nothing to solve yet</h4>
        <p className="field__hint">This design already meets every target. Make the test harder, tighten the targets, or take something away.</p>
      </section>
    )
  }
  return (
    <section className="fit__result" aria-label="Your challenge" aria-live="polite">
      <h4 className="result__sub">Your challenge is ready</h4>
      <p className="field__hint">
        As it stands, the design misses {list.format(missed.map((c) => `${c.label === 'p99 latency' ? c.label : c.label.toLowerCase()} (${c.actual})`))}.{' '}
        {possible ? `It can be solved: the cheapest answer the search found costs ${usd(cheapest!)} a month.`
          : cheapest !== null && limit !== undefined && cheapest > limit ? `The cheapest answer the search found costs ${usd(cheapest)} a month, over your target. Raise the target, or make sure that you know a cheaper way.`
            : `${searched ? 'The search found no answer.' : 'The design is too large to search for an answer.'} Solve it yourself before you share it.`}
      </p>
      <div className="result__actions">
        <IconButton look="primary" icon="link" label="Copy challenge link" onClick={() => onCopy(link)} />
        <a className="btn btn--icon" href={link} target="_blank" rel="noopener" aria-label="Try it in a new tab" title="Try it in a new tab"><Icon name="external" /></a>
      </div>
    </section>
  )
}
