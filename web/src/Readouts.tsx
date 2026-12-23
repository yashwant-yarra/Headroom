import type { SimState } from './sim'
import type { Slo } from './slo'
import { fmt } from './SysNode'

export type Sample = { latencyMs: number; p99Ms: number; errorRate: number; throughput: number }

// Spark draws a tiny line; values are scaled to the max in view.
export function Spark({ values, cls, max }: { values: number[]; cls: string; max?: number }) {
  const w = 80
  const h = 28
  const top = Math.max(max ?? 0, ...values, 1e-9)
  const pts = values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * w},${h - (v / top) * (h - 2) - 1}`).join(' ')
  return (
    <svg className={`spark ${cls}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} fill="none" />
    </svg>
  )
}

const MAX_RPS = 20000

// The slider is logarithmic so 10 and 10,000 req/s are both reachable.
const toSlider = (rps: number) => Math.log10(Math.max(rps, 1)) / Math.log10(MAX_RPS)
const fromSlider = (v: number) => Math.round(10 ** (v * Math.log10(MAX_RPS)))

export function Readouts(props: {
  state: SimState | null
  history: Sample[]
  rps: number
  hasComponents: boolean
  setRps: (n: number) => void
  running: boolean
  toggle: () => void
  onReset: () => void
  spiking: boolean
  spike: () => void
  cost: number
  slo: Slo
  chaos: number
  setChaos: (seconds: number) => void
}) {
  const { state, history } = props
  const err = state?.errorRate ?? 0
  const p99 = state?.p99Ms ?? 0
  const { slo } = props
  return (
    <footer className="readouts">
      <div className="traffic">
        <button className="btn btn--icon" onClick={props.toggle} aria-label={props.running ? 'Pause simulation' : 'Run simulation'}>
          {props.running ? '❚❚' : '▶'}
        </button>
        <label className="traffic__control">
          <span>Traffic</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={toSlider(props.rps)}
            onChange={(e) => props.setRps(fromSlider(Number(e.target.value)))}
            aria-valuetext={`${props.rps} requests per second`}
          />
          <output>{fmt(props.rps)} req/s</output>
        </label>
        <button className={`btn${props.spiking ? ' btn--hot' : ''}`} onClick={props.spike} disabled={!props.hasComponents || props.spiking}>
          {props.spiking ? 'Spiking' : 'Spike ×3'}
        </button>
        <button type="button" className="btn" aria-label="Reset live simulation" onClick={props.onReset} disabled={!props.hasComponents}>Reset</button>
      </div>
      <label className="scenario" title="Take a random component down now and then, in the preview only">
        <span className="visually-hidden">Chaos mode</span>
        <select value={props.chaos} onChange={(e) => props.setChaos(Number(e.target.value))} disabled={!props.hasComponents}>
          <option value={0}>Chaos off</option>
          <option value={20}>Chaos every 20 s</option>
          <option value={10}>Chaos every 10 s</option>
        </select>
      </label>
      <div className="meter">
        <span className="meter__label">Served</span>
        <span className="meter__value">{fmt(state?.throughput ?? 0)}<small> req/s</small></span>
        <Spark values={history.map((h) => h.throughput)} cls="spark--line" />
      </div>
      <div className="meter">
        <span className="meter__label">Avg latency</span>
        <span className="meter__value">{Math.round(state?.latencyMs ?? 0)}<small> ms</small></span>
        <Spark values={history.map((h) => h.latencyMs)} cls="spark--strain" />
      </div>
      <div className={`meter${slo.p99Ms !== undefined && p99 > slo.p99Ms ? ' meter--over' : ''}`}>
        <span className="meter__label">p99 latency</span>
        <span className="meter__value">{Math.round(p99)}<small> ms</small></span>
        <Spark values={history.map((h) => h.p99Ms)} cls="spark--strain" />
      </div>
      <div className={`meter${err > (slo.errorRate ?? 0.01) ? ' meter--over' : ''}`}>
        <span className="meter__label">Failing</span>
        <span className="meter__value">{(err * 100).toFixed(err > 0 && err < 0.1 ? 1 : 0)}<small>%</small></span>
        <Spark values={history.map((h) => h.errorRate)} cls="spark--over" max={0.05} />
      </div>
      <div className={`meter${slo.costPerMonth !== undefined && props.cost > slo.costPerMonth ? ' meter--over' : ''}`} title="List prices for the traffic and replicas shown now, kept up all month. For comparing designs. Not a quote.">
        <span className="meter__label">Est. cost</span>
        <span className="meter__value">${fmt(props.cost)}<small> /mo</small></span>
      </div>
    </footer>
  )
}
