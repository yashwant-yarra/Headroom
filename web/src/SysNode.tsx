import { createContext, memo, useContext } from 'react'
import { BaseEdge, getBezierPath, Handle, Position, useReactFlow, type EdgeProps, type NodeProps } from '@xyflow/react'
import type { SysNode as SysNodeT } from './design'
import type { Kind, NodeState, SimState } from './sim'

export const LiveContext = createContext<{ state: SimState | null; edgeIndex: Map<string, number>; highlight: string | null }>({
  state: null,
  edgeIndex: new Map(),
  highlight: null,
})

export const fmt = (n: number) => (n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`)

export const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`)

export function heat(util: number): 'calm' | 'strain' | 'over' {
  return util >= 1 ? 'over' : util >= 0.7 ? 'strain' : 'calm'
}

// nodeHeat: a queue above capacity is doing its job (buffering), so it only turns red when it drops.
export function nodeHeat(kind: Kind | undefined, s: NodeState | undefined) {
  if (!s || kind === 'client') return 'calm'
  if (kind === 'queue') return s.dropped > 0.5 ? 'over' : heat(Math.min(s.util, 0.99))
  return heat(s.util)
}

const glyph: Record<Kind, string> = {
  client: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8c0-3.9 3.1-6 7-6s7 2.1 7 6',
  loadbalancer: 'M3 12h7m0 0 9-7m-9 7h9m-9 0 9 7M19 5h2M19 12h2M19 19h2',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h.01M7 17h.01',
  cache: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  queue: 'M3 6h4v12H3zM10 6h4v12h-4zM17 6h4v12h-4z',
  cdn: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3C9.5 5.5 8.2 8.5 8.2 12s1.3 6.5 3.8 9',
  gateway: 'M4 21V10l8-6 8 6v11M9 21v-6h6v6',
  ratelimiter: 'M3.5 17a8.5 8.5 0 0 1 17 0M12 17l4.5-5.5M3.5 20h17',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20',
  storage: 'M4 6h16l-2 14H6L4 6Zm0 0 1.5-2h13L20 6',
  external: 'M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18Z',
}

export function Glyph({ kind, size = 18 }: { kind: Kind; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={glyph[kind]} />
    </svg>
  )
}

export const SysNode = memo(function SysNode({ id, data, selected }: NodeProps<SysNodeT>) {
  const { state, highlight } = useContext(LiveContext)
  const s = state?.nodes[id]
  const isClient = data.kind === 'client'
  const util = s?.util ?? 0
  const h = nodeHeat(data.kind, s)
  const cap = (data.capacity ?? 0) * Math.max(data.replicas ?? 1, 1)

  return (
    <div className={`sys sys--${h}${selected ? ' sys--selected' : ''}${highlight === id ? ' sys--flagged' : ''}`}>
      {!isClient && <Handle type="target" position={Position.Left} />}
      {!isClient && <div className="sys__fill" style={{ height: `${Math.min(util, 1) * 100}%` }} />}
      <div className="sys__head">
        <Glyph kind={data.kind} />
        <span className="sys__label">{data.label}</span>
        {(data.replicas ?? 1) > 1 && <span className="sys__replicas">×{data.replicas}</span>}
      </div>
      {isClient ? (
        <div className="sys__stat">
          <strong>{fmt(s?.out ?? 0)}</strong> req/s sent
        </div>
      ) : (
        <div className="sys__stat">
          <strong>{Math.round(util * 100)}%</strong> of {fmt(cap)} req/s
          <span className="sys__lat">{s ? ms(s.latencyMs) : ''}</span>
        </div>
      )}
      {s && s.dropped > 0.5 && <div className="sys__drop">{data.kind === 'ratelimiter' ? 'rejecting' : 'dropping'} {fmt(s.dropped)} req/s</div>}
      {s && data.kind === 'queue' && s.backlog > 1 && <div className="sys__backlog">{fmt(s.backlog)} waiting</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  )
})

export const FlowEdge = memo(function FlowEdge(p: EdgeProps) {
  const { state, edgeIndex } = useContext(LiveContext)
  const { getNode } = useReactFlow()
  const [path] = getBezierPath(p)
  const i = edgeIndex.get(p.id)
  const flow = (i !== undefined && state?.edgeFlow[i]) || 0 // state can lag one tick behind a graph edit
  const hot = nodeHeat(getNode(p.target)?.data.kind as Kind | undefined, state?.nodes[p.target])
  const dots = flow > 0.5 ? Math.min(6, Math.max(1, Math.ceil(Math.log10(flow + 1) * 2))) : 0
  const width = 1.25 + Math.min(3, Math.log10(flow + 1))

  return (
    <>
      <BaseEdge id={p.id} path={path} className={`flow flow--${hot}${p.selected ? ' flow--selected' : ''}`} style={{ strokeWidth: width }} />
      {Array.from({ length: dots }, (_, k) => (
        <circle key={k} r={2.4} className={`pulse pulse--${hot}`}>
          <animateMotion dur="1.6s" repeatCount="indefinite" begin={`-${(k * 1.6) / dots}s`} /* negative: start mid-path, never parked at 0,0 */ path={path} />
        </circle>
      ))}
    </>
  )
})
