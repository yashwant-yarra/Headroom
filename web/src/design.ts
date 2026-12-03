import type { Edge, Node } from '@xyflow/react'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import type { Catalog, Change, EngineKind, Graph, NodeParams, RequestType, Route } from './sim'

export type SysNode = Node<NodeParams, 'sys' | 'grp'>
export type Design = { nodes: SysNode[]; edges: Edge[]; rps: number; requestTypes?: RequestType[] }
export const MAX_REQUEST_TYPES = 8

// toGraph drops layout. Clients get equal weight; the traffic control sets the total.
export function toGraph(nodes: SysNode[], edges: Edge[], requestTypes?: RequestType[]): Graph {
  return {
    nodes: nodes.filter((n) => n.data.kind !== 'group').map((n) => ({ ...n.data, id: n.id, ...(n.data.kind === 'client' ? { rps: 1 } : {}) })),
    edges: edges.map((e) => ({ from: e.source, to: e.target })),
    ...(requestTypes?.length ? { requestTypes } : {}),
  }
}

// Compact form for share links and autosave: [id, params, x, y] and [from, to].
type Packed = { n: [string, NodeParams, number, number][]; e: [string, string][]; r: number; q?: RequestType[] }

export function pack(d: Design): string {
  const p: Packed = {
    n: d.nodes.map((n) => [n.id, n.data.kind === 'group' ? { ...n.data, ...groupSize(n) } : n.data, Math.round(n.position.x), Math.round(n.position.y)]),
    e: d.edges.map((e) => [e.source, e.target]),
    r: d.rps,
    ...(d.requestTypes?.length ? { q: d.requestTypes } : {}),
  }
  return compressToEncodedURIComponent(JSON.stringify(p))
}

export function unpack(s: string, catalog: Catalog): Design | null {
  if (!s) return null
  try {
    const p: Packed = JSON.parse(decompressFromEncodedURIComponent(s) ?? '')
    if (!Array.isArray(p.n) || !Array.isArray(p.e) || !Number.isFinite(p.r) || p.r < 0 || p.r > 1e6) return null
    const kinds = new Map<string, NodeParams['kind']>()
    for (const [id, data, x, y] of p.n) {
      if (typeof id !== 'string' || !id || kinds.has(id) || !data || typeof data.kind !== 'string' ||
          (data.kind !== 'group' && !Object.hasOwn(catalog, data.kind)) ||
          !Number.isFinite(x) || !Number.isFinite(y) || (data.label != null && typeof data.label !== 'string')) return null
      kinds.set(id, data.kind)
    }
    for (const [source, target] of p.e) {
      if (!kinds.has(source) || !kinds.has(target) || kinds.get(source) === 'group' || kinds.get(target) === 'group') return null
    }
    if (p.q !== undefined && !validRequestTypes(p.q, p.e)) return null
    return {
      nodes: p.n.map(([id, data, x, y]) => toNode(id, data, x, y)),
      edges: p.e.map(([source, target]) => edge(source, target)),
      rps: p.r,
      ...(p.q?.length ? { requestTypes: p.q } : {}),
    }
  } catch {
    return null
  }
}

function validRequestTypes(types: RequestType[], edges: [string, string][]): boolean {
  if (!Array.isArray(types) || types.length > MAX_REQUEST_TYPES) return false
  if (types.length === 0) return true
  const ids = new Set<string>()
  const validEdges = new Set(edges.map(([from, to]) => edgeKey({ from, to })))
  for (const req of types) {
    if (!req || typeof req.id !== 'string' || !req.id || new TextEncoder().encode(req.id).length > 64 || ids.has(req.id) ||
        typeof req.label !== 'string' || Array.from(req.label).length > 64 ||
        !Number.isFinite(req.weight) || req.weight < 0 || req.weight > 1000 ||
        (req.queueableShare !== undefined && (!Number.isFinite(req.queueableShare) || req.queueableShare < 0 || req.queueableShare > 1))) return false
    ids.add(req.id)
    for (const routes of [req.routes, req.queueRoutes]) {
      if (routes === undefined) continue
      if (!Array.isArray(routes) || routes.length > edges.length) return false
      const seen = new Set<string>()
      for (const route of routes) {
        if (!route || typeof route.from !== 'string' || typeof route.to !== 'string') return false
        const key = edgeKey(route)
        if (!validEdges.has(key) || seen.has(key)) return false
        seen.add(key)
      }
    }
  }
  return types.some((req) => req.weight > 0)
}

// toNode builds a canvas node: group boxes sit behind components at their saved size.
export function toNode(id: string, data: NodeParams, x: number, y: number): SysNode {
  if (data.kind !== 'group') return { id, type: 'sys', position: { x, y }, data }
  return { id, type: 'grp', position: { x, y }, data, width: data.width ?? 420, height: data.height ?? 260, zIndex: -1 }
}

const groupSize = (n: SysNode) => ({
  width: Math.round(n.width ?? n.measured?.width ?? n.data.width ?? 420),
  height: Math.round(n.height ?? n.measured?.height ?? n.data.height ?? 260),
})

export const edge = (source: string, target: string): Edge => ({ id: `${source}->${target}`, source, target, type: 'flow' })
const edgeKey = ({ from, to }: Route) => JSON.stringify([from, to])

// Rewrite route overrides alongside topology edits. A removed route falls back
// to the component's default routing once no explicit routes remain.
type RouteField = 'routes' | 'queueRoutes'

export function updateRoutes(types: RequestType[], edges: Edge[], replace?: (route: Route, req: RequestType, field: RouteField) => Route[]): RequestType[] {
  const keys = new Set(edges.map(({ source, target }) => edgeKey({ from: source, to: target })))
  return types.map((req) => {
    const remap = (field: RouteField) => {
      const seen = new Set<string>()
      const routes = req[field]?.flatMap((route) => replace ? replace(route, req, field) : [route]).filter((route) => {
        const key = edgeKey(route)
        if (!keys.has(key) || seen.has(key)) return false
        seen.add(key)
        return true
      })
      return routes?.length ? routes : undefined
    }
    return { ...req, routes: remap('routes'), queueRoutes: remap('queueRoutes') }
  })
}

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

const limits: Record<string, number> = { capacity: 1e7, replicas: 1000, latencyMs: 1e4, hitRate: 1, maxBacklog: 1e7 }

// applyChanges applies AI-proposed changes, skipping any that don't fit the current graph.
export function applyChanges(
  nodes: SysNode[],
  edges: Edge[],
  changes: Change[],
  catalog: Catalog,
  requestTypes: RequestType[] = [],
): { nodes: SysNode[]; edges: Edge[]; requestTypes: RequestType[]; skipped: number } {
  let skipped = 0
  for (const c of changes) {
    if (c.op === 'set_param') {
      const n = nodes.find((x) => x.id === c.nodeId && x.data.kind !== 'group')
      if (!n || n.data.kind === 'client' || !Object.hasOwn(limits, c.field) || !Number.isFinite(c.value) || c.value < 0) {
        skipped++
        continue
      }
      const value = c.field === 'replicas' ? Math.max(1, Math.round(c.value)) : c.field === 'hitRate' ? Math.min(1, c.value) : c.value
      if (value > limits[c.field] || (c.field === 'capacity' && value < 1e-6)) {
        skipped++
        continue
      }
      nodes = nodes.map((x) => (x.id === n.id ? { ...x, data: { ...x.data, [c.field]: value } } : x))
    } else if (c.op === 'insert_between') {
      const from = nodes.find((x) => x.id === c.from)
      const to = nodes.find((x) => x.id === c.to)
      const kind = c.kind as EngineKind
      if (!from || !to || from.data.kind === 'group' || to.data.kind === 'group' || !Object.hasOwn(catalog, kind) || kind === 'client' ||
          nodes.filter((n) => n.data.kind !== 'group').length >= 100 || edges.length >= 300 ||
          !edges.some((e) => e.source === c.from && e.target === c.to)) {
        skipped++
        continue
      }
      let id: string = kind
      for (let i = 2; nodes.some((x) => x.id === id); i++) id = `${kind}-${i}`
      const at = { x: (from.position.x + to.position.x) / 2, y: (from.position.y + to.position.y) / 2 + 110 }
      nodes = [...nodes, { id, type: 'sys', position: at, data: { ...catalog[kind], ...(c.label ? { label: Array.from(c.label).slice(0, 64).join('') } : {}) } }]
      edges = [...edges.filter((e) => !(e.source === c.from && e.target === c.to)), edge(c.from, id), edge(id, c.to)]
      requestTypes = updateRoutes(requestTypes, edges, (route) =>
        [route.from === c.from && route.to === c.to ? { from: c.from, to: id } : route])
    } else {
      skipped++
    }
  }
  return { nodes, edges, requestTypes, skipped }
}

// bypass removes a node's edges and reconnects its upstream to its downstream,
// so deleting a cache leaves servers talking to the database directly.
export function bypass(edges: Edge[], id: string, requestTypes: RequestType[]) {
  const ins = edges.filter((e) => e.target === id).map((e) => e.source)
  const outs = edges.filter((e) => e.source === id).map((e) => e.target)
  const kept = edges.filter((e) => e.source !== id && e.target !== id)
  for (const s of ins) for (const t of outs) if (!kept.some((e) => e.source === s && e.target === t)) kept.push(edge(s, t))
  return {
    edges: kept,
    requestTypes: updateRoutes(requestTypes, kept, (route, req, field) => {
      if (route.to !== id) return [route]
      const override = req[field]?.filter((r) => r.from === id)
      const selected = override?.length ? override : req.routes?.filter((r) => r.from === id) ?? []
      const targets = selected.length ? selected.map((r) => r.to) : outs
      return targets.map((to) => ({ from: route.from, to }))
    }),
  }
}
