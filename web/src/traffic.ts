// Imports name their .ts files so `node --test` can run this without a bundler.
import { numberOf, parseRows } from './csv.ts'
import type { Profile } from './sim'
import { timeText } from './time.ts'

export const DAY = 24 * 3600
const MAX_POINTS = 1440 // a day, minute by minute
const MAX_RPS = 1e6

export type Traffic = { points: [number, number][]; low: number; peak: number; durationS: number }

// trafficText says what the traffic of a load test does, to follow the word "Traffic".
export function trafficText({ type, startRps, peakRps, durationS }: Profile): string {
  const [from, to] = [startRps, peakRps].map((v) => v.toLocaleString('en-US', { maximumFractionDigits: 0 }))
  const time = timeText(durationS)
  switch (type) {
    case 'ramp': return `goes from ${from} to ${to} req/s over ${time}`
    case 'spike': return `jumps from ${from} to ${to} req/s and drops back, in ${time}`
    case 'soak': return `stays at ${to} req/s for ${time}`
    case 'day': return `follows a day of ${time}, from ${from} req/s at its quietest to ${to} at its busiest`
    case 'custom': return `replays a recording of ${time}, with ${from} to ${to} req/s`
  }
}

// parseTraffic reads recorded traffic: a time and a value on each line, or only values, which are then
// spread evenly over durationS. per is how many seconds each value counts requests for (60 for
// requests per minute). It throws a message for the person who pasted it.
export function parseTraffic(text: string, per: number, durationS: number): Traffic {
  let rows = parseRows(text)
  if (!rows.length) throw new Error('Paste some traffic first, one line for each moment.')
  let time = rows[0].cells.length > 1 ? 0 : -1
  let value = time + 1
  let scale = 1
  if (Number.isNaN(numberOf(rows[0].cells[value]))) { // a header
    const names = rows[0].cells.map((c) => c.toLowerCase())
    rows = rows.slice(1)
    if (names.length > 1) {
      time = Math.max(0, names.findIndex((n) => /time|date|hour|minute|second/.test(n)))
      const others = names.map((_, i) => i).filter((i) => i !== time)
      value = others.find((i) => /rps|req|rate|hits|count|traffic|sum/.test(names[i])) ?? others[0]
      scale = /hour/.test(names[time]) ? 3600 : /minute/.test(names[time]) ? 60 : 1
    }
  }
  rows = rows.filter((r) => r.cells[value])
  if (rows.length < 2) throw new Error('Traffic needs at least two lines.')

  let clock = 0 // days passed, for times without a date
  let before = -Infinity
  const points = rows.map(({ line, cells }, i): [number, number] => {
    const rps = numberOf(cells[value]) / per
    if (!(rps >= 0)) throw new Error(`Line ${line}: "${cells[value]}" isn't a number of requests.`)
    if (rps > MAX_RPS) throw new Error(`Line ${line} is over ${MAX_RPS.toLocaleString('en-US')} requests per second, the most Headroom simulates.`)
    if (time < 0) return [i / (rows.length - 1) * durationS, rps]
    let t = secondsOf(cells[time]) * (/^[\d.]+$/.test(cells[time]) ? scale : 1)
    if (Number.isNaN(t)) throw new Error(`Line ${line}: couldn't read "${cells[time]}" as a time.`)
    if (/^\d{1,2}:/.test(cells[time])) {
      if (t + clock * DAY < before - DAY / 2) clock++ // past midnight
      t += clock * DAY
    }
    before = t
    return [t, rps]
  }).sort((a, b) => a[0] - b[0])

  const start = points[0][0]
  const span = points[points.length - 1][0] - start
  if (span < 1) throw new Error('Traffic needs to cover at least a second.')
  if (span > DAY + 60) throw new Error(`Headroom simulates up to 24 h, and this covers ${timeText(span)}. Keep the busiest day.`)
  return summary(thin(points.map(([t, rps]) => [Math.min(t - start, DAY), rps]), Math.min(span, DAY)))
}

// secondsOf reads seconds, a Unix time, a clock time (14:30) or a date.
function secondsOf(cell: string): number {
  if (/^[\d.]+$/.test(cell)) {
    const n = Number(cell)
    return n > 1e11 ? n / 1000 : n
  }
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(cell)
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0)
  return Date.parse(cell) / 1000
}

// thin keeps one point for each moment and at most `most` in all, give or take one. It keeps the busiest of those it
// merges, so short peaks survive.
export function thin(points: [number, number][], span: number, most = MAX_POINTS): [number, number][] {
  const slot = points.length > most ? Math.max(0.1, span / (most - 1)) : 0.1 // the engine's own step
  const kept = new Map<number, [number, number]>()
  for (const p of points) {
    const key = Math.round(p[0] / slot)
    const other = kept.get(key)
    if (!other || p[1] > other[1]) kept.set(key, p)
  }
  return [...kept.values()].map(([t, rps]) => [+t.toFixed(1), +rps.toFixed(2)])
}

function summary(points: [number, number][]): Traffic {
  const rates = points.map((p) => p[1])
  return { points, low: Math.min(...rates), peak: Math.max(...rates), durationS: Math.max(1, points[points.length - 1][0]) }
}
