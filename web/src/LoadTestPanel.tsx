import { Fragment, useState } from 'react'
import type { Profile, Report, RequestReport, RequestSummary } from './sim'
import type { Slo, SloCheck } from './slo'
import { fmt, heat, ms } from './SysNode'

const shapes: { type: Profile['type']; name: string; hint: string }[] = [
  { type: 'ramp', name: 'Ramp up', hint: 'Grow traffic steadily to find where it breaks.' },
  { type: 'spike', name: 'Spike', hint: 'Hold the start rate, burst to the peak, then drop back.' },
  { type: 'soak', name: 'Steady', hint: 'Hold the peak rate the whole time.' },
]

export type Baseline = { report: Report; cost: number }

export function LoadTestPanel({ rps, canRun, report, running, error, onRun, labelOf, onHighlight, components, initialProfile, slo, onSlo, checks, cost, baseline, onPin, onUnpin }: {
  rps: number
  initialProfile?: Profile // a challenge's test; remount with a new key to change it
  slo: Slo
  onSlo: (slo: Slo) => void
  checks: SloCheck[] | null
  cost: number // monthly cost at the report's peak replicas
  baseline: Baseline | null
  onPin: () => void
  onUnpin: () => void
  components: string[] // ids that can be taken down
  canRun: boolean
  report: Report | null
  running: boolean
  error: string | null
  onRun: (p: Profile) => void
  labelOf: (id: string) => string
  onHighlight: (id: string) => void
}) {
  const [profile, setProfile] = useState<Omit<Profile, 'peakRps' | 'outage'> & { peakRps?: number }>(() => {
    const { outage: _, ...rest } = initialProfile ?? { type: 'ramp', startRps: 0, durationS: 60 }
    return rest
  })
  const set = (patch: Partial<Profile>) => setProfile((p) => ({ ...p, ...patch }))
  const num = (v: string, max: number) => Math.min(max, Math.max(0, Number(v) || 0))
  const peakRps = profile.peakRps ?? Math.min(1e6, Math.max(100, rps * 3))
  const [outage, setOutage] = useState(initialProfile?.outage ?? { node: '', atS: 20, forS: 10 })
  const target = (key: keyof Slo, scale = 1) => (
    <input type="number" min={0} placeholder="any" value={slo[key] === undefined ? '' : +(slo[key]! * scale).toFixed(4)}
      onChange={(e) => {
        const { [key]: _, ...rest } = slo
        const v = Number(e.target.value)
        onSlo(e.target.value === '' || !Number.isFinite(v) || v < 0 ? rest : { ...rest, [key]: v / scale })
      }} />
  )
  const outageNode = components.includes(outage.node) ? outage.node : ''
  const outageOK = !outageNode || outage.atS < profile.durationS

  return (
    <div className="loadtest">
      <fieldset className="shape">
        <legend className="field__label">Traffic shape</legend>
        {shapes.map((s) => (
          <label key={s.type} className={`shape__opt${profile.type === s.type ? ' shape__opt--on' : ''}`}>
            <input type="radio" name="shape" checked={profile.type === s.type} onChange={() => set({ type: s.type })} />
            <span>{s.name}</span>
          </label>
        ))}
        <p className="field__hint">{shapes.find((s) => s.type === profile.type)?.hint}</p>
      </fieldset>
      <div className="row3">
        {profile.type !== 'soak' && (
          <label className="field">
            <span className="field__label">Start req/s</span>
            <input type="number" min={0} value={profile.startRps} onChange={(e) => set({ startRps: num(e.target.value, 1e6) })} />
          </label>
        )}
        <label className="field">
          <span className="field__label">Peak req/s</span>
          <input type="number" min={0} max={1e6} value={peakRps} onChange={(e) => set({ peakRps: num(e.target.value, 1e6) })} />
        </label>
        <label className="field">
          <span className="field__label">Seconds</span>
          <input type="number" min={1} max={600} value={profile.durationS} onChange={(e) => set({ durationS: Math.max(1, num(e.target.value, 600)) })} />
        </label>
      </div>
      <fieldset className="inspector__group">
        <legend className="field__label">Targets</legend>
        <div className="row3">
          <label className="field"><span className="field__label">p99 under ms</span>{target('p99Ms')}</label>
          <label className="field"><span className="field__label">Failures under %</span>{target('errorRate', 100)}</label>
          <label className="field"><span className="field__label">Cost under $/mo</span>{target('costPerMonth')}</label>
        </div>
      </fieldset>
      <fieldset className="inspector__group">
        <legend className="field__label">Outage</legend>
        <label className="field">
          <span className="field__label">Take a component down</span>
          <select value={outageNode} onChange={(e) => setOutage((o) => ({ ...o, node: e.target.value }))}>
            <option value="">No outage</option>
            {components.map((id) => <option key={id} value={id}>{labelOf(id)}</option>)}
          </select>
        </label>
        {outageNode && (
          <div className="row3">
            <label className="field">
              <span className="field__label">At second</span>
              <input type="number" min={0} max={600} value={outage.atS} onChange={(e) => setOutage((o) => ({ ...o, atS: num(e.target.value, 600) }))} />
            </label>
            <label className="field">
              <span className="field__label">For seconds</span>
              <input type="number" min={1} max={600} value={outage.forS} onChange={(e) => setOutage((o) => ({ ...o, forS: Math.max(1, num(e.target.value, 600)) }))} />
            </label>
          </div>
        )}
        {!outageOK && <p className="field__hint">The outage has to start before the test ends.</p>}
      </fieldset>
      <button className="btn btn--primary" onClick={() => onRun({ ...profile, peakRps, ...(outageNode ? { outage: { ...outage, node: outageNode } } : {}) })} disabled={running || !canRun || !outageOK}>
        {running ? 'Running load test…' : 'Run load test'}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      {report && <Result report={report} labelOf={labelOf} onHighlight={onHighlight} checks={checks} cost={cost} baseline={baseline} onPin={onPin} onUnpin={onUnpin} />}
    </div>
  )
}

function Result({ report, labelOf, onHighlight, checks, cost, baseline, onPin, onUnpin }: {
  report: Report
  labelOf: (id: string) => string
  onHighlight: (id: string) => void
  checks: SloCheck[] | null
  cost: number
  baseline: Baseline | null
  onPin: () => void
  onUnpin: () => void
}) {
  const missed = checks?.filter((c) => !c.pass).length ?? 0
  const util = Object.entries(report.peakUtil)
    .filter(([, u]) => u > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
  return (
    <section className="result" aria-live="polite">
      <h3 className="result__headline">
        {report.firstSaturated ? `First saturation at ${fmt(report.saturatedAtRps ?? 0)} req/s` : 'Held up the whole way'}
      </h3>
      <p className="result__detail">
        {report.firstSaturated ? (
          <>
            <button className="linkish" onClick={() => onHighlight(report.firstSaturated!)}>{labelOf(report.firstSaturated)}</button> maxes out first.{' '}
            {report.breakingRps
              ? `The failure rate first exceeded 1% at ${fmt(report.breakingRps)} req/s. `
              : 'The failure rate stayed at or below 1%. '}
          </>
        ) : (
          'Nothing reached full capacity. '
        )}
        Worst latency {ms(report.peakLatencyMs)} (p99 {ms(report.peakP99Ms)}), worst failure rate {Math.round(report.maxErrorRate * 100)}%.
        {!!report.atLimit?.length && ` ${report.atLimit.map(labelOf).join(' and ')} reached the limit on requests at once. Look for a slow component downstream.`}
        {report.profile.outage && ` ${labelOf(report.profile.outage.node)} was down from ${report.profile.outage.atS} s for ${report.profile.outage.forS} s.`}
      </p>
      {!!checks?.length && (
        <section aria-label="Targets">
          <h4 className={`result__sub slo${missed ? ' slo--miss' : ' slo--pass'}`}>{missed ? `Misses ${missed} of ${checks.length} targets` : 'Meets every target'}</h4>
          <dl className="inspector__live">
            {checks.map((c) => (
              <Fragment key={c.label}>
                <dt>{c.pass ? '✓' : '✗'} {c.label} {c.target}</dt>
                <dd className={c.pass ? undefined : 'slo--miss'}>{c.actual}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}
      <Chart report={report} baseline={baseline?.report} />
      {baseline && baseline.report !== report && <Compare before={baseline} after={{ report, cost }} />}
      <div className="result__actions">
        {baseline?.report === report ? <span className="field__hint">Pinned as the baseline. Change the design and run again to compare.</span> :
          <button className="btn btn--quiet" onClick={onPin}>Pin as baseline</button>}
        {baseline && <button className="btn btn--quiet" onClick={onUnpin}>Unpin baseline</button>}
      </div>
      {!!report.requestTypes?.length && (
        <section aria-label="Load test results by request type">
          <h4 className="result__sub">Results by request type</h4>
          <dl className="inspector__live">
            {report.requestTypes.map((req) => (
              <RequestResult key={req.id} request={req} />
            ))}
          </dl>
        </section>
      )}
      {report.peakReplicas && (
        <>
          <h4 className="result__sub">Autoscaling peak</h4>
          <dl className="inspector__live">
            {Object.entries(report.peakReplicas).map(([id, n]) => (
              <Fragment key={id}><dt>{labelOf(id)}</dt><dd>{n} replicas</dd></Fragment>
            ))}
          </dl>
        </>
      )}
      <h4 className="result__sub">Busiest components at peak</h4>
      <ul className="util">
        {util.map(([id, u]) => (
          <li key={id}>
            <button className="linkish" onClick={() => onHighlight(id)}>{labelOf(id)}</button>
            <span className={`util__bar util__bar--${heat(u)}`} style={{ width: `${Math.min(u, 1.5) / 1.5 * 100}%` }} />
            <span className="util__pct">{Math.round(u * 100)}%</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 })

function RequestResult({ request }: { request: RequestReport }) {
  const name = request.label || 'Unnamed request'
  const share = request.queueableShare ?? 0
  if (request.queueable) {
    return (
      <>
        {request.synchronous && share < 1 && (
          <RequestResultRows label={`${name} · synchronous`} share={request.share * (1 - share)} summary={request.synchronous} />
        )}
        <RequestResultRows label={`${name} · queueable`} share={request.share * share} summary={request.queueable} queueable />
      </>
    )
  }
  return <RequestResultRows label={name} share={request.share} summary={request} />
}

function RequestResultRows({ label, share, summary, queueable }: { label: string; share: number; summary: RequestSummary; queueable?: boolean }) {
  return (
    <>
      <dt>{label} · {percent.format(share)}</dt>
      <dd>{fmt(summary.peakRps)} req/s peak</dd>
      <dt>{percent.format(summary.maxErrorRate)} worst failure rate</dt>
      <dd>{ms(summary.peakLatencyMs)} peak avg latency</dd>
      <dt>Peak p99</dt>
      <dd>{ms(summary.peakP99Ms)}</dd>
      <dt>{queueable ? 'Responses at end' : 'Served at end'}</dt>
      <dd>{fmt(summary.finalThroughput)} req/s</dd>
    </>
  )
}

// Compare shows how the current test moved against the pinned baseline.
function Compare({ before, after }: { before: Baseline; after: Baseline }) {
  const rows: [string, (b: Baseline) => number, (n: number) => string, boolean][] = [
    ['Failures began at', (b) => b.report.breakingRps ?? Infinity, (n) => n === Infinity ? 'never' : `${fmt(n)} req/s`, true],
    ['Worst failure rate', (b) => b.report.maxErrorRate, (n) => `${(n * 100).toFixed(1)}%`, false],
    ['Peak p99', (b) => b.report.peakP99Ms, ms, false],
    ['Cost at peak', (b) => b.cost, (n) => `$${Math.round(n).toLocaleString()}/mo`, false],
  ]
  return (
    <section aria-label="Compared with the baseline">
      <h4 className="result__sub">Against the baseline</h4>
      <dl className="inspector__live">
        {rows.map(([label, get, show, higherIsBetter]) => {
          const was = get(before)
          const now = get(after)
          const better = now === was ? undefined : (now > was) === higherIsBetter
          return (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd className={better === undefined ? undefined : better ? 'slo--pass' : 'slo--miss'}>{show(was)} → {show(now)}</dd>
            </Fragment>
          )
        })}
      </dl>
    </section>
  )
}

// Chart plots offered vs served traffic, with failures shaded and the breaking point marked.
// A pinned baseline is drawn underneath on the same axes.
function Chart({ report, baseline }: { report: Report; baseline?: Report }) {
  const W = 290
  const H = 130
  const s = report.series
  if (s.length < 2) return null
  const b = baseline && baseline !== report ? baseline.series : []
  const maxT = Math.max(s[s.length - 1].t, b.at(-1)?.t ?? 0)
  const maxR = Math.max(...s.map((p) => p.rps), ...b.map((p) => p.rps), 1)
  const x = (t: number) => (t / maxT) * W
  const y = (r: number) => H - (r / maxR) * (H - 6) - 1
  const line = (f: (p: Report['series'][number]) => number) => s.map((p) => `${x(p.t)},${y(f(p))}`).join(' ')
  const breakAt = report.breakingAtS ?? s.find((p) => p.errorRate > 0.01)?.t
  const maxP99 = Math.max(...s.map((p) => p.p99Ms), ...b.map((p) => p.p99Ms), 1e-9)
  const p99Of = (series: Report['series']) => series.map((p) => `${x(p.t)},${H - (p.p99Ms / maxP99) * (H - 6) - 1}`).join(' ') // own scale: ms, not req/s
  const p99Line = p99Of(s)
  const out = report.profile.outage
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Offered and served requests per second over the test">
        {out && <rect className="chart__outage" x={x(out.atS)} width={Math.max(1, x(Math.min(out.atS + out.forS, maxT)) - x(out.atS))} y={0} height={H} />}
        {b.length > 1 && <polyline className="chart__base" points={b.map((p) => `${x(p.t)},${y(p.throughput)}`).join(' ')} />}
        {b.length > 1 && <polyline className="chart__base chart__base--p99" points={p99Of(b)} />}
        <polygon className="chart__fail" points={`${line((p) => p.rps)} ${s.map((p) => `${x(p.t)},${y(p.rps * (1 - p.errorRate))}`).reverse().join(' ')}`} />
        <polyline className="chart__offered" points={line((p) => p.rps)} />
        <polyline className="chart__served" points={line((p) => p.throughput)} />
        <polyline className="chart__p99" points={p99Line} />
        {breakAt !== undefined && <line className="chart__break" x1={x(breakAt)} x2={x(breakAt)} y1={0} y2={H} />}
      </svg>
      <figcaption>
        <span className="key key--served">Served</span>
        <span className="key key--offered">Sent</span>
        <span className="key key--fail">Failed</span>
        <span className="key key--p99">p99 (peak {ms(maxP99)})</span>
        {out && <span className="key key--outage">Outage</span>}
        {b.length > 1 && <span className="key key--base">Baseline</span>}
        <span className="chart__axis">{fmt(maxR)} req/s peak over {Math.round(maxT)} s</span>
      </figcaption>
    </figure>
  )
}
