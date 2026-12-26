// Run: node --test web/scripts/design.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyChanges, bypass, edge, exportJSON, freeSpot, importJSON, pack, toGraph, toNode, unpack } from '../src/design.ts'

const catalog = { client: { kind: 'client' }, server: { kind: 'server' } } as any
const design = {
  nodes: [toNode('u', { kind: 'client', label: 'Users' }, 0, 0), toNode('app', { kind: 'server', capacity: 300, retries: 2, degraded: 1 }, 200, 0)],
  edges: [edge('u', 'app', 'bottom')],
  rps: 150,
}

test('a JSON export imports back to the same design as its share link', () => {
  const imported = importJSON(exportJSON(design), catalog)
  assert.ok(imported)
  assert.equal(pack(imported), pack(design))
  assert.deepEqual(unpack(pack(design), catalog), imported)
})

test('import rejects files that are not Headroom designs', () => {
  assert.equal(importJSON('not json', catalog), null)
  assert.equal(importJSON('{"n":[],"e":[],"r":1}', catalog), null) // no marker
  const bad = JSON.parse(exportJSON(design))
  bad.e.push(['u', 'ghost'])
  assert.equal(importJSON(JSON.stringify(bad), catalog), null)
})

test('edge latency and load-test targets survive a share link', () => {
  const withExtras = { ...design, edges: [{ ...edge('u', 'app'), data: { latencyMs: 80 } }], slo: { p99Ms: 300, errorRate: 0.01 } }
  const back = unpack(pack(withExtras), catalog)
  assert.ok(back)
  assert.deepEqual(back.slo, { p99Ms: 300, errorRate: 0.01 })
  assert.equal(back.edges[0].data?.latencyMs, 80)
  assert.deepEqual(toGraph(back.nodes, back.edges).edges, [{ from: 'u', to: 'app', latencyMs: 80 }])
})

test('links with bad targets or latency are rejected', () => {
  const p = JSON.parse(exportJSON(design))
  assert.equal(importJSON(JSON.stringify({ ...p, o: { p99Ms: -1 } }), catalog), null)
  assert.equal(importJSON(JSON.stringify({ ...p, o: { surprise: 1 } }), catalog), null)
  assert.equal(importJSON(JSON.stringify({ ...p, l: [{ from: 'u', to: 'app', ms: 1e9 }] }), catalog), null)
})

test('links with a wrongly typed field are rejected before they reach the canvas', () => {
  const withField = (field: string, value: unknown) => {
    const p = JSON.parse(exportJSON(design))
    p.n[1][1][field] = value
    return importJSON(JSON.stringify(p), catalog)
  }
  for (const [field, value] of [['service', 5], ['label', {}], ['capacity', '300'], ['replicas', {}], ['degraded', [1]], ['width', true]] as const) {
    assert.equal(withField(field, value), null, field)
  }
  assert.ok(withField('service', 'aws.ec2'))
  assert.ok(withField('capacity', null)) // how JSON stores NaN: an old autosave must still open
  assert.ok(withField('somethingNewer', { a: 1 })) // unknown fields are ignored
})

test('a limit on requests at once survives a share link and AI changes round it', () => {
  const change = (value: number) => applyChanges(design.nodes, design.edges, [{ op: 'set_param', nodeId: 'app', field: 'maxConcurrent', value, kind: '', label: '', from: '', to: '' }], catalog)
  const { nodes, edges, skipped } = change(199.6)
  assert.equal(skipped, 0)
  const back = unpack(pack({ nodes, edges, rps: 150 }), catalog)
  assert.equal(back?.nodes[1].data.maxConcurrent, 200)
  assert.equal(toGraph(back!.nodes, back!.edges).nodes[1].maxConcurrent, 200)
  assert.equal(change(2e6).skipped, 1)
})

test('deleting a component keeps the latency of the connections it joined', () => {
  const link = (from: string, to: string, latencyMs?: number) => ({ ...edge(from, to), ...(latencyMs ? { data: { latencyMs } } : {}) })
  const without = (edges: ReturnType<typeof link>[], ...ids: string[]) =>
    ids.reduce((left, id) => bypass(left, id, []).edges, edges).map((e) => [e.source, e.target, e.data?.latencyMs])

  assert.deepEqual(without([link('app', 'cache', 80), link('cache', 'db')], 'cache'), [['app', 'db', 80]])
  assert.deepEqual(without([link('app', 'cache'), link('cache', 'db', 80)], 'cache'), [['app', 'db', 80]])
  assert.deepEqual(without([link('u', 'lb', 10), link('lb', 'app', 5), link('app', 'db', 80)], 'lb', 'app'), [['u', 'db', 95]])
  assert.deepEqual(without([link('app', 'cache'), link('cache', 'db')], 'cache'), [['app', 'db', undefined]])
  // A connection that was already there keeps its own latency.
  assert.deepEqual(without([link('app', 'db', 7), link('app', 'cache', 80), link('cache', 'db', 80)], 'cache'), [['app', 'db', 7]])
  // The total stays within what a share link accepts.
  assert.deepEqual(without([link('a', 'b', 9000), link('b', 'c', 9000)], 'b'), [['a', 'c', 10000]])
})

test('a new component takes the nearest place that covers nothing', () => {
  assert.deepEqual(freeSpot({ x: 0, y: 0 }, []), { x: 0, y: 0 })
  const taken = [{ x: 0, y: 0 }, { x: 0, y: 140 }, { x: 240, y: 0 }, { x: -240, y: 0 }]
  const spot = freeSpot({ x: 0, y: 0 }, taken)
  assert.ok(taken.every((t) => Math.abs(t.x - spot.x) >= 188 || Math.abs(t.y - spot.y) >= 84))
  assert.ok(Math.hypot(spot.x, spot.y) < 260)
})
