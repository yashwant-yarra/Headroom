// Imports name their .ts files so `node --test` can run this without a bundler.
import { prices, typicalMonth, type Price } from './prices.ts'
import type { GraphNode, NodeParams, Report } from './sim'

const SECONDS = 730 * 3600 // in a month
export type Usage = { rps?: number; replicas?: number } // what a component handles, and how many replicas it runs

// listPrice is what a component costs unless its own price is set. Everything but a priced
// cloud service costs what is typical for its kind.
export function listPrice(n: NodeParams): Price {
  if (n.kind === 'group') return { basis: '' }
  const known = n.service && Object.hasOwn(prices, n.service) ? prices[n.service] : undefined
  return known ?? { month: typicalMonth[n.kind], basis: 'typical for its kind' }
}

// priceOf is what a component costs: its own price, or else the list price.
export function priceOf(n: NodeParams): { month: number; million: number } {
  const list = listPrice(n)
  return { month: n.pricePerMonth ?? list.month ?? 0, million: n.pricePerMillion ?? list.million ?? 0 }
}

// nodeCost is what a component costs each month if it carries on like this. Every shard has its
// own replicas, and read replicas cost the same as the others. engine/cheapest.go counts the same way.
export function nodeCost(n: NodeParams, { rps = 0, replicas = Math.max(n.replicas ?? 1, 1) }: Usage = {}): number {
  const price = priceOf(n)
  const shards = n.kind === 'database' ? Math.max(n.shards ?? 1, 1) : 1
  return price.month * (replicas + (n.readReplicas ?? 0)) * shards + (price.million / 1e6) * rps * SECONDS
}

export const monthlyCost = (nodes: GraphNode[], usageOf: (id: string) => Usage | undefined = () => undefined): number =>
  nodes.reduce((sum, n) => sum + nodeCost(n, usageOf(n.id)), 0)

// A whole day or recorded traffic shows what a month is like, so it is priced at the average
// number of replicas. A short test only shows a moment, so it is priced at the most it needed.
export const pricedAtAverage = (r: Report) => r.profile.type === 'day' || r.profile.type === 'custom'

// testedUsage is what a load test says a component needs. Requests are priced at the test's average traffic.
export const testedUsage = (r: Report) => (id: string): Usage => ({
  rps: r.meanIn?.[id], replicas: (pricedAtAverage(r) ? r.meanReplicas : r.peakReplicas)?.[id],
})
