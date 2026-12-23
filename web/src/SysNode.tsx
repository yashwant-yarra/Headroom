import { createContext, memo, useContext, type CSSProperties } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, useViewportStore, NodeResizer, Position, useReactFlow, type EdgeProps, type NodeProps } from '@xyflow/react'
import type { SysNode as SysNodeT } from './design'
import { providerOf } from './services'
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

const buffers = (k: Kind | undefined) => k === 'queue' || k === 'pubsub'

// nodeHeat: a queue above capacity is doing its job (buffering), so it only turns red when it drops.
export function nodeHeat(kind: Kind | undefined, s: NodeState | undefined) {
  if (!s || kind === 'client') return 'calm'
  if (buffers(kind)) return s.dropped > 0.5 ? 'over' : heat(Math.min(s.util, 0.99))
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
  pubsub: 'M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7.8 7.8a6 6 0 0 0 0 8.4M16.2 16.2a6 6 0 0 0 0-8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 19.1a10 10 0 0 0 0-14.2',
  group: 'M4 8V4h4M12 4h0M16 4h4v4M20 12v0M20 16v4h-4M12 20h0M8 20H4v-4M4 12v0',
}

export function Glyph({ kind, size = 18 }: { kind: Kind; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ color: `var(--k-${kind})` }} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={glyph[kind]} />
    </svg>
  )
}

// GroupBox is a labeled outline (VPC, region, resource group): layout only, never simulated.
export const GroupBox = memo(function GroupBox({ data, selected }: NodeProps<SysNodeT>) {
  const prov = providerOf(data.service)
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={160} minHeight={100} lineClassName="grp__line" handleClassName="grp__handle" />
      <div className={`grp${selected ? ' grp--selected' : ''}`}>
        <span className="grp__label">
          {prov && <span className="grp__tag">{prov.short}</span>}
          {data.label}
        </span>
      </div>
    </>
  )
})

export const SysNode = memo(function SysNode({ id, data, selected }: NodeProps<SysNodeT>) {
  const { state, highlight } = useContext(LiveContext)
  const s = state?.nodes[id]
  const isClient = data.kind === 'client'
  const util = s?.util ?? 0
  const h = nodeHeat(data.kind, s)
  const replicas = s?.replicas ?? Math.max(data.replicas ?? 1, 1)
  const down = !isClient && Math.max(data.degraded ?? 0, s?.degraded ?? 0) >= 1
  const shards = data.kind === 'database' ? Math.max(data.shards ?? 1, 1) : 1
  const cap = s?.limitRps ?? (data.capacity ?? 0) * replicas * shards * (1 - (data.degraded ?? 0))
  const prov = providerOf(data.service)

  return (
    <div className={`sys sys--${h}${down ? ' sys--down' : ''}${selected ? ' sys--selected' : ''}${highlight === id ? ' sys--flagged' : ''}`} style={{ '--accent': `var(--k-${data.kind})` } as CSSProperties}>
      {!isClient && <Handle id="left" type="target" position={Position.Left} aria-label="Left input" />}
      {!isClient && <Handle id="top" type="target" position={Position.Top} aria-label="Top input" />}
      {!isClient && <div className="sys__fill" style={{ height: `${Math.min(util, 1) * 100}%` }} />}
      <div className="sys__head">
        <Glyph kind={data.kind} />
        <span className="sys__label">{data.label}</span>
        {prov && <span className="sys__tag">{prov.short}</span>}
        {shards > 1 && !down && <span className="sys__replicas">{shards} shards</span>}
        {down ? <span className="sys__replicas sys__replicas--down">Down</span> :
          replicas > 1 && <span className={`sys__replicas${replicas > Math.max(data.replicas ?? 1, 1) ? ' sys__replicas--scaled' : ''}`}
            title={replicas > Math.max(data.replicas ?? 1, 1) ? 'Autoscaled' : undefined}>×{replicas}</span>}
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
      {s && buffers(data.kind) && s.backlog > 1 && <div className="sys__backlog">{fmt(s.backlog)} waiting</div>}
      {s?.othersUtil !== undefined && <div className="sys__backlog">busiest shard; others {Math.round(s.othersUtil * 100)}%</div>}
      {s?.atLimit && <div className="sys__drop">no room for more requests</div>}
      {s?.breakerOpen && <div className="sys__drop">breaker open</div>}
      {s?.hitRate !== undefined && (data.hitRate ?? 0) > 0 && s.hitRate < (data.hitRate ?? 0) - 0.005 && (
        <div className="sys__backlog">warming {Math.round((s.hitRate / (data.hitRate ?? 1)) * 100)}%</div>
      )}
      <Handle id="right" type="source" position={Position.Right} aria-label="Right output" />
      <Handle id="bottom" type="source" position={Position.Bottom} aria-label="Bottom output" />
    </div>
  )
})

export const FlowEdge = memo(function FlowEdge(p: EdgeProps) {
  const { state, edgeIndex } = useContext(LiveContext)
  const { getNode, deleteElements } = useReactFlow()
  const [path, lx, ly] = getBezierPath(p)
  const zoom = useViewportStore((st) => st.transform[2]) // keeps the remove button the same size at any zoom
  const i = edgeIndex.get(p.id)
  const flow = (i !== undefined && state?.edgeFlow[i]) || 0 // state can lag one tick behind a graph edit
  const hot = nodeHeat(getNode(p.target)?.data.kind as Kind | undefined, state?.nodes[p.target])
  const dots = flow > 0.5 ? Math.min(6, Math.max(1, Math.ceil(Math.log10(flow + 1) * 2))) : 0
  const width = 1.25 + Math.min(3, Math.log10(flow + 1))
  const latency = (p.data?.latencyMs as number | undefined) ?? 0

  return (
    <>
      <BaseEdge id={p.id} path={path} interactionWidth={24} className={`flow flow--${hot}${p.selected ? ' flow--selected' : ''}`} style={{ strokeWidth: width }} />
      {Array.from({ length: dots }, (_, k) => (
        <circle key={k} r={2.4} className={`pulse pulse--${hot}`}>
          <animateMotion dur="1.6s" repeatCount="indefinite" begin={`-${(k * 1.6) / dots}s`} /* negative: start mid-path, never parked at 0,0 */ path={path} />
        </circle>
      ))}
      {latency > 0 && (
        <EdgeLabelRenderer>
          <span className="edge-lat nodrag nopan" style={{ transform: `translate(-50%, ${p.selected ? '60%' : '-50%'}) translate(${lx}px, ${ly}px) scale(${1 / zoom})` }}>
            {ms(latency)}
          </span>
        </EdgeLabelRenderer>
      )}
      {p.selected && (
        <EdgeLabelRenderer>
          <button
            className="edge-del nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px) scale(${1 / zoom})` }}
            onClick={() => deleteElements({ edges: [{ id: p.id }] })}
            aria-label="Remove connection"
            title="Remove connection (Delete)"
          >
            ×
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
})
