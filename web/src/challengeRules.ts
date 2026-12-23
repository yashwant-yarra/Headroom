// Imports name their .ts files so `node --test` can run this without a bundler.
import { reaches, type Design, type SysNode } from './design.ts'
import { listPrice } from './cost.ts'
import { serviceById } from './services.ts'
import type { Catalog, NodeParams, Outage, RequestType } from './sim'

// For these, capacity is a setting (a limit, a drain rate) and not how powerful the component is.
const capacityIsASetting = new Set(['ratelimiter', 'queue'])

// challengeIssue says why a design can't pass a challenge yet, or returns null if it can. Users have to
// reach a database and whatever is going to fail, and components keep their standard figures: those cost
// nothing here, so raising one would beat any target. A busy shard keeps its share of requests,
// components their list prices and users their mix of requests, for the same reason. start is the
// design the challenge opens with.
export function challengeIssue({ nodes, edges, requestTypes }: Pick<Design, 'nodes' | 'edges' | 'requestTypes'>, start: Design, catalog: Catalog, outages: Outage[] = []): string | null {
  const users = nodes.filter((n) => n.data.kind === 'client')
  if (!users.length) return 'Add a Users component: nothing sends traffic.'
  const isDatabase = (n: SysNode) => n.data.kind === 'database'
  // A design without a database has to keep doing whatever its last components do.
  const last = start.nodes.some(isDatabase) ? [] : start.nodes.filter((n) => n.data.kind !== 'client' && n.data.kind !== 'group' && !start.edges.some((e) => e.source === n.id))
  for (const u of users) {
    const name = u.data.label || 'Users'
    if (start.nodes.some(isDatabase) && !nodes.some((n) => isDatabase(n) && reaches(edges, u.id, n.id))) return `Connect ${name} through to a database.`
    const cut = last.find((n) => !reaches(edges, u.id, n.id))
    if (cut) return `Connect ${name} through to ${labelOf(cut)}.`
  }
  for (const { node } of outages) {
    const failing = start.nodes.find((n) => n.id === node)
    if (failing && !users.some((u) => reaches(edges, u.id, node))) return `Keep ${labelOf(failing)} in use. The challenge is to cope when it fails.`
  }
  if (mix(requestTypes) !== mix(start.requestTypes)) return 'Set the request types back to the shares they started with, in the Traffic tab. Routes are yours to change.'
  const hottest = Math.max(0, ...start.nodes.map((n) => n.data.kind === 'database' ? n.data.hotShare ?? 0 : 0))
  for (const { id, data } of nodes) {
    if (data.kind === 'client' || data.kind === 'group') continue
    const service = data.service ? serviceById.get(data.service) : undefined
    const standards: Partial<NodeParams>[] = [catalog[data.kind], start.nodes.find((n) => n.id === id)?.data, service?.params]
      .filter((p) => p !== undefined)
    const name = data.label || catalog[data.kind].label
    const best = (key: 'capacity' | 'hitRate') => Math.max(...standards.map((p) => p[key] ?? 0))
    const capacity = best('capacity')
    if (!capacityIsASetting.has(data.kind) && (data.capacity ?? 0) > capacity) {
      return `Set ${name} back to ${capacity.toLocaleString('en-US')} req/s per replica. Add replicas instead.`
    }
    const hitRate = best('hitRate')
    if ((data.hitRate ?? 0) > hitRate) return `Set ${name} back to a hit rate of ${Math.round(hitRate * 100)}%.`
    const latency = Math.min(...standards.map((p) => p.latencyMs ?? Infinity))
    if (data.kind === 'database' && (data.shards ?? 1) > 1 && (data.hotShare ?? 0) < hottest) {
      return `Set ${name} back to ${Math.round(hottest * 100)}% of requests on the busiest shard. More shards don't spread one busy customer.`
    }
    const list = listPrice(data)
    const given = start.nodes.find((n) => n.id === id)?.data
    if ((data.pricePerMonth ?? Infinity) < Math.min(list.month ?? 0, given?.pricePerMonth ?? Infinity) ||
        (data.pricePerMillion ?? Infinity) < Math.min(list.million ?? 0, given?.pricePerMillion ?? Infinity)) {
      return `Clear the price you set on ${name}. Challenges use list prices.`
    }
    if ((data.latencyMs ?? 0) < latency) return `Set ${name} back to ${latency} ms base latency.`
  }
  return null
}

const labelOf = (n: SysNode) => n.data.label || n.id

// mix is what users ask for, whatever way it takes through the design. Without request types it
// is all reads that users wait for.
function mix(types: RequestType[] = []): string {
  const total = types.reduce((sum, t) => sum + t.weight, 0)
  const shares = new Map<string, number>()
  for (const t of types) {
    const queueable = t.queueableShare ?? 0
    for (const [part, wait] of [[1 - queueable, 'now'], [queueable, 'later']] as const) {
      const key = `${t.writes ? 'write' : 'read'} ${wait}`
      if (t.weight * part > 0) shares.set(key, (shares.get(key) ?? 0) + t.weight * part / total)
    }
  }
  if (!total) shares.set('read now', 1)
  return [...shares].map(([key, share]) => `${key} ${share.toFixed(3)}`).sort().join()
}
