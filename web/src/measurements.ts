// Imports name their .ts files so `node --test` can run this without a bundler.
import { numberOf, parseRows } from './csv.ts'

// Types mirror engine/fit.go.
export type Measurement = { rps: number; latencyMs?: number; p95Ms?: number; p99Ms?: number; errorRate?: number }
export type FitReport = {
  settings: { node: string; field: 'capacity' | 'latencyMs' | 'maxBacklog'; value: number }[]
  expected: Measurement[]
  latencyOff: number
  capacityLow: number
  capacityHigh?: number
}

const MAX_ROWS = 200
type Column = keyof Measurement
export const columnNames: Record<Column, string> = { rps: 'Traffic', latencyMs: 'Average', p95Ms: 'p95', p99Ms: 'p99', errorRate: 'Failures' }

// Looked for in this order, so "error rate" and "p95 response time" aren't taken for traffic or an average.
const headers: [Column | null, RegExp][] = [
  ['errorRate', /fail|error/],
  ['p99Ms', /p\(?99(?![.\d])|99(th|%)/],
  ['p95Ms', /p\(?95|95(th|%)/],
  [null, /p\(?\d|\d(th|%)|med|min|max|std|dev/], // measured, but nothing here compares with it
  ['latencyMs', /latency|response|duration|avg|average|mean|\bms\b/],
  ['rps', /rps|req|traffic|throughput|load|rate|tps|qps/],
]

// parseMeasurements reads load-test results: a line for each level of traffic, with a header that
// names the columns, or else with traffic, average latency and failures in that order. It
// throws a message for the person who pasted them.
export function parseMeasurements(text: string): Measurement[] {
  let rows = parseRows(text)
  if (!rows.length) throw new Error('Paste your results first, one line for each level of traffic.')
  let columns: (Column | null)[] = ['rps', 'latencyMs', 'errorRate']
  let names: string[] = []
  if (Number.isNaN(numberOf(rows[0].cells[0])) || rows[0].cells.every((c) => Number.isNaN(numberOf(c)))) {
    names = rows[0].cells.map((c) => c.toLowerCase())
    rows = rows.slice(1)
    const taken = new Set<Column>()
    columns = names.map((name) => {
      const column = headers.find(([, looks]) => looks.test(name))?.[0] ?? null
      if (!column || taken.has(column)) return null
      taken.add(column)
      return column
    })
    if (!taken.has('rps')) throw new Error('Name one column "req/s": the traffic for each line.')
    if (!taken.has('latencyMs') && !taken.has('p95Ms') && !taken.has('p99Ms')) throw new Error('Name a column "average ms", "p95 ms" or "p99 ms".')
  }
  if (rows.length < 2) throw new Error('Enter at least two levels of traffic.')
  if (rows.length > MAX_ROWS) throw new Error(`Enter at most ${MAX_ROWS} levels of traffic.`)

  const failures = columns.indexOf('errorRate')
  const failed = rows.map((r) => r.cells[failures] ?? '')
  // 2 can only be a percentage. 0.5 could be either, so it is a share unless something says percent.
  const percent = failures >= 0 && (/%|percent|pct/.test(names[failures] ?? '') || failed.some((c) => c.includes('%') || numberOf(c) > 1))

  return rows.map(({ line, cells }) => {
    const m: Measurement = { rps: 0 }
    columns.forEach((column, i) => {
      if (!column || !cells[i]) return
      const cell = cells[i]
      let v = numberOf(cell)
      if (!(v >= 0)) throw new Error(`Line ${line}: "${cell}" isn't a number.`)
      if (column === 'errorRate') {
        if (percent) v /= 100
        if (v > 1) throw new Error(`Line ${line}: more than 100% can't fail.`)
      } else if (column !== 'rps') {
        v *= milliseconds(cell) ?? milliseconds(names[i] ?? '') ?? 1
      }
      m[column] = v
    })
    if (!(m.rps > 0 && m.rps <= 1e6)) throw new Error(`Line ${line} needs traffic between 0 and 1,000,000 req/s.`)
    return m
  })
}

// milliseconds is how many a time written with this unit stands for.
function milliseconds(text: string): number | undefined {
  if (/(\b|\d)(ms|millis\w*)\b/i.test(text)) return 1
  if (/(\b|\d)([uµ]s|micros\w*)(\b|$)/i.test(text)) return 0.001
  if (/(\b|\d)(s|secs?|seconds?)\b/i.test(text)) return 1000
}
