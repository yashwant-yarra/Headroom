// Imports name their .ts files so `node --test` can run this without a bundler.
import type { Edge } from '@xyflow/react'
import { monthlyCost, priceOf, testedUsage } from './cost.ts'
import { edge, latencyOf, toGraph, updateRoutes, type SysNode } from './design.ts'
import type { Catalog, NodeParams, Report, RequestType } from './sim'

export type Layout = { nodes: SysNode[]; edges: Edge[]; requestTypes: RequestType[] }
export type Setting = { node: string; field: 'replicas' | 'maxReplicas' | 'readReplicas' | 'shards' | 'capacity' | 'maxBacklog'; value: number }
// Mirrors engine/cheapest.go. The reports come without their series.
export type Plan = { met: boolean; option: number; settings: Setting[] | null; now: Report; then: Report; full?: string; tried: number; rushed?: boolean }

const MAX_OPTIONS = 6

// layouts lists the designs worth sizing: as drawn, and with a cache in front of each database
// that has none, one at a time and all together.
export function layouts(d: Layout, catalog: Catalog): Layout[] {
  const kindOf = new Map(d.nodes.map((n) => [n.id, n.data.kind]))
  const reads = !d.requestTypes.length || d.requestTypes.some((r) => r.weight > 0 && !r.writes)
  const slow = !reads ? [] : d.nodes.filter((n) => n.data.kind === 'database').map((n) => n.id).filter((id) => {
    const callers = d.edges.filter((e) => e.target === id).map((e) => kindOf.get(e.source))
    return callers.length > 0 && !callers.some((k) => k === 'cache' || k === 'cdn' || k === 'client')
  })
  const single = slow.slice(0, slow.length > 1 ? MAX_OPTIONS - 2 : 1).map((id) => withCache(d, id, catalog))
  const all = slow.length > 1 ? [slow.reduce((next, id) => withCache(next, id, catalog), d)] : []
  return [d, ...single, ...all].filter((l) => l.nodes.filter((n) => n.data.kind !== 'group').length <= 100 && l.edges.length <= 300)
}

// withCache puts one cache between a component and everything that calls it.
export function withCache({ nodes, edges, requestTypes }: Layout, to: string, catalog: Catalog): Layout {
  let id = 'cache'
  for (let i = 2; nodes.some((n) => n.id === id); i++) id = `cache-${i}`
  const target = nodes.find((n) => n.id === to)!
  const calls = edges.filter((e) => e.target === to)
  const callers = nodes.filter((n) => calls.some((e) => e.source === n.id))
  const middle = (key: 'x' | 'y') => (callers.reduce((sum, n) => sum + n.position[key], 0) / callers.length + target.position[key]) / 2
  const cache: SysNode = { id, type: 'sys', position: { x: Math.round(middle('x')), y: Math.round(middle('y')) + 110 }, data: { ...catalog.cache } }
  const next = [
    ...edges.filter((e) => e.target !== to),
    // The network hop stays on the caller's side.
    ...calls.map((e) => ({ ...edge(e.source, id, e.sourceHandle), ...(latencyOf(e) ? { data: { latencyMs: latencyOf(e) } } : {}) })),
    edge(id, to),
  ]
  return {
    nodes: [...nodes, cache], edges: next,
    requestTypes: updateRoutes(requestTypes, next, (route) => [route.to === to ? { from: route.from, to: id } : route]),
  }
}

export const optionOf = ({ nodes, edges, requestTypes }: Layout) => {
  const graph = toGraph(nodes, edges, requestTypes)
  return { graph, prices: Object.fromEntries(graph.nodes.filter((n) => n.kind !== 'client').map((n) => [n.id, priceOf(n)])) }
}

// sized is a layout with a plan's settings.
export const sized = (layout: Layout, settings: Setting[]): Layout => ({
  ...layout,
  nodes: layout.nodes.map((n) => {
    const own = settings.filter((s) => s.node === n.id)
    return own.length ? { ...n, data: { ...n.data, ...Object.fromEntries(own.map((s) => [s.field, s.value])) } } : n
  }),
})

export const costOf = (layout: Layout, report: Report) => monthlyCost(toGraph(layout.nodes, layout.edges).nodes, testedUsage(report))

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

// settingText says what a setting changes, such as "App Server: 5 replicas instead of 1".
export function settingText({ node, field, value }: Setting, layout: Layout): string {
  const data: NodeParams | undefined = layout.nodes.find((n) => n.id === node)?.data
  const name = data?.label || node
  const was = data?.[field] ?? 0
  switch (field) {
    case 'replicas': return `${name}: ${count(value, 'replica')} instead of ${Math.max(1, was)}`
    case 'readReplicas': return value ? `${name}: ${count(value, 'read replica')}${was ? ` instead of ${was}` : ''}` : `${name}: remove its ${count(was, 'read replica')}`
    case 'shards': return value > 1 ? `${name}: split into ${value} shards${was > 1 ? ` instead of ${was}` : ''}` : `${name}: no longer split into shards`
    case 'maxReplicas': return value ? `${name}: autoscale up to ${count(value, 'replica')}` : `${name}: no autoscaling`
    case 'capacity': return `${name}: ${data?.kind === 'queue' ? 'drain' : 'let through'} ${value.toLocaleString('en-US')} req/s instead of ${was.toLocaleString('en-US')}`
    case 'maxBacklog': return `${name}: room for ${count(value, 'waiting request')}`
  }
}
