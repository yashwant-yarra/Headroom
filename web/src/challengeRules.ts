// Imports name their .ts files so `node --test` can run this without a bundler.
import { reaches, type Design } from './design.ts'
import { listPrice } from './cost.ts'
import { serviceById } from './services.ts'
import type { Catalog, NodeParams } from './sim'

// For these, capacity is a setting (a limit, a drain rate) and not how powerful the component is.
const capacityIsASetting = new Set(['ratelimiter', 'queue'])

// challengeIssue says why a design can't pass a challenge yet, or returns null if it can. Users have to
// reach a database, and components keep their standard figures: those cost nothing here, so raising one
// would beat any target. A busy shard keeps its share of requests,
// and components their list prices, for the same reason. start is the design
// the challenge opens with.
export function challengeIssue({ nodes, edges }: Pick<Design, 'nodes' | 'edges'>, start: Design, catalog: Catalog): string | null {
  const users = nodes.filter((n) => n.data.kind === 'client')
  const databases = nodes.filter((n) => n.data.kind === 'database')
  if (!users.length) return 'Add a Users component: nothing sends traffic.'
  for (const u of users) {
    if (!databases.some((db) => reaches(edges, u.id, db.id))) return `Connect ${u.data.label || 'Users'} through to a database.`
  }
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
    if ((data.pricePerMonth ?? Infinity) < (list.month ?? 0) || (data.pricePerMillion ?? Infinity) < (list.million ?? 0)) {
      return `Clear the price you set on ${name}. Challenges use list prices.`
    }
    if ((data.latencyMs ?? 0) < latency) return `Set ${name} back to ${latency} ms base latency.`
  }
  return null
}
