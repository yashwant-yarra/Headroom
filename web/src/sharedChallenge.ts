// Challenges people make themselves and share by link.
// Imports name their .ts files so `node --test` can run this without a bundler.
import LZString from 'lz-string'
import type { Challenge } from './challenges'
import { fromPacked, toPacked, type Design, type Packed, type Slo } from './design.ts'
import { MAX_OUTAGES } from './outages.ts'
import type { Catalog, Outage, Profile } from './sim'
import { DAY, thin } from './traffic.ts'

export const MAX_NAME = 80
export const MAX_TASK = 400
const MAX_POINTS = 200 // keeps links short enough for chat apps

// design carries the targets.
type Made = { name: string; task: string; design: Design; profile: Profile; catchUp?: boolean }
type PackedChallenge = { t: string; b?: string; d: Packed; p: Profile; c?: 1 }

export function packChallenge({ name, task, design, profile, catchUp }: Made): string {
  const packed: PackedChallenge = { t: name.trim(), ...(task.trim() ? { b: task.trim() } : {}), d: toPacked(design), p: profile, ...(catchUp ? { c: 1 } : {}) }
  return LZString.compressToEncodedURIComponent(JSON.stringify(packed))
}

// unpackChallenge is the trust boundary for challenge links: anyone can write one.
export function unpackChallenge(s: string, catalog: Catalog): Challenge | null {
  try {
    const p: PackedChallenge = JSON.parse(LZString.decompressFromEncodedURIComponent(s) ?? '')
    const design = fromPacked(p.d, catalog)
    if (!design || typeof p.t !== 'string' || !p.t.trim() || (p.b !== undefined && typeof p.b !== 'string')) return null
    const profile = readProfile(p.p, new Set(design.nodes.filter((n) => n.data.kind !== 'client' && n.data.kind !== 'group').map((n) => n.id)))
    if (!profile || !design.slo || !Object.keys(design.slo).length) return null
    return {
      id: `shared-${hash(s)}`,
      name: p.t.trim().slice(0, MAX_NAME),
      blurb: [p.b?.trim().slice(0, MAX_TASK), `Targets: ${targetsText(design.slo, !!p.c)}.`].filter(Boolean).join(' '),
      build: (cat) => fromPacked(p.d, cat)!,
      profile,
      slo: design.slo,
      ...(p.c ? { catchUp: true } : {}),
      link: s,
    }
  } catch {
    return null
  }
}

// shareable is a load test short enough for a link. Recorded traffic keeps its peaks.
export function shareable(p: Profile): Profile {
  return p.type === 'custom' && p.points ? { ...p, points: thin(p.points, p.durationS, MAX_POINTS) } : p
}

export function targetsText(slo: Slo, catchUp = false): string {
  const n = (v: number, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits })
  return [
    slo.p99Ms !== undefined && `p99 latency under ${n(slo.p99Ms)} ms`,
    slo.errorRate !== undefined && `failures under ${n(slo.errorRate * 100, 2)}%`,
    slo.costPerMonth !== undefined && `cost under $${n(slo.costPerMonth)} a month`,
    catchUp && 'fewer than 1,000 requests left in queues at the end',
  ].filter(Boolean).join(', ')
}

// readProfile copies only what a load test has. The limits are the engine's own (engine/run.go).
function readProfile(p: Profile, components: Set<string>): Profile | null {
  const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && v >= min && v <= max
  if (!['ramp', 'spike', 'soak', 'day', 'custom'].includes(p?.type) || !within(p.startRps, 0, 1e6) || !within(p.peakRps, 0, 1e6) || !within(p.durationS, 1, DAY)) return null
  const profile: Profile = { type: p.type, startRps: p.startRps, peakRps: p.peakRps, durationS: p.durationS }
  if (p.type === 'custom') {
    const { points } = p
    if (!Array.isArray(points) || points.length < 2 || points.length > MAX_POINTS + 1 ||
        !points.every(([t, rps], i) => within(t, 0, DAY) && within(rps, 0, 1e6) && (i === 0 || t > points[i - 1][0]))) return null
    profile.points = points.map(([t, rps]) => [t, rps])
  }
  if (p.outages !== undefined) {
    if (!Array.isArray(p.outages) || p.outages.length > MAX_OUTAGES) return null
    const outages: Outage[] = []
    for (const { node, atS, forS, lost, slower } of p.outages) {
      if (!components.has(node) || !within(atS, 0, DAY) || atS >= p.durationS || !within(forS, 0, DAY) || forS === 0 ||
          (lost !== undefined && !within(lost, 0, 1)) || (slower !== undefined && slower !== 0 && !within(slower, 1, 100))) return null
      outages.push({ node, atS, forS, ...(lost ? { lost } : {}), ...(slower ? { slower } : {}) })
    }
    if (outages.length) profile.outages = outages
  }
  return profile
}

// hash (FNV-1a) names a challenge, so that this browser remembers it was passed.
function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}
