import type { Edge, Node } from '@xyflow/react'
import LZString from 'lz-string' // default import so plain Node (tests) can load this CommonJS module too
import type { Catalog, Change, EngineKind, Graph, NodeParams, RequestType, Route } from './sim'

const { compressToEncodedURIComponent, decompressFromEncodedURIComponent } = LZString

export type SysNode = Node<NodeParams, 'sys' | 'grp'>
export type Design = { nodes: SysNode[]; edges: Edge[]; rps: number; requestTypes?: RequestType[]; slo?: Slo }
export const MAX_REQUEST_TYPES = 8

// Targets a design should meet under load. Unset fields aren't checked.
export type Slo = { p99Ms?: number; errorRate?: number; costPerMonth?: number }

// validSlo is the trust boundary for targets read from links and files.
export function validSlo(o: unknown): o is Slo {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false
  const limits: Record<string, number> = { p99Ms: 1e6, errorRate: 1, costPerMonth: 1e9 }
  return Object.entries(o).every(([k, v]) => Object.hasOwn(limits, k) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= limits[k])
}

// toGraph drops layout. Clients get equal weight; the traffic control sets the total.
export function toGraph(nodes: SysNode[], edges: Edge[], requestTypes?: RequestType[]): Graph {
  return {
    nodes: nodes.filter((n) => n.data.kind !== 'group').map((n) => ({ ...n.data, id: n.id, ...(n.data.kind === 'client' ? { rps: 1 } : {}) })),
    edges: edges.map((e) => ({ from: e.source, to: e.target, ...(latencyOf(e) ? { latencyMs: latencyOf(e) } : {}) })),
    ...(requestTypes?.length ? { requestTypes } : {}),
  }
}

type EdgePlacement = Route & { bottom?: boolean; top?: boolean }
type EdgeLatency = Route & { ms: number }

export const latencyOf = (e: Edge) => (e.data?.latencyMs as number | undefined) ?? 0

// Keep topology separate from optional port placement for older links and the connector.
export type Packed = { n: [string, NodeParams, number, number][]; e: [string, string][]; r: number; q?: RequestType[]; h?: EdgePlacement[]; l?: EdgeLatency[]; o?: Slo }

export const pack = (d: Design) => compressToEncodedURIComponent(JSON.stringify(toPacked(d)))

export function toPacked(d: Design): Packed {
  const placements = d.edges.flatMap(({ source, target, sourceHandle, targetHandle }) => {
    const bottom = sourceHandle === 'bottom'
    const top = targetHandle === 'top'
    return bottom || top ? [{ from: source, to: target, ...(bottom && { bottom }), ...(top && { top }) }] : []
  })
  const latencies = d.edges.flatMap((e) => latencyOf(e) ? [{ from: e.source, to: e.target, ms: latencyOf(e) }] : [])
  return {
    n: d.nodes.map((n) => [n.id, n.data.kind === 'group' ? { ...n.data, ...groupSize(n) } : n.data, Math.round(n.position.x), Math.round(n.position.y)]),
    e: d.edges.map((e) => [e.source, e.target]),
    r: d.rps,
    ...(d.requestTypes?.length ? { q: d.requestTypes } : {}),
    ...(placements.length ? { h: placements } : {}),
    ...(latencies.length ? { l: latencies } : {}),
    ...(d.slo ? { o: d.slo } : {}),
  }
}

export function unpack(s: string, catalog: Catalog): Design | null {
  if (!s) return null
  try {
    return fromPacked(JSON.parse(decompressFromEncodedURIComponent(s) ?? ''), catalog)
  } catch {
    return null
  }
}

// exportJSON is the readable file form of a share link.
export function exportJSON(d: Design): string {
  return JSON.stringify({ headroom: 1, ...toPacked(d) }, null, 2)
}

// importJSON validates a file exactly like a share link.
export function importJSON(text: string, catalog: Catalog): Design | null {
  try {
    const p = JSON.parse(text)
    return p?.headroom === 1 ? fromPacked(p, catalog) : null
  } catch {
    return null
  }
}

const paramTypes: Record<keyof NodeParams, 'string' | 'number'> = {
  kind: 'string', label: 'string', service: 'string', rps: 'number', capacity: 'number', replicas: 'number', latencyMs: 'number',
  hitRate: 'number', maxBacklog: 'number', degraded: 'number', timeoutMs: 'number', retries: 'number', maxReplicas: 'number',
  targetUtil: 'number', scaleDelayS: 'number', breakerThreshold: 'number', breakerCooldownS: 'number', warmupS: 'number',
  readReplicas: 'number', shards: 'number', hotShare: 'number', maxConcurrent: 'number', pricePerMonth: 'number', pricePerMillion: 'number', width: 'number', height: 'number',
}

// validParams checks field types only, so nothing on the canvas can crash on them; the engine checks ranges.
// null counts as unset: that is how JSON stores a number that isn't finite.
function validParams(data: NodeParams): boolean {
  return Object.entries(paramTypes).every(([key, type]) => {
    const value = data[key as keyof NodeParams]
    return value == null || (type === 'number' ? Number.isFinite(value) : typeof value === 'string')
  })
}

// fromPacked is the trust boundary for designs read from links and files.
export function fromPacked(p: Packed, catalog: Catalog): Design | null {
  if (!p || typeof p !== 'object') return null
  try {
    if (!Array.isArray(p.n) || !Array.isArray(p.e) || !Number.isFinite(p.r) || p.r < 0 || p.r > 1e6) return null
    const kinds = new Map<string, NodeParams['kind']>()
    for (const [id, data, x, y] of p.n) {
      if (typeof id !== 'string' || !id || kinds.has(id) || !data || typeof data.kind !== 'string' ||
          (data.kind !== 'group' && !Object.hasOwn(catalog, data.kind)) ||
          !Number.isFinite(x) || !Number.isFinite(y) || !validParams(data)) return null
      kinds.set(id, data.kind)
    }
    for (const [source, target] of p.e) {
      if (!kinds.has(source) || !kinds.has(target) || kinds.get(source) === 'group' || kinds.get(target) === 'group') return null
    }
    if (p.q !== undefined && !validRequestTypes(p.q, p.e)) return null
    if (p.o !== undefined && !validSlo(p.o)) return null
    if (p.l !== undefined && (!Array.isArray(p.l) || p.l.some((l) => !l || !Number.isFinite(l.ms) || l.ms < 0 || l.ms > 1e4))) return null
    const placements = new Map(p.h?.map((placement) => [edgeKey(placement), placement]))
    const latencies = new Map(p.l?.map((l) => [edgeKey(l), l.ms]))
    return {
      nodes: p.n.map(([id, data, x, y]) => toNode(id, data, x, y)),
      edges: p.e.map(([source, target]) => {
        const placement = placements.get(edgeKey({ from: source, to: target }))
        const e = edge(source, target, placement?.bottom === true ? 'bottom' : undefined, placement?.top === true ? 'top' : undefined)
        const ms = latencies.get(edgeKey({ from: source, to: target }))
        return ms ? { ...e, data: { latencyMs: ms } } : e
      }),
      rps: p.r,
      ...(p.q?.length ? { requestTypes: p.q } : {}),
      ...(p.o ? { slo: p.o } : {}),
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
        !Number.isFinite(req.weight) || req.weight < 0 || req.weight > 1000 || (req.writes !== undefined && typeof req.writes !== 'boolean') ||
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

export const edge = (source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null): Edge => ({
  id: `${source}->${target}`, source, target, type: 'flow',
  sourceHandle: sourceHandle === 'bottom' ? 'bottom' : 'right',
  targetHandle: targetHandle === 'top' ? 'top' : 'left',
})
// freeSpot finds the place nearest to at where a new component covers none of the others.
export function freeSpot(at: { x: number; y: number }, taken: { x: number; y: number }[]) {
  const [w, h] = [188 + 24, 84 + 24] // a component and some room around it
  const steps = Array.from({ length: 21 }, (_, i) => i - 10)
  return steps.flatMap((dx) => steps.map((dy) => ({ x: at.x + dx * w / 4, y: at.y + dy * h / 3 })))
    .sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y))
    .find((spot) => taken.every((t) => Math.abs(t.x - spot.x) >= w || Math.abs(t.y - spot.y) >= h)) ?? at
}

// upright turns a left-to-right layout into a top-to-bottom one, which fits a phone held upright.
export function upright<N extends { position: { x: number; y: number } }, E extends object>({ nodes, edges }: { nodes: N[]; edges: E[] }) {
  return {
    nodes: nodes.map((n) => ({ ...n, position: { x: n.position.y * 1.55, y: n.position.x * 0.62 } })),
    edges: edges.map((e) => ({ ...e, sourceHandle: 'bottom', targetHandle: 'top' })),
  }
}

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

// Settings the engine reads as whole numbers.
export const wholeNumbers = new Set<string>(['replicas', 'maxReplicas', 'retries', 'readReplicas', 'shards', 'maxConcurrent'])

const limits: Record<string, number> = { capacity: 1e7, replicas: 1000, latencyMs: 1e4, hitRate: 1, maxBacklog: 1e7, maxReplicas: 1000, retries: 10, timeoutMs: 1e5, breakerThreshold: 1, readReplicas: 100, shards: 1000, maxConcurrent: 1e6 }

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
      const value = c.field === 'replicas' ? Math.max(1, Math.round(c.value)) : wholeNumbers.has(c.field) ? Math.round(c.value) : c.field === 'hitRate' ? Math.min(1, c.value) : c.value
      if (value > limits[c.field] || (c.field === 'capacity' && value < 1e-6)) {
        skipped++
        continue
      }
      nodes = nodes.map((x) => (x.id === n.id ? { ...x, data: { ...x.data, [c.field]: value } } : x))
    } else if (c.op === 'insert_between') {
      const from = nodes.find((x) => x.id === c.from)
      const to = nodes.find((x) => x.id === c.to)
      const original = edges.find((e) => e.source === c.from && e.target === c.to)
      const kind = c.kind as EngineKind
      if (!from || !to || from.data.kind === 'group' || to.data.kind === 'group' || !Object.hasOwn(catalog, kind) || kind === 'client' ||
          nodes.filter((n) => n.data.kind !== 'group').length >= 100 || edges.length >= 300 ||
          !original) {
        skipped++
        continue
      }
      let id: string = kind
      for (let i = 2; nodes.some((x) => x.id === id); i++) id = `${kind}-${i}`
      const at = { x: (from.position.x + to.position.x) / 2, y: (from.position.y + to.position.y) / 2 + 110 }
      nodes = [...nodes, { id, type: 'sys', position: at, data: { ...catalog[kind], ...(c.label ? { label: Array.from(c.label).slice(0, 64).join('') } : {}) } }]
      // The network hop stays on the caller's side, as in the connector.
      const first = edge(c.from, id, original.sourceHandle)
      edges = [...edges.filter((e) => e !== original), original.data ? { ...first, data: original.data } : first, edge(id, c.to, undefined, original.targetHandle)]
      requestTypes = updateRoutes(requestTypes, edges, (route) =>
        [route.from === c.from && route.to === c.to ? { from: c.from, to: id } : route])
    } else {
      skipped++
    }
  }
  return { nodes, edges, requestTypes, skipped }
}

// bypass removes a node's edges and reconnects its upstream to its downstream,
// so deleting a cache leaves servers talking to the database directly. The new
// connection takes the latency of both it replaces.
export function bypass(edges: Edge[], id: string, requestTypes: RequestType[]) {
  const ins = edges.filter((e) => e.target === id)
  const outs = edges.filter((e) => e.source === id)
  const kept = edges.filter((e) => e.source !== id && e.target !== id)
  for (const incoming of ins) for (const outgoing of outs) {
    if (kept.some((e) => e.source === incoming.source && e.target === outgoing.target)) continue
    const joined = edge(incoming.source, outgoing.target, incoming.sourceHandle, outgoing.targetHandle)
    const latencyMs = Math.min(latencyOf(incoming) + latencyOf(outgoing), limits.latencyMs)
    kept.push(latencyMs ? { ...joined, data: { latencyMs } } : joined)
  }
  return {
    edges: kept,
    requestTypes: updateRoutes(requestTypes, kept, (route, req, field) => {
      if (route.to !== id) return [route]
      const override = req[field]?.filter((r) => r.from === id)
      const selected = override?.length ? override : req.routes?.filter((r) => r.from === id) ?? []
      const targets = selected.length ? selected.map((r) => r.to) : outs.map((e) => e.target)
      return targets.map((to) => ({ from: route.from, to }))
    }),
  }
}
