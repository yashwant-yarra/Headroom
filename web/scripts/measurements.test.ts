// Run: node --test web/scripts/measurements.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMeasurements } from '../src/measurements.ts'

test('columns are found by name', () => {
  assert.deepEqual(parseMeasurements('Req/s, Average ms, p99 ms, Failures %\n100,42,180,0\n400,890,"2,100",18'),
    [{ rps: 100, latencyMs: 42, p99Ms: 180, errorRate: 0 }, { rps: 400, latencyMs: 890, p99Ms: 2100, errorRate: 0.18 }])
  // k6 style: p(90), med, min and max have nothing to compare with
  assert.deepEqual(parseMeasurements('http_reqs/s\tavg\tmin\tmed\tmax\tp(90)\tp(95)\terror rate\n50\t10ms\t1ms\t9ms\t2s\t15ms\t20ms\t0.01\n90\t1.2s\t1ms\t9ms\t2s\t15ms\t2s\t0.5'),
    [{ rps: 50, latencyMs: 10, p95Ms: 20, errorRate: 0.01 }, { rps: 90, latencyMs: 1200, p95Ms: 2000, errorRate: 0.5 }])
  assert.deepEqual(parseMeasurements('response time (s);throughput\n0.05;10\n0.2;20'), [{ rps: 10, latencyMs: 50 }, { rps: 20, latencyMs: 200 }])
  assert.deepEqual(parseMeasurements('rps,99th percentile latency\n10,50\n20,60'), [{ rps: 10, p99Ms: 50 }, { rps: 20, p99Ms: 60 }])
})

test('without names, columns are traffic, average and failures', () => {
  assert.deepEqual(parseMeasurements('100,40\n200,45,'), [{ rps: 100, latencyMs: 40 }, { rps: 200, latencyMs: 45 }])
  assert.deepEqual(parseMeasurements('100,40,0\n200,45,2'), [{ rps: 100, latencyMs: 40, errorRate: 0 }, { rps: 200, latencyMs: 45, errorRate: 0.02 }])
  assert.deepEqual(parseMeasurements('100,40,0.5%\n200,45,1%').map((m) => m.errorRate), [0.005, 0.01])
  assert.deepEqual(parseMeasurements('100,40,0.5\n200,45,1').map((m) => m.errorRate), [0.5, 1])
})

test('mistakes are explained', () => {
  const says = (text: string, message: RegExp) => assert.throws(() => parseMeasurements(text), message)
  says('', /Paste your results/)
  says('rps,avg\n10,20', /at least two/)
  says('time,avg\n1,2\n3,4', /"req\/s"/)
  says('rps,errors\n1,2\n3,4', /"average ms"/)
  says('rps,avg\n10,fast\n20,5', /Line 2: "fast"/)
  says('rps,avg\n0,5\n20,5', /Line 2 needs traffic/)
  says('rps,avg,errors\n10,5,120\n20,5,1', /100%/)
  says(`rps,avg\n${'10,5\n'.repeat(201)}`, /at most 200/)
})
