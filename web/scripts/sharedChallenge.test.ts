// Run: node --test web/scripts/sharedChallenge.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import LZString from 'lz-string'
import { edge, pack, toNode, toPacked, type Design } from '../src/design.ts'
import { MAX_NAME, MAX_TASK, packChallenge, shareable, targetsText, unpackChallenge } from '../src/sharedChallenge.ts'
import type { Profile } from '../src/sim.ts'

const catalog = { client: { kind: 'client' }, server: { kind: 'server' }, database: { kind: 'database' } } as any
const design: Design = {
  nodes: [toNode('users', { kind: 'client', label: 'Users' }, 0, 0), toNode('app', { kind: 'server', label: 'App', replicas: 2 }, 200, 0), toNode('db', { kind: 'database', label: 'Orders' }, 400, 0)],
  edges: [edge('users', 'app'), edge('app', 'db')],
  rps: 300,
  slo: { p99Ms: 500, costPerMonth: 1200 },
}
const profile: Profile = { type: 'soak', startRps: 0, peakRps: 800, durationS: 90, outages: [{ node: 'db', atS: 20, forS: 30, slower: 5 }] }
const made = { name: ' Ticket day ', task: 'Tickets go on sale.', design, profile, catchUp: true }
const link = packChallenge(made)

test('a challenge survives its link', () => {
  const c = unpackChallenge(link, catalog)!
  assert.equal(c.name, 'Ticket day')
  assert.equal(c.blurb, 'Tickets go on sale. Targets: p99 latency under 500 ms, cost under $1,200 a month, fewer than 1,000 requests left in queues at the end.')
  assert.deepEqual(c.profile, profile)
  assert.deepEqual(c.slo, design.slo)
  assert.equal(c.catchUp, true)
  assert.equal(c.link, link)
  assert.equal(pack(c.build(catalog)), pack(design))
  assert.equal(c.id, unpackChallenge(link, catalog)!.id) // so that passing it is remembered
  assert.notEqual(c.id, unpackChallenge(packChallenge({ ...made, name: 'Other' }), catalog)!.id)
})

const packed = { t: 'Ticket day', d: toPacked(design), p: profile }
const read = (o: unknown) => unpackChallenge(LZString.compressToEncodedURIComponent(JSON.stringify(o)), catalog)
const withProfile = (p: object) => read({ ...packed, p: { ...profile, ...p } })

test('damaged and hostile links are refused', () => {
  assert.ok(read(packed))
  assert.equal(unpackChallenge('', catalog), null)
  assert.equal(unpackChallenge(link.slice(0, 40), catalog), null)
  assert.equal(unpackChallenge(pack(design), catalog), null) // a design isn't a challenge
  for (const o of [null, 7, [], { ...packed, t: ' ' }, { ...packed, t: 5 }, { ...packed, b: {} }, { ...packed, d: null }, { ...packed, p: null }]) assert.equal(read(o), null, JSON.stringify(o))
  assert.equal(read({ ...packed, d: toPacked({ ...design, slo: undefined }) }), null) // nothing to aim for
  assert.equal(read({ ...packed, d: { ...packed.d, o: { p99Ms: 'fast' } } }), null)
})

test('a load test in a link keeps to the limits of the engine', () => {
  const outage = { node: 'db', atS: 20, forS: 30 }
  const bad = [{ type: 'flood' }, { type: 'toString' }, { peakRps: 2e6 }, { peakRps: '800' }, { startRps: -1 }, { durationS: 0 }, { durationS: 1e9 }, { durationS: null },
    { outages: 'db' }, { outages: Array(11).fill(outage) }, { outages: [null] }, { outages: [{ ...outage, node: 'gone' }] }, { outages: [{ ...outage, node: 'users' }] },
    { outages: [{ ...outage, atS: 90 }] }, { outages: [{ ...outage, forS: 0 }] }, { outages: [{ ...outage, lost: 2 }] }, { outages: [{ ...outage, slower: 0.5 }] },
    { type: 'custom' }, { type: 'custom', points: [[0, 1]] }, { type: 'custom', points: [[5, 1], [5, 2]] }, { type: 'custom', points: [[0, 1], [9, -1]] },
    { type: 'custom', points: Array.from({ length: 5000 }, (_, i) => [i, 1]) }]
  for (const p of bad) assert.equal(withProfile(p), null, JSON.stringify(p).slice(0, 80))
  const extra = withProfile({ hidden: 1, points: [[0, 1], [9, 2]], outages: [{ ...outage, note: 'x' }] })!
  assert.deepEqual(extra.profile, { ...profile, outages: [outage] }) // the API refuses fields that it doesn't know
})

test('long names and texts are cut', () => {
  const c = read({ ...packed, t: 'n'.repeat(500), b: 'b'.repeat(5000) })!
  assert.equal(c.name.length, MAX_NAME)
  assert.ok(c.blurb.length < MAX_TASK + 100)
})

test('recorded traffic is thinned for a link and keeps its peak', () => {
  const points = Array.from({ length: 1440 }, (_, i): [number, number] => [i * 60, i === 700 ? 9000 : 100 + i % 7])
  const p = shareable({ type: 'custom', startRps: 100, peakRps: 9000, durationS: 1439 * 60, points })
  assert.ok(p.points!.length <= 201 && p.points!.length > 150, `${p.points!.length}`)
  assert.equal(Math.max(...p.points!.map(([, rps]) => rps)), 9000)
  assert.deepEqual(unpackChallenge(packChallenge({ ...made, profile: p }), catalog)!.profile, p)
  assert.equal(shareable(profile), profile)
})

test('targets read as people write them', () => {
  assert.equal(targetsText({ errorRate: 0.001 }), 'failures under 0.1%')
  assert.equal(targetsText({ p99Ms: 1500, errorRate: 0.01 }), 'p99 latency under 1,500 ms, failures under 1%')
})
