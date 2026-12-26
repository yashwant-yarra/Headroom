import { useEffect, useState } from 'react'
import { Icon, IconButton } from './icons'
import { api, ApiError, type Advice, type Change, type Graph, type Report, type SimState } from './sim'

const KEY_STORE = 'headroom:anthropic-key'

const assistants = [
  { name: 'Claude', open: (q: string) => `https://claude.ai/new?q=${encodeURIComponent(q)}`, setup: 'In Claude, open Settings, then Connectors, and add a custom connector with this address.' },
  { name: 'ChatGPT', open: (q: string) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`, setup: 'In ChatGPT, turn on developer mode under Settings, Apps, Advanced, then create an app with this address.' },
]

const prompt = (link: string) =>
  `Use the Headroom connector to load test this design. Tell me what breaks first and why, then try the best fix with apply_fixes and give me the link to the fixed design: ${link}`

export function AiPanel({ graph, graphKey, rps, live, report, labelOf, onHighlight, onApply, shareLink }: {
  graph: Graph
  graphKey: string
  rps: number
  live: SimState | null
  report: Report | null
  labelOf: (id: string) => string
  onHighlight: (id: string | null) => void
  onApply: (changes: Change[]) => boolean
  shareLink: () => string
}) {
  const connector = `${location.origin}/mcp`
  const [copied, setCopied] = useState<string | null>(null)
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(what)
    } catch {
      setCopied(null)
    }
  }

  const [answer, setAnswer] = useState<{ graphKey: string; rps: number; report: Report | null; advice: Advice } | null>(null)
  const advice = answer?.graphKey === graphKey && answer.rps === rps && answer.report === report ? answer.advice : null
  useEffect(() => {
    if (advice) onHighlight(advice.bottleneckNodeId || null)
  }, [advice, onHighlight])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORE) ?? '')
  const [applied, setApplied] = useState<number | null>(null)

  const ask = async () => {
    setBusy(true)
    setError(null)
    setApplied(null)
    try {
      const a = await api<Advice>('/api/analyze', { graph, rps, live: report ? undefined : live ?? undefined, report: report ?? undefined }, { 'X-Anthropic-Key': key })
      setAnswer({ graphKey, rps, report, advice: a })
    } catch (e) {
      setError((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ai">
      <section className="plan">
        <h3 className="plan__title">Use your Claude or ChatGPT plan</h3>
        <p className="field__hint">Opens a chat that load-tests this design through the Headroom connector and sends back a link to the fixed design.</p>
        <div className="plan__actions">
          {assistants.map((a) => (
            <button
              key={a.name}
              className="btn"
              onClick={() => {
                const q = prompt(shareLink())
                void copy(q, 'prompt') // fallback if the chat opens without the prompt filled in
                window.open(a.open(q), '_blank', 'noopener')
              }}
            >
              <Icon name="ask" size={16} /> Ask {a.name}
            </button>
          ))}
        </div>
        {copied === 'prompt' && <p className="field__hint">The prompt is also on your clipboard, in case the chat opens empty.</p>}
        <details className="plan__setup">
          <summary>First time? Add the connector</summary>
          <p className="field__hint">Add this address once. Custom connectors need a paid Claude or ChatGPT plan.</p>
          <div className="plan__address">
            <code>{connector}</code>
            <IconButton look="raised" icon={copied === 'address' ? 'check' : 'copy'} label={copied === 'address' ? 'Copied' : 'Copy the address'} onClick={() => void copy(connector, 'address')} />
          </div>
          <ul className="plan__steps">
            {assistants.map((a) => <li key={a.name}>{a.setup}</li>)}
          </ul>
        </details>
      </section>

      <h3 className="plan__title">Or ask here with your Anthropic API key</h3>
      <p className="field__hint">
        {report
          ? 'Claude reads your design and the last load test, then explains what broke.'
          : 'Claude reads your design and the live numbers. Run a load test first for a deeper answer.'}
      </p>
      <form
        className="byok"
        onSubmit={(e) => {
          e.preventDefault()
          sessionStorage.setItem(KEY_STORE, key)
          void ask()
        }}
      >
        <label className="field">
          <span className="field__label">Your Anthropic API key</span>
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="sk-ant-…" />
          <span className="field__hint">
            Kept in this tab only. It passes through this site's server to Anthropic for each request and is never stored or logged. Usage is billed to your Anthropic account.
          </span>
        </label>
        <button className="btn btn--primary" disabled={busy || !key}>
          {busy ? 'Reading your design…' : advice ? 'Ask again' : 'Explain what’s breaking'}
        </button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}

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
                  if (onApply(f.changes)) setApplied(i)
                }}
              >
                <Icon name="check" size={16} /> {applied === i ? 'Applied' : 'Apply this fix'}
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
  maxReplicas: 'autoscaling max replicas',
  retries: 'retries',
  timeoutMs: 'timeout (ms)',
  breakerThreshold: 'circuit breaker threshold',
  readReplicas: 'read replicas',
  shards: 'shards',
  maxConcurrent: 'requests at once per replica',
}

function describe(c: Change, labelOf: (id: string) => string) {
  if (c.op === 'set_param') {
    const v = c.field === 'hitRate' || c.field === 'breakerThreshold' ? `${Math.round(c.value * 100)}%` : c.value.toLocaleString()
    return `Set ${labelOf(c.nodeId)} ${fieldName[c.field] ?? c.field} to ${v}`
  }
  return `Add ${c.label || c.kind} between ${labelOf(c.from)} and ${labelOf(c.to)}`
}
