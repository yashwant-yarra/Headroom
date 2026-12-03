import { useState } from 'react'
import { api, ApiError, type Advice, type Change, type Graph, type Report, type SimState } from './sim'

const KEY_STORE = 'backpressure:anthropic-key'

export function AiPanel({ graph, rps, live, report, labelOf, onHighlight, onApply }: {
  graph: Graph
  rps: number
  live: SimState | null
  report: Report | null
  labelOf: (id: string) => string
  onHighlight: (id: string | null) => void
  onApply: (changes: Change[]) => void
}) {
  const [advice, setAdvice] = useState<Advice | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needKey, setNeedKey] = useState(false)
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORE) ?? '')
  const [applied, setApplied] = useState<number | null>(null)

  const ask = async () => {
    setBusy(true)
    setError(null)
    setApplied(null)
    try {
      const headers: Record<string, string> = key ? { 'X-Anthropic-Key': key } : {}
      const a = await api<Advice>('/api/analyze', { graph, rps, live: report ? undefined : live ?? undefined, report: report ?? undefined }, headers)
      setAdvice(a)
      setNeedKey(false)
      onHighlight(a.bottleneckNodeId || null)
    } catch (e) {
      const err = e as ApiError
      setError(err.message)
      if (err.status === 429 || err.status === 503 || (err.status === 400 && key)) setNeedKey(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ai">
      <p className="field__hint">
        {report
          ? 'Claude reads your design and the last load test, then explains what broke.'
          : 'Claude reads your design and the live numbers. Run a load test first for a deeper answer.'}
      </p>
      <button className="btn btn--primary" onClick={ask} disabled={busy}>
        {busy ? 'Reading your design…' : advice ? 'Ask again' : 'Explain what’s breaking'}
      </button>
      {error && <p className="error" role="alert">{error}</p>}

      {needKey && (
        <form
          className="byok"
          onSubmit={(e) => {
            e.preventDefault()
            sessionStorage.setItem(KEY_STORE, key)
            setNeedKey(false)
            void ask()
          }}
        >
          <label className="field">
            <span className="field__label">Your Anthropic API key</span>
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="sk-ant-…" />
            <span className="field__hint">
              Kept in this tab only. It passes through this site's server to Anthropic for each request and is never stored or logged.
            </span>
          </label>
          <button className="btn" disabled={!key}>Use my key</button>
        </form>
      )}

      {advice && (
        <section className="advice" aria-live="polite">
          {advice.bottleneckNodeId && (
            <p className="advice__flag">
              Bottleneck: <button className="linkish" onClick={() => onHighlight(advice.bottleneckNodeId)}>{labelOf(advice.bottleneckNodeId)}</button>
            </p>
          )}
          <p className="advice__summary">{advice.summary}</p>
          {advice.fixes.map((f, i) => (
            <article key={i} className="fix">
              <h3 className="fix__title">{f.title}</h3>
              <p className="fix__why">{f.why}</p>
              <ul className="fix__changes">
                {f.changes.map((c, j) => (
                  <li key={j}>{describe(c, labelOf)}</li>
                ))}
              </ul>
              <button
                className="btn"
                disabled={applied === i}
                onClick={() => {
                  onApply(f.changes)
                  setApplied(i)
                }}
              >
                {applied === i ? 'Applied' : 'Apply this fix'}
              </button>
            </article>
          ))}
        </section>
      )}
    </div>
  )
}

const fieldName: Record<string, string> = {
  capacity: 'capacity per replica',
  replicas: 'replicas',
  latencyMs: 'base latency (ms)',
  hitRate: 'hit rate',
  maxBacklog: 'buffer size',
}

function describe(c: Change, labelOf: (id: string) => string) {
  if (c.op === 'set_param') {
    const v = c.field === 'hitRate' ? `${Math.round(c.value * 100)}%` : c.value.toLocaleString()
    return `Set ${labelOf(c.nodeId)} ${fieldName[c.field] ?? c.field} to ${v}`
  }
  return `Add ${c.label || c.kind} between ${labelOf(c.from)} and ${labelOf(c.to)}`
}
