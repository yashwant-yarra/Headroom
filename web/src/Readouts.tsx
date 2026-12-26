import type { SimState } from './sim'
import type { Slo } from './slo'
import { Menu } from './EditorBar'
import { fmt } from './format'
import { Icon, IconButton } from './icons'
import { heat } from './load'
import { useCompact } from './useCompact'

export type Sample = { latencyMs: number; p99Ms: number; errorRate: number; throughput: number }

// Spark draws a tiny line; values are scaled to the max in view.
export function Spark({ values, cls, max }: { values: number[]; cls: string; max?: number }) {
  const w = 80
  const h = 28
  const top = Math.max(max ?? 0, ...values, 1e-9)
  const pts = values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * w},${h - (v / top) * (h - 2) - 1}`).join(' ')
  return (
    <svg className={`spark ${cls}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <polyline points={pts} fill="none" />
    </svg>
  )
}

const MAX_RPS = 20000

// The slider is logarithmic so 10 and 10,000 req/s are both reachable.
const toSlider = (rps: number) => Math.log10(Math.max(rps, 1)) / Math.log10(MAX_RPS)
const fromSlider = (v: number) => Math.round(10 ** (v * Math.log10(MAX_RPS)))

const chaosOptions = [[0, 'Chaos off'], [20, 'Chaos every 20 s'], [10, 'Chaos every 10 s']] as const

export function Readouts(props: {
  state: SimState | null
  history: Sample[]
  rps: number
  hasComponents: boolean
  setRps: (n: number) => void
  running: boolean
  toggle: () => void
  onReset: () => void
  starting: boolean // the engine behind the live figures is still loading
  spiking: boolean
  spike: () => void
  cost: number
  slo: Slo
  chaos: number
  setChaos: (seconds: number) => void
  tightest?: { label: string; util: number } // the component closest to its limit
  onTightest: () => void
}) {
  const { state, history, slo, tightest } = props
  const compact = useCompact()
  const err = state?.errorRate ?? 0
  const p99 = state?.p99Ms ?? 0
  return (
    <footer className="readouts">
      <div className="traffic">
        <IconButton look="primary" icon={props.running ? 'pause' : 'play'} size={16} label={props.running ? 'Pause simulation' : 'Run simulation'} onClick={props.toggle} />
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
        <button type="button" className={`btn${props.spiking ? ' btn--hot' : ''}`} title="Send three times the traffic for a few seconds"
          aria-label={props.spiking ? 'Spiking' : 'Spike ×3'} onClick={props.spike} disabled={!props.hasComponents || props.spiking}>
          <Icon name="spike" size={16} /> ×3
        </button>
        {compact ? (
          <Menu label="More simulation controls" icon="more" placement="above" hot={props.chaos > 0} items={[
            { label: 'Reset live simulation', icon: <Icon name="reset" />, onClick: props.onReset, isDisabled: !props.hasComponents },
            { type: 'section', title: 'Take a random component down now and then', items: chaosOptions.map(([seconds, label]) => (
              { label, onClick: () => props.setChaos(seconds), isDisabled: !props.hasComponents, endContent: props.chaos === seconds ? '✓' : undefined }
            )) },
          ]} />
        ) : (
          <>
            <label className="scenario" title="Take a random component down now and then, in the preview only">
              <span className="visually-hidden">Chaos mode</span>
              <select value={props.chaos} onChange={(e) => props.setChaos(Number(e.target.value))} disabled={!props.hasComponents}>
                {chaosOptions.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
              </select>
            </label>
            <IconButton look="raised" icon="reset" label="Reset live simulation" onClick={props.onReset} disabled={!props.hasComponents} />
          </>
        )}
      </div>
      <div className="meters">
        <button type="button" className={`sign sign--${tightest ? heat(tightest.util) : 'calm'}`} onClick={props.onTightest} disabled={!tightest}
          title="The component closest to its limit. Select it.">
          <strong>{!tightest ? 'Headroom' : tightest.util >= 1 ? 'No headroom' : `${Math.floor((1 - tightest.util) * 100)}% headroom`}</strong>
          <span>{tightest?.label ?? (props.starting && props.hasComponents ? 'starting up…' : 'nothing measured yet')}</span>
        </button>
        <div className="meter">
          <span className="meter__label">Served</span>
          <span className="meter__value">{fmt(state?.throughput ?? 0)}<small> {compact ? '/s' : 'req/s'}</small></span>
          <Spark values={history.map((h) => h.throughput)} cls="spark--line" />
        </div>
        <div className={`meter${err > (slo.errorRate ?? 0.01) ? ' meter--over' : ''}`}>
          <span className="meter__label">Failing</span>
          <span className="meter__value">{(err * 100).toFixed(err > 0 && err < 0.1 ? 1 : 0)}<small>%</small></span>
          <Spark values={history.map((h) => h.errorRate)} cls={history.some((h) => h.errorRate > 0) ? 'spark--over' : 'spark--line'} max={0.05} />
        </div>
        <div className="meter meter--extra">
          <span className="meter__label">Avg latency</span>
          <span className="meter__value">{Math.round(state?.latencyMs ?? 0)}<small> ms</small></span>
          <Spark values={history.map((h) => h.latencyMs)} cls="spark--line" />
        </div>
        <div className={`meter${slo.p99Ms !== undefined && p99 > slo.p99Ms ? ' meter--over' : ''}`}>
          <span className="meter__label">p99 latency</span>
          <span className="meter__value">{Math.round(p99)}<small> ms</small></span>
          <Spark values={history.map((h) => h.p99Ms)} cls="spark--line" />
        </div>
        <div className={`meter${slo.costPerMonth !== undefined && props.cost > slo.costPerMonth ? ' meter--over' : ''}`} title="List prices for the traffic and replicas shown now, kept up all month. For comparing designs. Not a quote.">
          <span className="meter__label">Est. cost</span>
          <span className="meter__value">${fmt(props.cost)}<small> /mo</small></span>
        </div>
      </div>
    </footer>
  )
}
