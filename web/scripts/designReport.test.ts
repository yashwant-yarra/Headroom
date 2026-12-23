// Run: node --test web/scripts/designReport.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { edge, toNode, type Design } from '../src/design.ts'
import { designReport, type ReportInput } from '../src/designReport.ts'
import type { Report } from '../src/sim.ts'
import { trafficText } from '../src/traffic.ts'

const catalog = { client: { kind: 'client', label: 'Users' }, server: { kind: 'server', label: 'App Server' }, database: { kind: 'database', label: 'Database' } } as any
const design: Design = {
  nodes: [
    toNode('users', { kind: 'client', label: 'Shoppers' }, 0, 0),
    toNode('app', { kind: 'server', label: 'Shop', replicas: 2, maxReplicas: 6, capacity: 300, latencyMs: 20, retries: 1 }, 200, 0),
    toNode('db', { kind: 'database', label: 'Orders', shards: 2, readReplicas: 1, capacity: 500, latencyMs: 15, pricePerMonth: 90 }, 400, 0),
    toNode('box', { kind: 'group', label: 'Region' }, 0, 0),
  ],
  edges: [edge('users', 'app'), { ...edge('app', 'db'), data: { latencyMs: 40 } }],
  rps: 250,
}
const sample = (t: number, rps: number, errorRate: number, p99Ms: number) => ({ t, rps, errorRate, p99Ms, throughput: rps * (1 - errorRate), latencyMs: p99Ms / 3 })
const report: Report = {
  profile: { type: 'ramp', startRps: 0, peakRps: 1900, durationS: 60, outages: [{ node: 'db', atS: 20, forS: 10 }] },
  series: [sample(0, 0, 0, 40), sample(30, 950, 0.2, 700), sample(60, 1900, 0.004, 90)],
  peakUtil: { app: 0.8, db: 1.2 }, firstSaturated: 'db', saturatedAtRps: 800, breakingRps: 900, breakingAtS: 28, maxErrorRate: 0.2,
  peakLatencyMs: 230, peakP99Ms: 700, peakReplicas: { app: 5 }, finalLatencyMs: 30, finalThroughput: 1890, lostQueued: 0.03, leftInQueues: 1,
  slowest: { atS: 30, rps: 950, latencyMs: 230, nodes: { app: { workMs: 20 }, db: { workMs: 15, waitMs: 155 } }, networkMs: 40 },
}
const input: ReportInput = { title: 'Shop', date: '23 December 2026', design, catalog, usageOf: () => undefined, link: 'https://headroom.test/system-design#d=abc' }
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

test('a report says what was tested and what came out', () => {
  const t = text(designReport({ ...input, test: report, checks: [{ label: 'p99 latency', target: 'under 500 ms', actual: '700 ms', pass: false }, { label: 'Cost', target: 'under $900/mo', actual: '$500/mo', pass: true }] }))
  for (const want of ['Shop System design report, 23 December 2026', 'misses 1 of 2 targets', '✗ Missed', '✓ Met', 'Traffic goes from 0 to 1,900 req/s over 1 min', 'Orders is down from 20 s to 30 s',
    'Orders is the first to reach full capacity, at 800 req/s', 'More than 1% of requests start to fail 28 s in, at 900 req/s', '3% of queued work failed', '1 request still waited',
    '2 to 6 replicas, 5 at most in the test', '1 replica, 1 read replica, on each of 2 shards', '300 req/s each, 20 ms, 1 retry', '$360 your own price', 'Shoppers → Shop', 'Shop → Orders, 40 ms away', '120%']) assert.ok(t.includes(want), `${want}\n${t}`)
  assert.ok(!t.includes('Region')) // a box is no component
  assert.ok(!/undefined|NaN|null/.test(designReport({ ...input, test: report })))
})

test('without a load test the report says so', () => {
  const html = designReport(input)
  assert.match(text(html), /no load test since it last changed/)
  assert.match(text(html), /a month, at 250 req\/s/)
  assert.ok(!/undefined|NaN|<svg/.test(html))
})

test('names from a shared design stay text', () => {
  const evil = `"><img src=x onerror=alert(1)></title><script>alert('x')</script>`
  const nodes = design.nodes.map((node) => ({ ...node, data: { ...node.data, label: evil } }))
  const html = designReport({
    ...input, title: evil, date: evil, link: `javascript:${evil}`, image: `data:image/png;base64,AAAA" onload="${evil}`, test: report,
    design: { ...design, nodes, requestTypes: [{ id: 'r', label: evil, weight: 1 }] }, checks: [{ label: 'Cost', target: evil, actual: evil, pass: true }],
  })
  assert.ok(!/<script|<img src=x|" onload="/.test(html))
  assert.equal(html.match(/<title>/g)!.length, 1)
  assert.match(html, /default-src 'none'/)
})

test('only a picture is embedded', () => {
  assert.match(designReport({ ...input, image: 'data:image/png;base64,AAAA' }), /<img src="data:image\/png;base64,AAAA"/)
  assert.ok(!designReport({ ...input, image: 'https://elsewhere.test/pixel.png' }).includes('elsewhere'))
})

test('traffic reads as a sentence', () => {
  const p = { startRps: 200, peakRps: 4000, durationS: 86400 }
  assert.equal(trafficText({ ...p, type: 'day' }), 'follows a day of 24 h, from 200 req/s at its quietest to 4,000 at its busiest')
  assert.equal(trafficText({ ...p, type: 'soak', durationS: 90 }), 'stays at 4,000 req/s for 1 min 30 s')
})
