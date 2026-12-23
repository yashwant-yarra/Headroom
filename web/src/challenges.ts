import { sameOutages } from './outages'
import { scenarios, type Scenario } from './scenarios'
import type { NodeParams, Profile } from './sim'
import type { Slo } from './slo'
import { DAY } from './traffic'

// A challenge is an example with a load test to pass: change the design until the test meets the targets.
export type Challenge = Scenario & {
  profile: Profile
  slo: Slo
  catchUp?: boolean // queues have to be empty, or nearly, by the end
  link?: string // how a link carries it, if somebody made and shared it
}

const from = (id: string, c: Omit<Challenge, 'build'>, changes: Record<string, Partial<NodeParams>> = {}): Challenge => {
  const base = scenarios.find((s) => s.id === id)!
  return {
    ...c,
    build: (cat) => {
      const d = base.build(cat)
      return { ...d, nodes: d.nodes.map((n) => ({ ...n, data: { ...n.data, ...changes[n.id] } })), slo: c.slo }
    },
  }
}

export const challenges: Challenge[] = [
  from('monolith', {
    id: 'scale-the-monolith',
    name: 'Scale the monolith to 2k req/s',
    blurb: 'Ramp to 2,000 req/s with p99 under 500 ms and fewer than 1% failures, for under $1,500 a month.',
    profile: { type: 'ramp', startRps: 0, peakRps: 2000, durationS: 60 },
    slo: { p99Ms: 500, errorRate: 0.01, costPerMonth: 1500 },
  }),
  from('read-heavy-cache', {
    id: 'lose-a-server',
    name: 'Lose a server, keep serving',
    blurb: 'App Server 1 goes down for 30 s at 800 req/s. Keep failures under 1% and p99 under 1 s.',
    profile: { type: 'soak', startRps: 0, peakRps: 800, durationS: 60, outages: [{ node: 'app-1', atS: 15, forS: 30 }] },
    slo: { p99Ms: 1000, errorRate: 0.01 },
  }),
  from('flash-sale', {
    id: 'survive-the-flash-sale',
    name: 'Survive a 10× flash sale',
    blurb: 'Traffic jumps from 400 to 4,000 req/s. Lose fewer than 1% of orders, for under $3,000 a month.',
    profile: { type: 'spike', startRps: 400, peakRps: 4000, durationS: 60 },
    slo: { errorRate: 0.01, costPerMonth: 3000 },
  }),
  from('read-heavy-cache', {
    id: 'ten-thousand-reads',
    name: '10k reads a second',
    blurb: 'Ramp the read-heavy site to 10,000 req/s with p99 under 400 ms and fewer than 1% failures, for under $4,000 a month.',
    profile: { type: 'ramp', startRps: 0, peakRps: 10000, durationS: 60 },
    slo: { p99Ms: 400, errorRate: 0.01, costPerMonth: 4000 },
  }),
  from('monolith', {
    id: 'ride-out-a-slow-database',
    name: 'Ride out a slow database',
    blurb: 'At 400 req/s, the database takes 5 times as long for 40 s. Keep p99 under 600 ms and failures under 1%, for under $700 a month.',
    profile: { type: 'soak', startRps: 0, peakRps: 400, durationS: 90, outages: [{ node: 'db', atS: 20, forS: 40, slower: 5 }] },
    slo: { p99Ms: 600, errorRate: 0.01, costPerMonth: 700 },
  }, { app: { replicas: 2 } }),
  from('monolith', {
    id: 'stop-the-retry-storm',
    name: 'Stop the retry storm',
    blurb: 'Impatient callers give up on the database and try again, which buries it. Take 800 req/s with fewer than 1% failures, without spending more than the $610 a month it costs now.',
    profile: { type: 'soak', startRps: 0, peakRps: 800, durationS: 60 },
    slo: { errorRate: 0.01, costPerMonth: 610 },
  }, { app: { replicas: 3 }, db: { readReplicas: 1, timeoutMs: 40, retries: 3 } }),
  from('hot-shard', {
    id: 'one-busy-customer',
    name: 'One busy customer',
    blurb: 'One customer sends half of all traffic to one shard. Ramp to 2,500 req/s with p99 under 400 ms and fewer than 1% failures, for under $1,800 a month.',
    profile: { type: 'ramp', startRps: 0, peakRps: 2500, durationS: 60 },
    slo: { p99Ms: 400, errorRate: 0.01, costPerMonth: 1800 },
  }),
  from('read-heavy-cache', {
    id: 'trouble-comes-in-pairs',
    name: 'Trouble comes in pairs',
    blurb: 'At 1,200 req/s, App Server 2 goes down for 40 s, and halfway through that the database loses 70% of its capacity. Keep failures under 1% and p99 under 500 ms, for under $1,200 a month.',
    profile: { type: 'soak', startRps: 0, peakRps: 1200, durationS: 90, outages: [{ node: 'app-2', atS: 20, forS: 40 }, { node: 'db', atS: 40, forS: 40, lost: 0.7 }] },
    slo: { p99Ms: 500, errorRate: 0.01, costPerMonth: 1200 },
  }),
  from('queueable-orders', {
    id: 'clear-the-order-rush',
    name: 'Clear the order rush',
    blurb: 'Orders jump from 300 to 2,000 a second for 24 s. Answer them with p99 under 1 s, lose fewer than 1%, and empty the queue within a minute of the rush, for under $1,900 a month.',
    profile: { type: 'spike', startRps: 300, peakRps: 2000, durationS: 120 },
    slo: { p99Ms: 1000, errorRate: 0.01, costPerMonth: 1900 },
    catchUp: true,
  }),
  from('mixed-reads-and-writes', {
    id: 'pay-only-for-daylight',
    name: 'Pay only for daylight',
    blurb: 'A whole day: 200 req/s at night and 4,000 at noon. Keep p99 under 400 ms and failures under 1%, for less than servers sized for noon would cost: under $1,700 a month.',
    profile: { type: 'day', startRps: 200, peakRps: 4000, durationS: DAY },
    slo: { p99Ms: 400, errorRate: 0.01, costPerMonth: 1700 },
  }),
]

const PASSED = 'headroom:challenges'

export function passedChallenges(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(PASSED) ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function markPassed(id: string) {
  localStorage.setItem(PASSED, JSON.stringify([...passedChallenges().add(id)]))
}

// A run counts only if it used the challenge's own load test.
export function isChallengeRun(c: Challenge, p: Profile) {
  const want = c.profile
  return p.type === want.type && p.peakRps === want.peakRps && p.durationS === want.durationS &&
    (p.type === 'soak' || p.startRps === want.startRps) && sameOutages(p.outages, want.outages) &&
    JSON.stringify(p.points) === JSON.stringify(want.points)
}
