// Run: node --test web/scripts/outages.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { outageText, sameOutages, troubleOf } from '../src/outages.ts'

const down = { node: 'db', atS: 20, forS: 10 }

test('an outage says what it does', () => {
  assert.equal(outageText(down, 'Database'), 'Database is down from 20 s to 30 s')
  assert.equal(outageText({ ...down, slower: 5 }, 'Database'), 'Database is 5× slower from 20 s to 30 s')
  assert.equal(outageText({ ...down, lost: 0.25 }, 'Database'), 'Database loses 25% of its capacity from 20 s to 30 s')
  assert.equal(outageText({ ...down, lost: 0.25, slower: 2 }, 'Database'), 'Database is 2× slower and loses 25% of its capacity from 20 s to 30 s')
})

test('trouble reads the way the engine does', () => {
  assert.equal(troubleOf(down), 'down')
  assert.equal(troubleOf({ ...down, slower: 1 }), 'down') // 1 changes nothing, so the engine takes it as unset
  assert.equal(troubleOf({ ...down, slower: 3, lost: 0.5 }), 'slower')
})

test('a challenge counts only with its own failures', () => {
  assert.ok(sameOutages())
  assert.ok(sameOutages([down], [{ ...down, lost: 0 }]))
  assert.ok(!sameOutages([down], []))
  assert.ok(!sameOutages([down], [{ ...down, slower: 2 }]))
  assert.ok(!sameOutages([down, { ...down, atS: 40 }], [{ ...down, atS: 40 }, down]))
})
