import type { EngineKind, GraphNode } from './sim'

// Rough list prices per replica-month, only to compare designs. Not a quote.
const perReplica: Record<EngineKind, number> = {
  client: 0, loadbalancer: 20, server: 70, cache: 50, database: 200, queue: 10, cdn: 50,
  gateway: 30, ratelimiter: 15, search: 150, storage: 25, external: 100, pubsub: 15,
}

// monthlyCost uses replicasOf(id) where autoscaling changed a count, and prices read replicas like the
// database. Every shard has its own replicas.
export function monthlyCost(nodes: GraphNode[], replicasOf: (id: string) => number | undefined = () => undefined): number {
  return nodes.reduce((sum, n) => {
    if (n.kind === 'group') return sum
    const replicas = (replicasOf(n.id) ?? Math.max(n.replicas ?? 1, 1)) + (n.readReplicas ?? 0)
    const shards = n.kind === 'database' ? Math.max(n.shards ?? 1, 1) : 1
    return sum + perReplica[n.kind] * replicas * shards
  }, 0)
}
