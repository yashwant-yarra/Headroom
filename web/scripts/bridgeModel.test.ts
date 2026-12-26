import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bridge } from '../src/bridgeModel.ts'

const load = (rps: number, servers: number) => Object.fromEntries(bridge(rps, servers).bays.map((b) => [b.kind, b.util]))

test('nothing fails while every component has headroom', () => {
  const { failing, served, first } = bridge(750, 3)
  assert.equal(failing, 0)
  assert.equal(served, 750)
  assert.deepEqual([first.kind, first.fullAt], ['server', 900])
})

test('full app servers shed load before it reaches the database', () => {
  const { served, failing } = bridge(1800, 3)
  assert.equal(served, 900)
  assert.equal(failing, 0.5)
  assert.equal(load(1800, 3).server, 2)
  assert.equal(load(1800, 3).database, 0.36)
})

test('with enough app servers the database fills first', () => {
  const { first, served } = bridge(3000, 12)
  assert.deepEqual([first.kind, first.fullAt], ['database', 2500])
  assert.equal(load(3000, 12).database, 1.2)
  assert.equal(served, 2900) // the cache still answers its 80%
})
