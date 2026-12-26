import { useState } from 'react'
import { Icon } from './icons'
import { api, type Change, type Graph } from './sim'
import { columnNames, parseMeasurements, type FitReport, type Measurement } from './measurements'
import { fmt, ms } from './format'

const settingNames = { capacity: 'capacity per replica', latencyMs: 'base latency', maxBacklog: 'buffer' }
const settingText = (field: keyof typeof settingNames, v: number) => field === 'capacity' ? `${fmt(v)} req/s` : field === 'latencyMs' ? ms(v) : `${fmt(v)} requests`
const columns = Object.keys(columnNames) as (keyof Measurement)[]
const cellText = (column: keyof Measurement, v: number | undefined) =>
  v === undefined ? '' : column === 'rps' ? fmt(v) : column === 'errorRate' ? `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%` : ms(v).replace(' ', '\u00a0') // a unit stays with its number

// FitPanel sets components up so that the design behaves like a real load test did.
export function FitPanel({ graph, busiest, labelOf, onApply }: {
  graph: Graph
  busiest?: string // the component closest to full now: the likeliest one to fill up first
  labelOf: (id: string) => string
  onApply: (changes: Change[]) => boolean
}) {
  const [text, setText] = useState('')
  const [measured, setMeasured] = useState('') // a component, or '' for the whole design
  const [picked, setPicked] = useState<string>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ fit: FitReport; rows: Measurement[]; node: string; graph: Graph } | null>(null)

  const choices = graph.nodes.filter((n) => n.kind !== 'client' && n.kind !== 'queue' && n.kind !== 'pubsub').map((n) => n.id)
  const alone = choices.includes(measured)
  const first = [picked, busiest, choices[0]].find((id) => id && choices.includes(id)) ?? ''
  const node = alone ? measured : first

  const work = async () => {
    setError(null)
    setResult(null)
    let rows: Measurement[]
    try {
      rows = parseMeasurements(text)
    } catch (e) {
      return setError((e as Error).message)
    }
    setWorking(true)
    try {
      setResult({ fit: await api<FitReport>('/api/fit', { graph, node, alone, measurements: rows }), rows, node, graph })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }
  const upload = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 1e6) setError('That file is over 1 MB. Export one line for each level of traffic.')
    else setText(await file.text())
  }

  return (
    <details className="fit">
      <summary>Match a real load test</summary>
      <p className="field__hint">Paste what you measured, and Headroom works out the capacity and base latency that explain it. Set replicas to what you tested first.</p>
      <label className="field">
        <span className="field__label">Results</span>
        <textarea rows={6} spellCheck={false} value={text} placeholder={'req/s,average ms,p99 ms,failures %\n100,42,180,0\n200,45,190,0\n300,71,410,0.2\n400,890,2100,18'} onChange={(e) => setText(e.target.value)} />
        <span className="field__hint">A line for each steady level of traffic, or a CSV file.</span>
      </label>
      <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="Results as a CSV file" onChange={(e) => void upload(e.target.files?.[0])} />
      <label className="field">
        <span className="field__label">Measured on</span>
        <select value={alone ? measured : ''} onChange={(e) => setMeasured(e.target.value)}>
          <option value="">The whole design, as users see it</option>
          {choices.map((id) => <option key={id} value={id}>{labelOf(id)}, on its own</option>)}
        </select>
      </label>
      {!alone && (
        <label className="field">
          <span className="field__label">Filled up first</span>
          <select value={first} onChange={(e) => setPicked(e.target.value)}>
            {choices.map((id) => <option key={id} value={id}>{labelOf(id)}</option>)}
          </select>
          <span className="field__hint">Response times alone don't show which component it was. Your monitoring does.</span>
        </label>
      )}
      <button className="btn" onClick={() => void work()} disabled={working || !node || !text.trim()}>{working ? 'Working it out…' : 'Work out settings'}</button>
      {error && <p className="error" role="alert">{error}</p>}
      {result && <Result {...result} labelOf={labelOf} onApply={(changes) => { if (onApply(changes)) setResult(null) }} />}
    </details>
  )
}

function Result({ fit, rows, node, graph, labelOf, onApply }: {
  fit: FitReport; rows: Measurement[]; node: string; graph: Graph; labelOf: (id: string) => string; onApply: (changes: Change[]) => void
}) {
  const shown = columns.filter((c) => rows.some((r) => r[c] !== undefined))
  const off = Math.round(fit.latencyOff * 100)
  const low = fmt(fit.capacityLow)
  const high = fit.capacityHigh && fmt(fit.capacityHigh)
  const was = (id: string, field: keyof typeof settingNames) => graph.nodes.find((n) => n.id === id)?.[field]
  return (
    <section className="fit__result" aria-label="Settings that match" aria-live="polite">
      <h4 className="result__sub">{off <= 15 ? `Within ${Math.max(1, off)}% of your latencies` : `Still ${off}% off your latencies`}</h4>
      {off > 15 && <p className="field__hint">These settings don't explain your results well. Check that the design matches what you tested: its connections, replicas and timeouts{rows.length > 2 ? ', and which component filled up first' : ''}.</p>}
      {off <= 15 && <p className="field__hint">
        {high === undefined ? `Your results show that one replica of ${labelOf(node)} takes at least ${low} req/s. Test with more traffic to find its limit.`
          : low === high ? `One replica of ${labelOf(node)} takes ${low} req/s.`
            : `One replica of ${labelOf(node)} takes between ${low} and ${high} req/s.`}
      </p>}
      <table className="fit__table">
        <caption>Measured → expected with these settings</caption>
        <thead><tr>{shown.map((c) => <th key={c} scope="col">{columnNames[c]}</th>)}</tr></thead>
        <tbody>
          {rows.slice(0, 20).map((r, i) => (
            <tr key={i}>
              {shown.map((c) => c === 'rps' ? <th key={c} scope="row">{cellText(c, r[c])}</th>
                : <td key={c}>{r[c] === undefined ? '' : `${cellText(c, r[c])} → ${cellText(c, fit.expected[i][c])}`}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 20 && <p className="field__hint">And {rows.length - 20} more.</p>}
      {fit.settings.length ? (
        <>
          <ul className="fit__changes">
            {fit.settings.map((s) => {
              const before = was(s.node, s.field)
              return <li key={s.node + s.field}>{labelOf(s.node)}: {settingNames[s.field]} {before ? `${settingText(s.field, before)} → ` : ''}{settingText(s.field, s.value)}</li>
            })}
          </ul>
          <button className="btn btn--primary" onClick={() => onApply(fit.settings.map((s) => ({ op: 'set_param', nodeId: s.node, field: s.field, value: s.value, kind: '', label: '', from: '', to: '' })))}>
            <Icon name="check" size={16} /> Use these settings
          </button>
        </>
      ) : <p className="field__hint">The design already behaves like your results.</p>}
    </section>
  )
}
