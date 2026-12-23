import { useState } from 'react'
import type { Edge } from '@xyflow/react'
import { MAX_REQUEST_TYPES } from './design'
import type { RequestMetrics, RequestStats, RequestType } from './sim'
import { fmt, ms } from './SysNode'

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })

export function RequestMixPanel({ types, edges, rps, live, labelOf, onChange }: {
  types: RequestType[]
  edges: Edge[]
  rps: number
  live?: Record<string, RequestStats>
  labelOf: (id: string) => string
  onChange: (types: RequestType[]) => void
}) {
  const [activeID, setActiveID] = useState('')
  const [routeMode, setRouteMode] = useState<'routes' | 'queueRoutes'>('routes')
  const current = types.find((req) => req.id === activeID) ?? types[0]
  if (!current) {
    return (
      <section className="inspector">
        <p className="field__hint">Split total traffic into named request types, then choose which connections each type uses.</p>
        <button className="btn btn--primary" onClick={() => onChange([
          { id: 'reads', label: 'Reads', weight: 80 },
          { id: 'writes', label: 'Writes', weight: 20 },
        ])}>Set up request mix</button>
      </section>
    )
  }

  const totalWeight = types.reduce((sum, req) => sum + req.weight, 0)
  const queueableShare = current.queueableShare ?? 0
  const routeField = queueableShare > 0 ? routeMode : 'routes'
  const minWeight = types.some((req) => req.id !== current.id && req.weight > 0) ? 0 : 1
  const patch = (values: Partial<RequestType>) =>
    onChange(types.map((req) => req.id === current.id ? { ...req, ...values } : req))
  const add = () => {
    let i = 1
    while (types.some((req) => req.id === `request-${i}`)) i++
    const id = `request-${i}`
    onChange([...types, { id, label: 'New request type', weight: 10 }])
    setActiveID(id)
  }
  const remove = () => {
    const remaining = types.filter((req) => req.id !== current.id)
    if (remaining.length && remaining.every((req) => req.weight === 0)) remaining[0] = { ...remaining[0], weight: 1 }
    onChange(remaining)
  }
  const branches = new Map<string, string[]>()
  for (const { source, target } of edges) {
    const targets = branches.get(source) ?? []
    targets.push(target)
    branches.set(source, targets)
  }
  const choices = Array.from(branches).filter(([, targets]) => targets.length > 1)

  return (
    <section className="inspector">
      <label className="field">
        Request type
        <select value={current.id} onChange={(e) => setActiveID(e.target.value)}>
          {types.map((req) => (
            <option key={req.id} value={req.id}>{req.label || 'Unnamed request'} · {percent.format(req.weight / totalWeight)}</option>
          ))}
        </select>
      </label>
      <section className="plan__actions" aria-label="Manage request types">
        <button className="btn" onClick={add} disabled={types.length >= MAX_REQUEST_TYPES}>Add request type</button>
        <button className="btn btn--quiet" onClick={remove}>Remove type</button>
      </section>
      <label className="field">
        Name
        <input value={current.label} maxLength={64} onChange={(e) => patch({ label: e.target.value })} />
      </label>
      <label className="field">
        Weight
        <input type="number" min={minWeight} max={1000} value={current.weight}
          onChange={(e) => patch({ weight: Math.min(1000, Math.max(minWeight, Number(e.target.value) || 0)) })} />
        <small className="field__hint">Weights are relative. Weights of 80 and 20 give each type 80% and 20% of the total traffic.</small>
      </label>
      <label className={`shape__opt${current.writes ? ' shape__opt--on' : ''}`}>
        <input type="checkbox" checked={!!current.writes} onChange={(e) => patch({ writes: e.target.checked || undefined })} />
        <span>Writes data</span>
      </label>
      <small className="field__hint">Writes pass through caches and CDNs, and go to a database's primary. Other requests can use its read replicas.</small>
      <label className="field">
        Queueable share (%)
        <input type="number" min={0} max={100} step="any" value={Number((queueableShare * 100).toFixed(6))}
          onChange={(e) => patch({ queueableShare: Math.min(100, Math.max(0, Number(e.target.value) || 0)) / 100 })} />
        <small className="field__hint">Queueable requests respond when a queue or topic accepts them. A path without a queue or topic waits for the usual response.</small>
      </label>
      <section aria-label="Live request mix">
        <h3 className="result__sub">Traffic by request type</h3>
        <dl className="inspector__live">
          {types.map((req) => {
            const stats = live?.[req.id]
            const label = req.label || 'Unnamed request'
            const share = req.weight / totalWeight
            const queued = req.queueableShare ?? 0
            if (queued > 0) {
              return (
                <RequestSplitReadout key={req.id} label={label} rps={share * rps} queueableShare={queued} stats={stats} />
              )
            }
            return (
              <RequestReadout key={req.id} label={label} rps={share * rps} stats={stats} />
            )
          })}
        </dl>
      </section>
      <section aria-label="Request routing">
        <h3 className="result__sub">Routes for {current.label || 'unnamed request'}</h3>
        {queueableShare > 0 && (
          <label className="field">
            Edit routes for
            <select value={routeField} onChange={(e) => setRouteMode(e.target.value === 'queueRoutes' ? 'queueRoutes' : 'routes')}>
              <option value="routes">Default traffic</option>
              <option value="queueRoutes">Queueable traffic</option>
            </select>
          </label>
        )}
        <p className="field__hint">
          {routeField === 'queueRoutes' ? 'Queueable traffic follows the default routes at branches without an override.' :
            choices.length ? 'At each branch, select the outgoing connections this type can use.' : 'Connect a component to multiple destinations to choose a route for this request type.'}
        </p>
        {choices.map(([from, targets]) => {
          const destinations = (field: 'routes' | 'queueRoutes') => current[field]?.filter((route) => route.from === from).map((route) => route.to) ?? []
          const custom = destinations(routeField)
          const defaultRoutes = destinations('routes')
          const fallback = routeField === 'queueRoutes' && defaultRoutes.length ? defaultRoutes : targets
          const allowed = custom.length ? custom : fallback
          const toggle = (to: string) => {
            const next = allowed.includes(to) ? allowed.filter((target) => target !== to) : [...allowed, to]
            const others = current[routeField]?.filter((route) => route.from !== from) ?? []
            const matchesFallback = next.length === fallback.length && next.every((target) => fallback.includes(target))
            patch({ [routeField]: matchesFallback ? others : [...others, ...next.map((target) => ({ from, to: target }))] })
          }
          return (
            <fieldset className="shape" key={from}>
              <legend className="field__label">{labelOf(from)}</legend>
              {targets.map((to) => (
                <label className={`shape__opt${allowed.includes(to) ? ' shape__opt--on' : ''}`} key={to}>
                  <input type="checkbox" checked={allowed.includes(to)} disabled={allowed.length === 1 && allowed[0] === to} onChange={() => toggle(to)} />
                  {labelOf(to)}
                </label>
              ))}
            </fieldset>
          )
        })}
      </section>
    </section>
  )
}

function RequestSplitReadout({ label, rps, queueableShare, stats }: {
  label: string
  rps: number
  queueableShare: number
  stats?: RequestStats
}) {
  return (
    <>
      {queueableShare < 1 && <RequestReadout label={`${label} · synchronous`} rps={rps * (1 - queueableShare)} stats={stats?.synchronous} />}
      <RequestReadout label={`${label} · queueable`} rps={rps * queueableShare} stats={stats?.queueable} queueable />
    </>
  )
}

function RequestReadout({ label, rps, stats, queueable }: { label: string; rps: number; stats?: RequestMetrics; queueable?: boolean }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{fmt(stats?.rps ?? rps)} req/s</dd>
      {stats && stats.rps > 0 && (
        <>
          <dt>{fmt(stats.throughput)} {queueable ? 'responses/s' : 'served/s'}</dt>
          <dd>{percent.format(stats.errorRate)} failed · {ms(stats.latencyMs)}</dd>
        </>
      )}
    </>
  )
}
