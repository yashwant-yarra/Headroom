import type { Edge, Node } from '@xyflow/react'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import type { Change, Graph, Kind, NodeParams } from './sim'

export type SysNode = Node<NodeParams, 'sys'>
export type Design = { nodes: SysNode[]; edges: Edge[]; rps: number }

// toGraph drops layout. Clients get equal weight; the traffic control sets the total.
export function toGraph(nodes: SysNode[], edges: Edge[]): Graph {
  return {
    nodes: nodes.map((n) => ({ ...n.data, id: n.id, ...(n.data.kind === 'client' ? { rps: 1 } : {}) })),
    edges: edges.map((e) => ({ from: e.source, to: e.target })),
  }
}

// Compact form for share links and autosave: [id, params, x, y] and [from, to].
type Packed = { n: [string, NodeParams, number, number][]; e: [string, string][]; r: number }

export function pack(d: Design): string {
  const p: Packed = {
    n: d.nodes.map((n) => [n.id, n.data, Math.round(n.position.x), Math.round(n.position.y)]),
    e: d.edges.map((e) => [e.source, e.target]),
    r: d.rps,
  }
  return compressToEncodedURIComponent(JSON.stringify(p))
}

export function unpack(s: string): Design | null {
  try {
    const p: Packed = JSON.parse(decompressFromEncodedURIComponent(s) ?? '')
    return {
      nodes: p.n.map(([id, data, x, y]) => ({ id, type: 'sys', position: { x, y }, data })),
      edges: p.e.map(([source, target]) => edge(source, target)),
      rps: p.r,
    }
  } catch {
    return null
  }
}

export const edge = (source: string, target: string): Edge => ({ id: `${source}->${target}`, source, target, type: 'flow' })

// reaches reports whether `to` is downstream of `from`, used to block cycles.
export function reaches(edges: Edge[], from: string, to: string): boolean {
  const seen = new Set<string>()
  const stack = [from]
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === to) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const e of edges) if (e.source === cur) stack.push(e.target)
  }
  return false
}

const settable = new Set(['capacity', 'replicas', 'latencyMs', 'hitRate', 'maxBacklog'])

// applyChanges applies AI-proposed changes, skipping any that don't fit the current graph.
export function applyChanges(
  nodes: SysNode[],
  edges: Edge[],
  changes: Change[],
  catalog: Record<Kind, NodeParams>,
): { nodes: SysNode[]; edges: Edge[]; skipped: number } {
  let skipped = 0
  for (const c of changes) {
    if (c.op === 'set_param') {
      const n = nodes.find((x) => x.id === c.nodeId)
      if (!n || !settable.has(c.field) || !Number.isFinite(c.value) || c.value < 0) {
        skipped++
        continue
      }
      const value = c.field === 'replicas' ? Math.max(1, Math.round(c.value)) : c.field === 'hitRate' ? Math.min(1, c.value) : c.value
      nodes = nodes.map((x) => (x.id === n.id ? { ...x, data: { ...x.data, [c.field]: value } } : x))
    } else if (c.op === 'insert_between') {
      const from = nodes.find((x) => x.id === c.from)
      const to = nodes.find((x) => x.id === c.to)
      const kind = c.kind as Kind
      if (!from || !to || !(kind in catalog) || kind === 'client' || !edges.some((e) => e.source === c.from && e.target === c.to)) {
        skipped++
        continue
      }
      let id: string = kind
      for (let i = 2; nodes.some((x) => x.id === id); i++) id = `${kind}-${i}`
      const at = { x: (from.position.x + to.position.x) / 2, y: (from.position.y + to.position.y) / 2 + 110 }
      nodes = [...nodes, { id, type: 'sys', position: at, data: { ...catalog[kind], ...(c.label ? { label: c.label.slice(0, 64) } : {}) } }]
      edges = [...edges.filter((e) => !(e.source === c.from && e.target === c.to)), edge(c.from, id), edge(id, c.to)]
    } else {
      skipped++
    }
  }
  return { nodes, edges, skipped }
}

// bypass removes a node's edges and reconnects its upstream to its downstream,
// so deleting a cache leaves servers talking to the database directly.
export function bypass(edges: Edge[], id: string): Edge[] {
  const ins = edges.filter((e) => e.target === id).map((e) => e.source)
  const outs = edges.filter((e) => e.source === id).map((e) => e.target)
  const kept = edges.filter((e) => e.source !== id && e.target !== id)
  for (const s of ins) for (const t of outs) if (!kept.some((e) => e.source === s && e.target === t)) kept.push(edge(s, t))
  return kept
}
