// The home page's demo: the "Read-heavy with cache" example worked out by hand, so the page doesn't
// have to load the simulator. It gives the steady state, once queues are as full as they will get.
// scripts/bridgeModel.test.ts checks it, and its limits are the example's own.
export const SERVER_LIMIT = 300
const BALANCER_LIMIT = 20_000
const CACHE_LIMIT = 10_000
const DATABASE_LIMIT = 500
const MISS = 0.2 // the cache answers the other 80%

export type Bay = { kind: 'loadbalancer' | 'server' | 'cache' | 'database'; name: string; util: number; fullAt: number }

export function bridge(rps: number, servers: number) {
  const balanced = Math.min(rps, BALANCER_LIMIT)
  const handled = Math.min(balanced, SERVER_LIMIT * servers)
  const cached = Math.min(handled, CACHE_LIMIT)
  const served = cached * (1 - MISS) + Math.min(cached * MISS, DATABASE_LIMIT)
  const bays: Bay[] = [
    { kind: 'loadbalancer', name: 'Load balancer', util: rps / BALANCER_LIMIT, fullAt: BALANCER_LIMIT },
    { kind: 'server', name: 'App servers', util: balanced / (SERVER_LIMIT * servers), fullAt: SERVER_LIMIT * servers },
    { kind: 'cache', name: 'Cache', util: handled / CACHE_LIMIT, fullAt: CACHE_LIMIT },
    { kind: 'database', name: 'Database', util: cached * MISS / DATABASE_LIMIT, fullAt: DATABASE_LIMIT / MISS },
  ]
  const first = bays.reduce((a, b) => b.fullAt < a.fullAt ? b : a)
  return { bays, first, served, failing: 1 - served / rps }
}
