import type { SysNode } from './design'
import { providerOf, serviceById } from './services'
import type { Catalog, NodeParams, NodeState } from './sim'
import { fmt, Glyph } from './SysNode'

type Field = { key: keyof NodeParams; label: string; hint: string; min: number; max: number; step: number; pct?: boolean }

const fields: Record<string, Field[]> = {
  common: [
    { key: 'capacity', label: 'Capacity per replica', hint: 'req/s one instance can serve', min: 1, max: 1e7, step: 10 },
    { key: 'replicas', label: 'Replicas', hint: 'identical instances sharing the load', min: 1, max: 1000, step: 1 },
    { key: 'latencyMs', label: 'Base latency', hint: 'ms per request when idle', min: 0, max: 10000, step: 1 },
  ],
  cache: [{ key: 'hitRate', label: 'Hit rate', hint: 'share of requests answered without the database', min: 0, max: 1, step: 0.05, pct: true }],
  pubsub: [{ key: 'maxBacklog', label: 'Buffer size', hint: 'messages held before new ones are rejected', min: 0, max: 1e7, step: 100 }],
  cdn: [{ key: 'hitRate', label: 'Hit rate', hint: 'share of requests answered at the edge, without your servers', min: 0, max: 1, step: 0.05, pct: true }],
  queue: [{ key: 'maxBacklog', label: 'Buffer size', hint: 'messages held before new ones are rejected', min: 0, max: 1e7, step: 100 }],
}

export function Inspector({ node, live, catalog, onChange, onDelete }: {
  node: SysNode | undefined
  catalog: Catalog
  live: NodeState | undefined
  onChange: (patch: Partial<NodeParams>) => void
  onDelete: () => void
}) {
  if (!node) {
    return (
      <div className="panel__empty">
        <p>Select a component to tune it.</p>
        <p>Drag from a component's right edge to another's left edge to send it traffic. Press Delete to remove what's selected.</p>
      </div>
    )
  }
  const d = node.data
  if (d.kind === 'group') {
    return (
      <div className="inspector">
        <label className="field">
          <span className="field__label"><Glyph kind="group" size={16} /> Group name</span>
          <input value={d.label ?? ''} maxLength={64} onChange={(e) => onChange({ label: e.target.value })} />
        </label>
        <p className="field__hint">Groups label part of the design, like a VPC or a region. They don't change the simulation. Drag the box to move everything inside it, and drag its corners to resize it.</p>
        <button className="btn btn--quiet" onClick={onDelete}>Remove group {d.label}</button>
      </div>
    )
  }
  const svc = d.service ? serviceById.get(d.service) : undefined
  const list = d.kind === 'client' ? [] : [...fields.common, ...(fields[d.kind] ?? [])]

  return (
    <div className="inspector">
      <label className="field">
        <span className="field__label"><Glyph kind={d.kind} size={16} /> Name</span>
        <input value={d.label ?? ''} maxLength={64} onChange={(e) => onChange({ label: e.target.value })} />
      </label>
      {svc && (
        <p className="field__hint">
          {svc.label} on {providerOf(svc.id)?.name}, simulated as {catalog[d.kind].label}. The defaults are rough typical figures: set them to match your setup.
        </p>
      )}
      {d.kind === 'client' && <p className="field__hint">Set how much traffic all users send with the Traffic control below the canvas.</p>}
      {list.map((f) => (
        <label className="field" key={f.key}>
          <span className="field__label">{f.label}</span>
          <input
            type="number"
            min={f.pct ? 0 : f.min}
            max={f.pct ? 100 : f.max}
            step={f.pct ? 5 : f.step}
            value={f.pct ? Math.round(((d[f.key] as number) ?? 0) * 100) : ((d[f.key] as number) ?? 0)}
            onChange={(e) => {
              const raw = Number(e.target.value)
              if (!Number.isFinite(raw)) return
              const v = f.pct ? raw / 100 : f.key === 'replicas' ? Math.round(raw) : raw
              onChange({ [f.key]: Math.min(f.max, Math.max(f.min, v)) })
            }}
          />
          <span className="field__hint">{f.hint}</span>
        </label>
      ))}
      {live && d.kind !== 'client' && (
        <dl className="inspector__live">
          <dt>Arriving</dt><dd>{fmt(live.in)} req/s</dd>
          <dt>Served</dt><dd>{fmt(live.out)} req/s</dd>
          <dt>Waiting</dt><dd>{fmt(live.backlog)}</dd>
          <dt>Latency here</dt><dd>{Math.round(live.latencyMs)} ms</dd>
        </dl>
      )}
      <button className="btn btn--quiet" onClick={onDelete}>Remove {d.label}</button>
    </div>
  )
}
