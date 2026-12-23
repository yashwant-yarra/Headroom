import { sameOutages } from './outages'
import { scenarios, type Scenario } from './scenarios'
import type { Profile } from './sim'
import type { Slo } from './slo'

// A challenge is an example with a load test to pass: change the design until the test meets the targets.
export type Challenge = Scenario & { profile: Profile; slo: Slo }

const from = (id: string, c: Omit<Challenge, 'build'>): Challenge => {
  const base = scenarios.find((s) => s.id === id)!
  return { ...c, build: (cat) => ({ ...base.build(cat), slo: c.slo }) }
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
