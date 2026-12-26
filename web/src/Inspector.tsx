import { useState, type ReactNode } from 'react'
import type { Edge } from '@xyflow/react'
import { latencyOf, wholeNumbers, type SysNode } from './design'
import { listPrice, nodeCost } from './cost'
import { providerOf, serviceById } from './services'
import type { Catalog, NodeParams, NodeState, TimeSpent } from './sim'
import { fmt, ms } from './format'
import { Icon, IconButton } from './icons'
import { buffers, nodeHeat } from './load'
import { Glyph } from './Plate'
import { shareText, timeRows } from './timeSpent'
import { TimeSpentChart } from './TimeSpentChart'

// placeholder marks fields where 0 means "off" or "default": they show empty instead of 0.
type Field = { key: keyof NodeParams; label: string; hint: string; min: number; max: number; step: number; pct?: boolean; placeholder?: string }

const fields: Record<string, Field[]> = {
  common: [
    { key: 'capacity', label: 'Capacity per replica', hint: 'req/s one instance can serve', min: 1, max: 1e7, step: 10 },
    { key: 'replicas', label: 'Replicas', hint: 'identical instances sharing the load', min: 1, max: 1000, step: 1 },
    { key: 'latencyMs', label: 'Base latency', hint: 'ms per request when idle', min: 0, max: 10000, step: 1 },
  ],
  server: [{ key: 'maxConcurrent', label: 'Max requests at once', hint: 'per replica, like a thread pool; a request counts until every component it calls has answered', min: 0, max: 1e6, step: 10, placeholder: 'no limit' }],
  cache: [
    { key: 'hitRate', label: 'Hit rate', hint: 'share of requests answered without the database', min: 0, max: 1, step: 0.05, pct: true },
    { key: 'warmupS', label: 'Warm-up time', hint: 'seconds an empty cache takes to reach its hit rate; restarts empty it', min: 0, max: 3600, step: 5, placeholder: 'always warm' },
  ],
  database: [
    { key: 'readReplicas', label: 'Read replicas', hint: 'extra copies that serve reads only; writes still go to the primary', min: 0, max: 100, step: 1, placeholder: '0' },
    { key: 'shards', label: 'Shards', hint: 'parts the data is split into, each with its own replicas and read replicas', min: 0, max: 1000, step: 1, placeholder: '1' },
    { key: 'hotShare', label: 'Requests on the busiest shard', hint: 'percent of requests; raise it when one customer or key gets most of the traffic', min: 0, max: 1, step: 0.05, pct: true, placeholder: 'even split' },
  ],
  pubsub: [{ key: 'maxBacklog', label: 'Buffer size', hint: 'messages held before new ones are rejected', min: 0, max: 1e7, step: 100 }],
  cdn: [
    { key: 'hitRate', label: 'Hit rate', hint: 'share of requests answered at the edge, without your servers', min: 0, max: 1, step: 0.05, pct: true },
    { key: 'warmupS', label: 'Warm-up time', hint: 'seconds an empty edge cache takes to reach its hit rate', min: 0, max: 3600, step: 5, placeholder: 'always warm' },
  ],
  resilience: [
    { key: 'timeoutMs', label: 'Caller timeout', hint: 'ms callers wait before giving up on this component', min: 0, max: 1e5, step: 50, placeholder: 'none' },
    { key: 'retries', label: 'Caller retries', hint: 'times callers retry a failed or timed-out call; adds load when it is struggling', min: 0, max: 10, step: 1, placeholder: '0' },
  ],
  breaker: [
    { key: 'breakerThreshold', label: 'Opens at failure rate', hint: 'callers stop calling once this share of calls fails, and send only probes', min: 0, max: 1, step: 0.05, pct: true, placeholder: 'off' },
    { key: 'breakerCooldownS', label: 'Stays open for', hint: 'seconds before trying again', min: 0, max: 600, step: 1, placeholder: '10' },
  ],
  autoscale: [
    { key: 'maxReplicas', label: 'Autoscale up to', hint: 'replicas; set above Replicas to turn autoscaling on', min: 0, max: 1000, step: 1, placeholder: 'off' },
    { key: 'targetUtil', label: 'Target utilization', hint: 'scale out above this, back in below half of it', min: 0, max: 1, step: 0.05, pct: true, placeholder: '70' },
    { key: 'scaleDelayS', label: 'Scale delay', hint: 'seconds before new replicas serve', min: 0, max: 600, step: 5, placeholder: '30' },
  ],
  queue: [{ key: 'maxBacklog', label: 'Buffer size', hint: 'messages held before new ones are rejected', min: 0, max: 1e7, step: 100 }],
}

export function Inspector({ node, edge, live, time, labelOf, onHighlight, catalog, links, targets, onConnect, onDisconnect, onChange, onDelete, onEdgeLatency, onGroupLatency }: {
  node: SysNode | undefined
  edge?: Edge
  onEdgeLatency: (ms: number) => void
  onGroupLatency: (ms: number) => number // returns how many connections changed
  catalog: Catalog
  live: NodeState | undefined
  time: TimeSpent | undefined
  labelOf: (id: string) => string
  onHighlight: (id: string) => void
  links: Edge[] // connections leaving the selected component
  targets: SysNode[] // components it could still connect to
  onConnect: (target: string) => void
  onDisconnect: (edge: Edge) => void
  onChange: (patch: Partial<NodeParams>) => void
  onDelete: () => void
}) {
  if (!node && edge) return <EdgeInspector edge={edge} onChange={onEdgeLatency} />
  if (!node) {
    return (
      <>
        <div className="panel__empty">
          <p>Select a component to change its settings.</p>
          <p>To send traffic from one component to another, drag from the dot on its right or bottom edge, or select it and choose where it sends traffic.</p>
        </div>
        {time && timeRows(time, labelOf).length > 0 && (
          <section aria-label="Where the time goes now">
            <h3 className="result__sub">Where a request's time goes now</h3>
            <TimeSpentChart time={time} labelOf={labelOf} onPick={onHighlight} />
          </section>
        )}
      </>
    )
  }
  const d = node.data
  if (d.kind === 'group') {
    return (
      <div className="inspector">
        <div className="field-row">
          <label className="field">
            <span className="field__label"><Glyph kind="group" size={20} /> Group name</span>
            <input value={d.label ?? ''} maxLength={64} onChange={(e) => onChange({ label: e.target.value })} />
          </label>
          <IconButton icon="trash" label={`Remove group ${d.label}`} onClick={onDelete} />
        </div>
        <p className="field__hint">Groups label part of the design, like a VPC or a region. Drag the box to move everything inside it, and drag its corners to resize it.</p>
        <GroupLatency onApply={onGroupLatency} />
      </div>
    )
  }
  const svc = d.service ? serviceById.get(d.service) : undefined
  const basics = d.kind === 'client' ? [] : [...fields.common, ...(fields[d.kind] ?? [])]
  // Settings most designs leave alone stay folded away, with a word on whether they are in use.
  const extras: [string, Field[]][] = d.kind === 'client' ? [] : [
    ['Timeouts and retries', fields.resilience],
    ['Circuit breaker', fields.breaker],
    ['Autoscaling', fields.autoscale],
  ]
  const degraded = d.degraded ?? 0
  const spent = time && timeRows(time, labelOf, Infinity).find((r) => r.id === node.id)

  const number = (f: Field) => {
    const value = (d[f.key] as number) ?? 0
    return (
      <label className="field field--row" key={f.key}>
        <span className="field__label">{f.label}</span>
        <input
          type="number"
          min={f.pct ? 0 : f.min}
          max={f.pct ? 100 : f.max}
          step={f.pct ? 5 : f.step}
          placeholder={f.placeholder}
          value={f.placeholder && !value ? '' : f.pct ? Math.round(value * 100) : value}
          onChange={(e) => {
            const raw = Number(e.target.value)
            if (!Number.isFinite(raw)) return
            const v = f.pct ? raw / 100 : wholeNumbers.has(f.key) ? Math.round(raw) : raw
            onChange({ [f.key]: Math.min(f.max, Math.max(f.min, v)) })
          }}
        />
        <span className="field__hint">{f.hint}</span>
      </label>
    )
  }

  return (
    <div className="inspector">
      <div className="field-row">
        <label className="field">
          <span className="field__label"><Glyph kind={d.kind} size={20} /> Name</span>
          <input value={d.label ?? ''} maxLength={64} onChange={(e) => onChange({ label: e.target.value })} />
        </label>
        <IconButton icon="trash" label={`Remove ${d.label}`} onClick={onDelete} />
      </div>
      {svc && (
        <p className="field__hint">
          {svc.label} on {providerOf(svc.id)?.name}, simulated as {catalog[d.kind].label}. The defaults are rough typical figures: set them to match your setup.
        </p>
      )}
      {d.kind === 'client' && <p className="field__hint">Set how much traffic all users send with the Traffic control below the canvas.</p>}
      {live && d.kind !== 'client' && <Clearance node={d} live={live} />}
      {basics.length > 0 && <fieldset className="inspector__group"><legend className="visually-hidden">Capacity</legend>{basics.map(number)}</fieldset>}
      <section className="field" aria-label="Sends traffic to">
        <span className="field__label">Sends traffic to</span>
        {links.length > 0 && (
          <ul className="links">
            {links.map((link) => (
              <li key={link.id}>
                <span>{labelOf(link.target)}</span>
                <IconButton icon="close" size={14} label={`Disconnect ${labelOf(link.target)}`} onClick={() => onDisconnect(link)} />
              </li>
            ))}
          </ul>
        )}
        {targets.length > 0 ? (
          <select value="" aria-label="Connect to another component" onChange={(e) => onConnect(e.target.value)}>
            <option value="" disabled>Connect to…</option>
            {targets.map((n) => <option key={n.id} value={n.id}>{n.data.label ?? n.id}</option>)}
          </select>
        ) : !links.length && <span className="field__hint">Add another component to connect it to.</span>}
      </section>
      {d.kind !== 'client' && (
        <label className="field">
          <span className="field__label">Health</span>
          <select value={degraded >= 1 ? 1 : degraded > 0 ? 0.5 : 0} onChange={(e) => onChange({ degraded: Number(e.target.value) || undefined })}>
            <option value={0}>Up</option>
            <option value={0.5}>Degraded (half capacity)</option>
            <option value={1}>Down</option>
          </select>
          <span className="field__hint">Take it down to see what fails. Load balancers send traffic to the targets that are still up.</span>
        </label>
      )}
      {live && d.kind !== 'client' && (
        <More title="Live figures" key={`${node.id}:live`}>
          <dl className="inspector__live">
            <dt>Arriving</dt><dd>{fmt(live.in)} req/s</dd>
            <dt>Served</dt><dd>{fmt(live.out)} req/s</dd>
            <dt>Waiting</dt><dd>{fmt(live.backlog)}</dd>
            {live.inProgress !== undefined && <><dt>In progress</dt><dd>{fmt(live.inProgress)}{!!d.maxConcurrent && ` of ${fmt(d.maxConcurrent * live.replicas * (1 - (live.degraded ?? 0)))}`}</dd></>}
            {live.othersUtil !== undefined && <><dt>Busiest shard</dt><dd>{Math.round(live.util * 100)}%</dd><dt>Other shards</dt><dd>{Math.round(live.othersUtil * 100)}% each</dd></>}
            <dt>Latency here</dt><dd>{Math.round(live.latencyMs)} ms</dd>
            {spent && <><dt>Part of a response</dt><dd>{ms(spent.ms)}, {shareText(spent.share)}</dd></>}
            <dt>Cost now</dt><dd>${fmt(nodeCost(d, { rps: live.in, replicas: live.replicas }))} /mo</dd>
            <dt>Replicas now</dt><dd>{live.replicas}</dd>
            {!!live.retried && live.retried > 0.5 && <><dt>Retries</dt><dd>{fmt(live.retried)} req/s</dd></>}
            {live.hitRate !== undefined && <><dt>Hit rate now</dt><dd>{Math.round(live.hitRate * 100)}%</dd></>}
            {!!d.breakerThreshold && <><dt>Breaker</dt><dd>{live.breakerOpen ? 'Open' : 'Closed'}</dd></>}
          </dl>
        </More>
      )}
      {extras.map(([title, list]) => {
        const used = !!d[list[0].key]
        return (
          <More title={title} state={used ? 'On' : 'Off'} open={used} key={`${node.id}:${title}`}>
            <fieldset className="inspector__group"><legend className="visually-hidden">{title}</legend>{list.map(number)}</fieldset>
          </More>
        )
      })}
      {d.kind !== 'client' && (
        <More title="Price" state={d.pricePerMonth === undefined && d.pricePerMillion === undefined ? 'List price' : 'Your own'} key={`${node.id}:price`}>
          <PriceFields node={d} onChange={onChange} />
        </More>
      )}
    </div>
  )
}

// Clearance is the selected component's headroom: how much more traffic it can take.
function Clearance({ node, live }: { node: NodeParams; live: NodeState }) {
  const heat = nodeHeat(node.kind, live)
  const left = live.util > 0 ? live.in / live.util - live.in : 0
  const holding = live.util >= 1 && buffers(node.kind) && live.dropped <= 0.5 // a queue at its limit still accepts work
  return (
    <section className={`clearance clearance--${heat}`} aria-label="Headroom now">
      <p className="clearance__sign">
        <strong>{holding ? 'Holding' : live.util >= 1 ? 'Full' : `${Math.floor((1 - live.util) * 100)}%`}</strong>
        <span>{holding ? `${fmt(live.backlog)} waiting` : live.util >= 1 ? `at ${Math.round(live.util * 100)}% of its limit` : left > 0 ? `headroom, ${fmt(left)} more req/s` : 'headroom'}</span>
      </p>
      <div className="clearance__bar"><i style={{ width: `${Math.min(live.util, 1) * 100}%` }} /></div>
    </section>
  )
}

function More({ title, state, open, children }: { title: string; state?: string; open?: boolean; children: ReactNode }) {
  const [startOpen] = useState(open)
  return (
    <details className="more" open={startOpen}>
      <summary><Icon name="next" size={14} /> {title} {state && <span className="more__state">{state}</span>}</summary>
      {children}
    </details>
  )
}

// PriceFields shows the list price and lets people enter what they pay instead.
function PriceFields({ node, onChange }: { node: NodeParams; onChange: (patch: Partial<NodeParams>) => void }) {
  const list = listPrice(node)
  const field = (key: 'pricePerMonth' | 'pricePerMillion', label: string, usual = 0) => (
    <label className="field field--row">
      <span className="field__label">{label}</span>
      <input type="number" min={0} max={1e6} step="any" placeholder={`${Number(usual.toPrecision(3))}`} value={node[key] ?? ''}
        onChange={(e) => onChange({ [key]: e.target.value === '' ? undefined : Math.min(1e6, Math.max(0, Number(e.target.value) || 0)) })} />
    </label>
  )
  return (
    <fieldset className="inspector__group">
      <legend className="visually-hidden">Price in USD</legend>
      {field('pricePerMonth', 'USD a month, each replica', list.month)}
      {field('pricePerMillion', 'USD per million requests', list.million)}
      <span className="field__hint">List price: {list.basis}. Enter your own to replace it. Storage and data transfer aren't included.</span>
    </fieldset>
  )
}

function EdgeInspector({ edge, onChange }: { edge: Edge; onChange: (ms: number) => void }) {
  const value = latencyOf(edge)
  return (
    <div className="inspector">
      <label className="field">
        <span className="field__label">Network latency</span>
        <input type="number" min={0} max={10000} step={5} placeholder="0" value={value || ''}
          onChange={(e) => onChange(Math.min(10000, Math.max(0, Number(e.target.value) || 0)))} />
        <span className="field__hint">ms added to every request on this connection, for example about 70 between regions.</span>
      </label>
    </div>
  )
}

// GroupLatency sets latency on every connection that crosses the box edge, so a group can act as a region.
function GroupLatency({ onApply }: { onApply: (ms: number) => number }) {
  const [ms, setMs] = useState(70)
  const [result, setResult] = useState<string | null>(null)
  return (
    <fieldset className="inspector__group">
      <legend className="field__label">Region latency</legend>
      <div className="field-row">
        <label className="field">
          <span className="field__label">Connections leaving this group</span>
          <input type="number" min={0} max={10000} step={5} value={ms} onChange={(e) => setMs(Math.min(10000, Math.max(0, Number(e.target.value) || 0)))} />
        </label>
        <IconButton icon="check" label="Apply to connections" look="raised" onClick={() => {
          const n = onApply(ms)
          setResult(n ? `Set ${ms} ms on ${n} connection${n === 1 ? '' : 's'}.` : 'No connections cross this box edge.')
        }} />
      </div>
      <span className="field__hint">ms of network time on each connection that crosses the box edge.</span>
      {result && <p className="field__hint" role="status">{result}</p>}
    </fieldset>
  )
}
