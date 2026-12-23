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
