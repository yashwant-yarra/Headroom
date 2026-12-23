// Run: node --test web/scripts/cheapest.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { layouts, optionOf, settingText, sized, withCache, type Layout } from '../src/cheapest.ts'
import { edge, pack, toNode, unpack } from '../src/design.ts'
import type { Catalog, EngineKind } from '../src/sim'

const kinds: EngineKind[] = ['client', 'loadbalancer', 'server', 'cache', 'database', 'queue', 'cdn', 'gateway', 'ratelimiter', 'search', 'storage', 'external', 'pubsub']
const catalog = Object.fromEntries(kinds.map((kind) => [kind, { kind, label: kind, capacity: 100, ...(kind === 'cache' ? { hitRate: 0.8 } : {}) }])) as Catalog
const n = (id: string, kind: EngineKind, x = 0, y = 0) => toNode(id, { ...catalog[kind] }, x, y)

const shop: Layout = {
  nodes: [n('u', 'client'), n('a', 'server', 100, 0), n('b', 'server', 100, 200), n('db', 'database', 300, 100)],
  edges: [edge('u', 'a'), edge('u', 'b'), { ...edge('a', 'db'), data: { latencyMs: 5 } }, edge('b', 'db')],
  requestTypes: [{ id: 'r', label: 'Read', weight: 1, routes: [{ from: 'a', to: 'db' }] }],
}

test('a cache is shared by everything that calls the database', () => {
  const next = withCache(shop, 'db', catalog)
  assert.deepEqual(next.edges.map((e) => `${e.source}>${e.target}:${e.data?.latencyMs ?? 0}`), ['u>a:0', 'u>b:0', 'a>cache:5', 'b>cache:0', 'cache>db:0'])
  assert.deepEqual(next.requestTypes[0].routes, [{ from: 'a', to: 'cache' }])
  assert.deepEqual(next.nodes.at(-1)!.position, { x: 200, y: 210 })
  assert.equal(withCache({ ...shop, nodes: [...shop.nodes, n('cache', 'server')] }, 'db', catalog).nodes.at(-1)!.id, 'cache-2')
  // The result is a design that share links accept.
  assert.ok(unpack(pack({ ...next, rps: 1 }), catalog))
})

test('caches are tried only where they can help', () => {
  assert.equal(layouts(shop, catalog).length, 2)
  assert.equal(layouts(withCache(shop, 'db', catalog), catalog).length, 1) // has one
  assert.equal(layouts({ ...shop, requestTypes: [{ id: 'w', label: 'Write', weight: 1, writes: true }] }, catalog).length, 1)
  const many: Layout = { nodes: [...shop.nodes], edges: [...shop.edges], requestTypes: [] }
  for (let i = 0; i < 8; i++) {
    many.nodes.push(n(`db${i}`, 'database'))
    many.edges.push(edge('a', `db${i}`))
  }
  const options = layouts(many, catalog)
  assert.equal(options.length, 6)
  assert.equal(options.at(-1)!.nodes.filter((x) => x.data.kind === 'cache').length, 9)
})

test('settings are applied and described', () => {
  const settings = [{ node: 'a', field: 'replicas', value: 5 }, { node: 'db', field: 'shards', value: 3 }, { node: 'db', field: 'readReplicas', value: 1 }] as const
  const next = sized(shop, [...settings])
  assert.equal(next.nodes[1].data.replicas, 5)
  assert.equal(next.nodes[3].data.shards, 3)
  assert.equal(next.nodes[2], shop.nodes[2])
  assert.deepEqual(settings.map((s) => settingText(s, shop)), ['server: 5 replicas instead of 1', 'database: split into 3 shards', 'database: 1 read replica'])
  assert.deepEqual(Object.keys(optionOf(next).prices), ['a', 'b', 'db'])
})
