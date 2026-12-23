// Run: node --test web/scripts/cost.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { listPrice, monthlyCost, nodeCost, testedUsage } from '../src/cost.ts'
import { prices } from '../src/prices.ts'
import { serviceById } from '../src/services.ts'

const near = (got: number, want: number) => assert.ok(Math.abs(got - want) <= want * 0.01, `${got}, want ${want}`)
const node = (over: object) => ({ kind: 'server', ...over }) as any

test('every price belongs to a service and says what it is for', () => {
  for (const [id, p] of Object.entries(prices)) {
    assert.ok(serviceById.has(id), `${id} is not in the palette`)
    assert.ok(p.basis && ((p.month ?? 0) > 0 || (p.million ?? 0) > 0), id)
    for (const v of [p.month ?? 1, p.million ?? 1]) assert.ok(Number.isFinite(v) && v > 0 && v < 1e4, `${id}: ${v}`)
  }
})

test('every service but sign-in, which is priced per user, has a price', () => {
  const missing = [...serviceById].filter(([id, s]) => s.kind !== 'group' && s.kind !== 'client' && !Object.hasOwn(prices, id)).map(([id]) => id)
  assert.deepEqual(missing.sort(), ['aws.cognito', 'azure.entra-id', 'gcp.identity-platform'])
})

test('list prices come out as published', () => {
  near(listPrice(node({ service: 'aws.ec2' })).month!, 70.08) // $0.096 an hour
  near(listPrice(node({ service: 'aws.lambda' })).million!, 0.617) // $0.20 and 25,000 GB-seconds
  near(listPrice(node({ service: 'gcp.cloud-run' })).month!, 115.6)
  near(listPrice(node({ service: 'gcp.cloud-sql-postgres' })).month!, 101.2)
  near(listPrice(node({ service: 'azure.sql-database' })).month!, 368.2) // 2 vCores, licence included
  near(listPrice(node({ service: 'azure.functions' })).million!, 0.6) // $0.20 and 25,000 GB-seconds
  assert.equal(listPrice(node({})).month, 70)
  assert.equal(listPrice(node({ service: 'constructor' })).month, 70)
})

test('cost covers replicas, shards and requests', () => {
  assert.equal(nodeCost(node({ kind: 'database', replicas: 2, readReplicas: 1, shards: 4 })), 200 * 3 * 4)
  assert.equal(nodeCost(node({ replicas: 2 }), { replicas: 5 }), 350)
  near(nodeCost(node({ kind: 'queue', service: 'aws.sqs' }), { rps: 100 }), 315) // 263 million messages
  near(nodeCost(node({ pricePerMonth: 0, pricePerMillion: 2, replicas: 3 }), { rps: 1e6 / (730 * 3600) }), 2) // prices people set win, 0 too
  assert.equal(nodeCost(node({ kind: 'group' })), 0)
  assert.equal(nodeCost(node({ kind: 'client' }), { rps: 1000 }), 0)
})

test('a short test is priced at its peak and a day at its average', () => {
  const report = (type: string) => ({ profile: { type }, peakReplicas: { app: 10 }, meanReplicas: { app: 4 }, meanIn: { app: 50 } }) as any
  const nodes = [{ ...node({ maxReplicas: 10 }), id: 'app' }]
  assert.equal(monthlyCost(nodes, testedUsage(report('ramp'))), 700)
  assert.equal(monthlyCost(nodes, testedUsage(report('day'))), 280)
})
