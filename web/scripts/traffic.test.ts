// Run: node --test web/scripts/traffic.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { numberOf, parseRows } from '../src/csv.ts'
import { timeText } from '../src/time.ts'
import { parseTraffic } from '../src/traffic.ts'

const read = (text: string, per = 1, durationS = 60) => parseTraffic(text, per, durationS)

test('times and rates, with or without a header', () => {
  const want = [[0, 100], [30, 250], [60, 80]]
  assert.deepEqual(read('0,100\n30,250\n60,80').points, want)
  assert.deepEqual(read('seconds\trps\n10\t100\n40\t250\n70\t80\n').points, want) // starts at 0
  assert.deepEqual(read('p99,time,req/s\n9,0,100\n8,30,250\n7,60,80').points, want)
  assert.deepEqual(read('time;rps\n60;80\n0;100\n30;250').points, want) // out of order
  const { low, peak, durationS } = read('0,100\n30,250\n60,80')
  assert.deepEqual([low, peak, durationS], [80, 250, 60])
})

test('only values are spread over the test', () => {
  assert.deepEqual(read('rps\n10\n20\n30', 1, 100).points, [[0, 10], [50, 20], [100, 30]])
})

test('counts per minute become requests per second', () => {
  assert.deepEqual(read('0,"6,000"\n60,12000', 60).points, [[0, 100], [60, 200]])
})

test('clock times, dates, Unix times and hours', () => {
  assert.deepEqual(read('23:00,1\n23:30,2\n00:30,3').points, [[0, 1], [1800, 2], [5400, 3]]) // over midnight
  assert.deepEqual(read('2026-01-01T00:00:00Z,1\n2026-01-01T01:00:00Z,2').points, [[0, 1], [3600, 2]])
  assert.deepEqual(read('1767225600,1\n1767229200,2').points, [[0, 1], [3600, 2]])
  assert.deepEqual(read('1767225600000,1\n1767229200000,2').points, [[0, 1], [3600, 2]])
  assert.deepEqual(read('hour,rps\n0,1\n12,5\n24,1').points, [[0, 1], [43200, 5], [86400, 1]])
})

test('long recordings are thinned without losing their peak', () => {
  const lines = Array.from({ length: 86401 }, (_, i) => `${i},${i === 50001 ? 9000 : 100}`)
  const { points, peak, durationS } = read(lines.join('\n'))
  assert.ok(points.length <= 1440)
  assert.equal(peak, 9000)
  assert.ok(Math.abs(durationS - 86400) <= 60)
  assert.ok(points.every((p, i) => !i || p[0] > points[i - 1][0]))
})

test('points stay in order however close together they are', () => {
  const { points } = read(Array.from({ length: 2000 }, (_, i) => `${i / 1000},${i}`).join('\n'))
  assert.ok(points.every((p, i) => !i || p[0] > points[i - 1][0]))
  assert.equal(points.at(-1)![1], 1999)
})

test('problems name the line', () => {
  assert.throws(() => read(''), /Paste some traffic/)
  assert.throws(() => read('0,100'), /at least two/)
  assert.throws(() => read('0,100\n10,lots'), /Line 2: "lots"/)
  assert.throws(() => read('time,rps\n0,100\n\nsoon,100'), /Line 4: couldn't read "soon"/)
  assert.throws(() => read('0,100\n10,-5'), /Line 2/)
  assert.throws(() => read('0,100\n10,2000000'), /Line 2 is over 1,000,000/)
  assert.throws(() => read('5,1\n5,2'), /at least a second/)
  assert.throws(() => read('hour,rps\n0,1\n48,1'), /covers 48 h/)
})

test('cells', () => {
  assert.deepEqual(parseRows('# note\na;"b;c"\n\n1;2').map((r) => r.cells), [['a', 'b;c'], ['1', '2']])
  assert.deepEqual(['12', '1,200', '35 ms', '2.5%', '.5', '1e3', '', 'x', '12:30'].map(numberOf), [12, 1200, 35, 2.5, 0.5, 1000, NaN, NaN, NaN])
})

test('time in words', () => {
  assert.deepEqual([0.5, 45, 60, 90, 3600, 47100, 86400].map(timeText), ['0.5 s', '45 s', '1 min', '1 min 30 s', '1 h', '13 h 5 min', '24 h'])
})
