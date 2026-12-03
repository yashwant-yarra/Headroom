import { useState } from 'react'
import type { Profile, Report, RequestReport, RequestSummary } from './sim'
import { fmt, heat, ms } from './SysNode'

const shapes: { type: Profile['type']; name: string; hint: string }[] = [
  { type: 'ramp', name: 'Ramp up', hint: 'Grow traffic steadily to find where it breaks.' },
  { type: 'spike', name: 'Spike', hint: 'Hold the start rate, burst to the peak, then drop back.' },
  { type: 'soak', name: 'Steady', hint: 'Hold the peak rate the whole time.' },
]

export function LoadTestPanel({ rps, canRun, report, running, error, onRun, labelOf, onHighlight }: {
  rps: number
  canRun: boolean
  report: Report | null
  running: boolean
  error: string | null
  onRun: (p: Profile) => void
  labelOf: (id: string) => string
  onHighlight: (id: string) => void
}) {
  const [profile, setProfile] = useState<Omit<Profile, 'peakRps'> & { peakRps?: number }>({ type: 'ramp', startRps: 0, durationS: 60 })
  const set = (patch: Partial<Profile>) => setProfile((p) => ({ ...p, ...patch }))
  const num = (v: string, max: number) => Math.min(max, Math.max(0, Number(v) || 0))
  const peakRps = profile.peakRps ?? Math.min(1e6, Math.max(100, rps * 3))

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
      <button className="btn btn--primary" onClick={() => onRun({ ...profile, peakRps })} disabled={running || !canRun}>
        {running ? 'Running load test…' : 'Run load test'}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      {report && <Result report={report} labelOf={labelOf} onHighlight={onHighlight} />}
    </div>
  )
}

function Result({ report, labelOf, onHighlight }: { report: Report; labelOf: (id: string) => string; onHighlight: (id: string) => void }) {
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
        Worst latency {ms(report.peakLatencyMs)}, worst failure rate {Math.round(report.maxErrorRate * 100)}%.
      </p>
      <Chart report={report} />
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
      <dt>{queueable ? 'Responses at end' : 'Served at end'}</dt>
      <dd>{fmt(summary.finalThroughput)} req/s</dd>
    </>
  )
}

// Chart plots offered vs served traffic, with failures shaded and the breaking point marked.
function Chart({ report }: { report: Report }) {
  const W = 290
  const H = 130
  const s = report.series
  if (s.length < 2) return null
  const maxT = s[s.length - 1].t
  const maxR = Math.max(...s.map((p) => p.rps), 1)
  const x = (t: number) => (t / maxT) * W
  const y = (r: number) => H - (r / maxR) * (H - 6) - 1
  const line = (f: (p: Report['series'][number]) => number) => s.map((p) => `${x(p.t)},${y(f(p))}`).join(' ')
  const breakAt = report.breakingAtS ?? s.find((p) => p.errorRate > 0.01)?.t
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Offered and served requests per second over the test">
        <polygon className="chart__fail" points={`${line((p) => p.rps)} ${s.map((p) => `${x(p.t)},${y(p.rps * (1 - p.errorRate))}`).reverse().join(' ')}`} />
        <polyline className="chart__offered" points={line((p) => p.rps)} />
        <polyline className="chart__served" points={line((p) => p.throughput)} />
        {breakAt !== undefined && <line className="chart__break" x1={x(breakAt)} x2={x(breakAt)} y1={0} y2={H} />}
      </svg>
      <figcaption>
        <span className="key key--served">Served</span>
        <span className="key key--offered">Sent</span>
        <span className="key key--fail">Failed</span>
        <span className="chart__axis">{fmt(maxR)} req/s peak over {Math.round(maxT)} s</span>
      </figcaption>
    </figure>
  )
}
