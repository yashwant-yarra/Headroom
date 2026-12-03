import type { SysNode } from './design'
import type { EngineKind } from './sim'

// Rough list prices per replica-month, only to compare designs. Not a quote.
const perReplica: Record<EngineKind, number> = {
  client: 0, loadbalancer: 20, server: 70, cache: 50, database: 200, queue: 10, cdn: 50,
  gateway: 30, ratelimiter: 15, search: 150, storage: 25, external: 100, pubsub: 15,
}

// monthlyCost uses replicasOf(id) where autoscaling changed a count, and prices read replicas like the database.
export function monthlyCost(nodes: SysNode[], replicasOf: (id: string) => number | undefined = () => undefined): number {
  return nodes.reduce((sum, n) => {
    if (n.data.kind === 'group') return sum
    const replicas = (replicasOf(n.id) ?? Math.max(n.data.replicas ?? 1, 1)) + (n.data.readReplicas ?? 0)
    return sum + perReplica[n.data.kind] * replicas
  }, 0)
}
