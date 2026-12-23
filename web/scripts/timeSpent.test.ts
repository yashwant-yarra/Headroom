// Run: node --test web/scripts/timeSpent.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { shareText, timeRows } from '../src/timeSpent.ts'

const name = (id: string) => id.toUpperCase()

test('the longest part comes first, network included', () => {
  const rows = timeRows({ nodes: { app: { workMs: 10, waitMs: 5 }, db: { workMs: 20, waitMs: 40 } }, networkMs: 25 }, name)
  assert.deepEqual(rows.map((r) => [r.name, r.ms, r.share]), [['DB', 60, 0.6], ['Network', 25, 0.25], ['APP', 15, 0.15]])
  assert.equal(rows[1].id, undefined)
})

test('what does not fit is added up', () => {
  const nodes = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`n${i}`, { workMs: 9 - i, waitMs: 1 }]))
  const rows = timeRows({ nodes }, name, 4)
  assert.equal(rows.length, 4)
  assert.equal(rows[3].name, '6 others')
  assert.ok(Math.abs(rows.reduce((sum, r) => sum + r.share, 0) - 1) < 1e-9)
})

test('no traffic, no rows', () => assert.deepEqual(timeRows({ nodes: {} }, name), []))

test('small shares still show', () => assert.deepEqual([0, 0.004, 0.256, 1].map(shareText), ['0%', '<1%', '26%', '100%']))
