// Run: node --test web/scripts/challengeRules.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { challengeIssue } from '../src/challengeRules.ts'
import { edge, toNode } from '../src/design.ts'

const catalog = {
  client: { kind: 'client', label: 'Users' },
  server: { kind: 'server', label: 'App Server', capacity: 300, latencyMs: 20 },
  cache: { kind: 'cache', label: 'Cache', capacity: 10000, latencyMs: 2, hitRate: 0.8 },
  database: { kind: 'database', label: 'Database', capacity: 500, latencyMs: 15 },
  queue: { kind: 'queue', label: 'Queue', capacity: 200, latencyMs: 5 },
} as any
const make = (id: string, kind: string, over = {}) => toNode(id, { ...catalog[kind], ...over }, 0, 0)
const start = {
  nodes: [make('users', 'client'), make('app', 'server'), make('db', 'database', { capacity: 420 })],
  edges: [edge('users', 'app'), edge('app', 'db')],
  rps: 200,
}
const issue = (nodes = start.nodes, edges = start.edges) => challengeIssue({ nodes, edges }, start, catalog)
const withApp = (over: object) => issue([start.nodes[0], make('app', 'server', over), start.nodes[2]])

test('the opening design and ordinary fixes are allowed', () => {
  assert.equal(issue(), null)
  assert.equal(withApp({ replicas: 8, maxReplicas: 20, maxBacklog: 5000, latencyMs: 40, capacity: 100 }), null)
  assert.equal(issue([...start.nodes, make('cache', 'cache'), make('queue', 'queue', { capacity: 900 })],
    [edge('users', 'app'), edge('app', 'cache'), edge('cache', 'db')]), null)
})

test('users have to reach a database', () => {
  assert.match(issue(start.nodes.slice(1), [edge('app', 'db')])!, /Add a Users component/)
  assert.match(issue(start.nodes, [edge('app', 'db')])!, /Connect Users/)
  assert.match(issue([...start.nodes, make('idle', 'client', { label: 'Idle users' })])!, /Connect Idle users/) // would soak up half the traffic
})

test('standard figures cannot be improved for free', () => {
  assert.match(withApp({ capacity: 301 })!, /App Server back to 300 req\/s/)
  assert.match(withApp({ latencyMs: 1 })!, /App Server back to 20 ms/)
  assert.match(issue([...start.nodes, make('cache', 'cache', { hitRate: 1 })])!, /Cache back to a hit rate of 80%/)
})

test('cloud services keep their own standard figures', () => {
  assert.equal(withApp({ service: 'aws.lambda', capacity: 1000, latencyMs: 50 }), null)
  assert.match(withApp({ service: 'aws.lambda', capacity: 1001, latencyMs: 50 })!, /1,000 req\/s/)
})

test('a busy shard stays busy', () => {
  const split = (over: object) => make('db', 'database', { shards: 4, ...over })
  const hot = { ...start, nodes: [start.nodes[0], start.nodes[1], split({ hotShare: 0.5 })] }
  const check = (db: object) => challengeIssue({ nodes: [start.nodes[0], start.nodes[1], split(db)], edges: start.edges }, hot, catalog)
  assert.equal(check({ hotShare: 0.5, shards: 8, replicas: 3 }), null)
  assert.match(check({ hotShare: 0.2 })!, /back to 50% of requests on the busiest shard/)
  assert.match(check({})!, /busiest shard/)
  assert.equal(check({ shards: 1 }), null) // not split at all
  assert.equal(issue([start.nodes[0], start.nodes[1], split({})]), null) // nothing was busy to begin with
})

test('prices cannot be lowered', () => {
  assert.match(withApp({ pricePerMonth: 1 })!, /Clear the price you set on App Server/)
  assert.match(withApp({ service: 'aws.lambda', pricePerMillion: 0 })!, /list prices/)
  assert.equal(withApp({ pricePerMonth: 90 }), null)
})

test('what is going to fail has to stay in use', () => {
  const outages = [{ node: 'app', atS: 5, forS: 10 }]
  assert.equal(challengeIssue(start, start, catalog, outages), null)
  const around = { nodes: [...start.nodes, make('other', 'server')], edges: [edge('users', 'other'), edge('other', 'db')] }
  assert.match(challengeIssue(around, start, catalog, outages)!, /Keep App Server in use/)
  assert.equal(challengeIssue(around, start, catalog), null)
})

test('users keep asking for the same things', () => {
  const type = (id: string, weight: number, over = {}) => ({ id, label: id, weight, ...over })
  const shop = { ...start, requestTypes: [type('browse', 3), type('order', 1, { writes: true, queueableShare: 0.5 })] }
  const mixed = (requestTypes?: any[]) => challengeIssue({ ...start, requestTypes }, shop, catalog)
  assert.equal(mixed(shop.requestTypes), null)
  assert.equal(mixed([type('order', 2, { writes: true, queueableShare: 0.5 }), type('browse', 6)]), null) // the same shares
  assert.equal(mixed([type('a', 1), type('b', 2), type('order', 1, { writes: true, queueableShare: 0.5 })]), null) // split to route them apart
  assert.match(mixed([type('browse', 1), type('order', 0, { writes: true })])!, /request types back/)
  assert.match(mixed([type('browse', 3), type('order', 1, { writes: true, queueableShare: 1 })])!, /request types back/)
  assert.match(mixed()!, /request types back/)
  assert.equal(challengeIssue({ ...start, requestTypes: [type('read', 1)] }, start, catalog), null)
})

test('a design without a database keeps doing its job', () => {
  const site = { ...start, nodes: [start.nodes[0], start.nodes[1], make('mail', 'server', { label: 'Mail' })], edges: [edge('users', 'app'), edge('app', 'mail')] }
  assert.equal(challengeIssue(site, site, catalog), null)
  assert.match(challengeIssue({ ...site, edges: [edge('users', 'app')] }, site, catalog)!, /Connect Users through to Mail/)
})

test('a price the challenge starts with is allowed', () => {
  const cheap = { ...start, nodes: start.nodes.map((n) => n.id === 'app' ? make('app', 'server', { pricePerMonth: 1 }) : n) }
  assert.equal(challengeIssue(cheap, cheap, catalog), null)
  assert.match(challengeIssue(cheap, start, catalog)!, /Clear the price/)
})
