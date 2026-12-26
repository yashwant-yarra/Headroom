import { createContext, memo, useContext, type ReactNode } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, useViewportStore, NodeResizer, Position, useReactFlow, type EdgeProps, type NodeProps } from '@xyflow/react'
import type { SysNode as SysNodeT } from './design'
import { fmt, ms } from './format'
import { Icon } from './icons'
import { buffers, nodeHeat } from './load'
import { Glyph } from './Plate'
import { useFar } from './canvasView'
import { providerOf } from './services'
import type { Kind, SimState } from './sim'

export const LiveContext = createContext<{ state: SimState | null; edgeIndex: Map<string, number>; highlight: string | null }>({
  state: null,
  edgeIndex: new Map(),
  highlight: null,
})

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
  const far = useFar()
  const s = state?.nodes[id]
  const isClient = data.kind === 'client'
  const util = s?.util ?? 0
  const h = nodeHeat(data.kind, s)
  const replicas = s?.replicas ?? Math.max(data.replicas ?? 1, 1)
  const down = !isClient && Math.max(data.degraded ?? 0, s?.degraded ?? 0) >= 1
  const shards = data.kind === 'database' ? Math.max(data.shards ?? 1, 1) : 1
  const cap = s?.limitRps ?? (data.capacity ?? 0) * replicas * shards * (1 - (data.degraded ?? 0))
  const prov = providerOf(data.service)

  const notes: ReactNode[] = []
  const trouble = (text: string) => notes.push(<span className="sys__drop">{text}</span>)
  const strain = (text: string) => notes.push(<span className="sys__backlog">{text}</span>)
  if (s && s.dropped > 0.5) trouble(`${data.kind === 'ratelimiter' ? 'rejecting' : 'dropping'} ${fmt(s.dropped)} req/s`)
  if (s && buffers(data.kind) && s.backlog > 1) strain(`${fmt(s.backlog)} waiting`)
  if (s?.othersUtil !== undefined) strain(`busiest shard; others ${Math.round(s.othersUtil * 100)}%`)
  if (s?.atLimit) trouble('no room for more requests')
  if (s?.breakerOpen) trouble('breaker open')
  if (s?.hitRate !== undefined && (data.hitRate ?? 0) > 0 && s.hitRate < (data.hitRate ?? 0) - 0.005) {
    strain(`warming ${Math.round((s.hitRate / (data.hitRate ?? 1)) * 100)}%`)
  }

  return (
    <div className={`sys sys--${h}${isClient ? ' sys--client' : ''}${down ? ' sys--down' : ''}${selected ? ' sys--selected' : ''}${highlight === id ? ' sys--flagged' : ''}${far ? ' sys--far' : ''}`}>
      {!isClient && <Handle id="left" type="target" position={Position.Left} aria-label="Left input" />}
      {!isClient && <Handle id="top" type="target" position={Position.Top} aria-label="Top input" />}
      {!isClient && <div className="sys__gauge"><div className="sys__fill" style={{ height: `${Math.min(util, 1) * 100}%` }} /></div>}
      <div className="sys__body">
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
          <div className="sys__load"><strong>{s ? fmt(s.out) : '–'}</strong> <span>req/s sent</span></div>
        ) : (
          <>
            <div className="sys__load"><strong>{s ? `${Math.round(util * 100)}%` : '–'}</strong> <span>of {fmt(cap)} req/s</span></div>
            <div className="sys__foot">{notes[0]}<span>{s ? ms(s.latencyMs) : ''}</span></div>
            {notes.slice(1).map((note, i) => <div key={i} className="sys__foot">{note}</div>)}
          </>
        )}
      </div>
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
  const width = flow > 0.5 ? 6 + Math.min(6, Math.log10(flow + 1) * 1.5) : 3
  const latency = (p.data?.latencyMs as number | undefined) ?? 0

  return (
    <>
      <BaseEdge id={p.id} path={path} interactionWidth={28} className={`road road--${hot}${p.selected ? ' road--selected' : ''}`} style={{ strokeWidth: width }} />
      {flow > 0.5 && <path d={path} className={`lane lane--${hot}`} style={{ strokeWidth: 1.75, strokeDasharray: '8 10' }} />}
      {latency > 0 && (
        <EdgeLabelRenderer>
          <span className="edge-lat nodrag nopan" style={{ transform: `translate(-50%, ${p.selected ? '80%' : '-50%'}) translate(${lx}px, ${ly}px) scale(${1 / zoom})` }}>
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
            <Icon name="close" size={14} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
})
