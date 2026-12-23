// Imports name their .ts files so `node --test` can run this without a bundler.
import { listPrice, monthlyCost, nodeCost, type Usage } from './cost.ts'
import { latencyOf, toGraph, type Design } from './design.ts'
import { fmt, ms } from './format.ts'
import { outageText } from './outages.ts'
import { serviceById } from './services.ts'
import type { Catalog, NodeParams, Report } from './sim'
import type { SloCheck } from './slo'
import { timeText } from './time.ts'
import { shareText, timeRows } from './timeSpent.ts'
import { trafficText } from './traffic.ts'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const n = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 1 })
const usd = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`
const pct = (v: number) => shareText(v)
const count = (v: number, name: string) => `${n(v)} ${name}${v === 1 ? '' : 's'}`

export type ReportInput = {
  title: string
  date: string
  design: Design
  catalog: Catalog
  image?: string // a PNG data URL
  test?: Report // of this very design
  checks?: SloCheck[] | null
  usageOf: (id: string) => Usage | undefined // what costs are based on
  link: string
}

// designReport writes a design and its latest load test up as one HTML page that needs nothing else
// and prints well. Names in a design can come from anyone's link, so everything is escaped.
export function designReport({ title, date, design, catalog, image, test, checks, usageOf, link }: ReportInput): string {
  const nodes = design.nodes.filter((node) => node.data.kind !== 'group')
  const labelOf = (id: string) => nodes.find((node) => node.id === id)?.data.label || id
  const cost = monthlyCost(toGraph(design.nodes, design.edges).nodes, usageOf)
  const missed = checks?.filter((c) => !c.pass).length ?? 0
  const types = design.requestTypes?.filter((t) => t.weight > 0) ?? []
  const weight = types.reduce((sum, t) => sum + t.weight, 0)

  const tiles: [string, string][] = [
    ...(test ? [
      ['Busiest traffic', `${n(Math.max(...test.series.map((s) => s.rps)))} req/s`], ['Worst p99 latency', ms(test.peakP99Ms)], ['Worst failure rate', pct(test.maxErrorRate)],
    ] as [string, string][] : []),
    ['Cost a month', usd(cost)],
  ]
  const priced = nodes.filter((node) => node.data.kind !== 'client')
  const component = ({ id, data }: Design['nodes'][number]) => {
    const what = (data.service && serviceById.get(data.service)?.label) || (data.kind !== 'group' && catalog[data.kind]?.label) || data.kind
    const own = data.pricePerMonth !== undefined || data.pricePerMillion !== undefined
    return [
      esc(data.label || id), esc(what), esc(sizeText(data, test?.peakReplicas?.[id])), esc(settingsText(data)),
      ...(test ? [test.peakUtil[id] === undefined ? '' : pct(test.peakUtil[id])] : []),
      `${usd(nodeCost(data, usageOf(id)))}<small>${esc(own ? 'your own price' : listPrice(data).basis)}</small>`,
    ]
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>${css}</style>
</head>
<body>
<header>
<h1>${esc(title)}</h1>
<p class="quiet">System design report, ${esc(date)}</p>
</header>
<dl class="tiles">${tiles.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
${image?.startsWith('data:image/png;base64,') ? `<figure class="picture"><img src="${esc(image)}" alt="The components of the design and how they connect"><figcaption>The figures in the picture are for steady traffic of ${n(design.rps)} req/s.</figcaption></figure>` : ''}
${checks?.length ? `<section>
<h2>Targets</h2>
<p>${missed ? `The design misses ${missed} of ${checks.length} targets.` : 'The design meets every target.'}</p>
${table(['Target', 'Result', ''], checks.map((c) => [esc(`${c.label} ${c.target}`), esc(c.actual), c.pass ? '✓ Met' : '<strong class="miss">✗ Missed</strong>']))}
</section>` : ''}
<section>
<h2>Load test</h2>
${test ? loadTest(test, labelOf) : '<p>This design has had no load test since it last changed. Run one and export the report again to include its results.</p>'}
</section>
<section>
<h2>Components</h2>
${table(['Component', 'Type', 'Size', 'Settings', ...(test ? ['Busiest'] : []), 'Cost a month'], priced.map(component), true)}
<p class="quiet">${test ? 'Busiest is the most work each component got, as a share of what it can do. ' : ''}In all: ${usd(cost)} a month, ${test ? 'at the average traffic of the test' : `at ${n(design.rps)} req/s`}.</p>
</section>
${design.edges.length ? `<section>
<h2>Connections</h2>
<ul class="columns">${design.edges.map((e) => `<li>${esc(labelOf(e.source))} → ${esc(labelOf(e.target))}${latencyOf(e) ? `, ${esc(ms(latencyOf(e)))} away` : ''}</li>`).join('')}</ul>
</section>` : ''}
${types.length ? `<section>
<h2>What users ask for</h2>
${table(['Request', 'Share', 'Kind', 'Can wait in a queue'], types.map((t) => [esc(t.label || t.id), pct(t.weight / weight), t.writes ? 'Write' : 'Read', t.queueableShare ? pct(t.queueableShare) : 'No']))}
</section>` : ''}
<footer class="quiet">
<p>These figures come from a simulation, not from measurements. They are as good as the capacity, latency and prices given for each component.</p>
<p><a href="${esc(link)}">Open this design in Headroom</a></p>
</footer>
</body>
</html>
`
}

function loadTest(r: Report, labelOf: (id: string) => string): string {
  const { outages } = r.profile
  const time = r.slowest ? timeRows(r.slowest, labelOf) : []
  const found = [
    r.firstSaturated ? `${labelOf(r.firstSaturated)} is the first to reach full capacity, at ${fmt(r.saturatedAtRps ?? 0)} req/s.` : 'Nothing reached full capacity.',
    r.breakingRps ? `More than 1% of requests start to fail ${timeText(r.breakingAtS ?? 0)} in, at ${fmt(r.breakingRps)} req/s.` : 'Failures stayed at or below 1%.',
    r.atLimit?.length ? `${r.atLimit.map(labelOf).join(' and ')} reached the limit on requests at once.` : '',
    r.lostQueued ? `${pct(r.lostQueued)} of queued work failed after the queue accepted it, out of sight of users.` : '',
    r.leftInQueues ? `${count(Math.round(r.leftInQueues), 'request')} still waited in queues at the end.` : '',
  ].filter(Boolean)
  return `<p>Traffic ${esc(trafficText(r.profile))}.${outages?.length ? ' On the way:' : ''}</p>
${outages?.length ? `<ul>${outages.map((o) => `<li>${esc(outageText(o, labelOf(o.node)))}</li>`).join('')}</ul>` : ''}
<ul>${found.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
<div class="charts">${trafficChart(r)}${latencyChart(r)}</div>
${time.length ? `<section class="keep"><h3>Where the time goes</h3>
<p>At the slowest moment, ${esc(timeText(r.slowest!.atS))} in, a response took ${esc(ms(r.slowest!.latencyMs))} on average.</p>
${table(['Component', 'Working', 'Waiting in line', 'Share'], time.map((t) => [esc(t.name), esc(ms(t.workMs)), esc(ms(t.waitMs)),
    `<span class="bar" style="width:${(t.share * 100).toFixed(1)}px"></span> ${pct(t.share)}`]))}</section>` : ''}`
}

// table takes cells that are HTML already. With last, the last column holds numbers.
function table(head: string[], rows: string[][], last = false): string {
  const cell = (tag: string, i: number, html: string) => `<${tag}${last && i === head.length - 1 ? ' class="number"' : ''}>${html}</${tag}>`
  return `<div class="wide"><table><thead><tr>${head.map((h, i) => cell('th', i, h)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => cell('td', i, c)).join('')}</tr>`).join('')}</tbody></table></div>`
}

function sizeText(d: NodeParams, peak?: number): string {
  const most = d.maxReplicas ?? 0
  const replicas = Math.max(1, d.replicas ?? 1)
  return [
    most > replicas ? `${n(replicas)} to ${count(most, 'replica')}${peak ? `, ${n(peak)} at most in the test` : ''}` : count(replicas, 'replica'),
    d.readReplicas ? count(d.readReplicas, 'read replica') : '',
    (d.shards ?? 1) > 1 ? `on each of ${n(d.shards!)} shards` : '',
  ].filter(Boolean).join(', ')
}

function settingsText(d: NodeParams): string {
  return [
    d.capacity && `${n(d.capacity)} req/s each`,
    d.latencyMs !== undefined && ms(d.latencyMs),
    d.hitRate && `${pct(d.hitRate)} hit rate`,
    d.maxConcurrent && `${n(d.maxConcurrent)} requests at once`,
    d.maxBacklog && `room for ${n(d.maxBacklog)} waiting`,
    d.hotShare && `${pct(d.hotShare)} of requests on one shard`,
    d.timeoutMs && `callers wait ${ms(d.timeoutMs)}`,
    d.retries && (d.retries === 1 ? '1 retry' : `${n(d.retries)} retries`),
    d.breakerThreshold && `circuit breaker at ${pct(d.breakerThreshold)} failures`,
    d.warmupS && `warms up in ${timeText(d.warmupS)}`,
    d.degraded && (d.degraded >= 1 ? 'down' : `${pct(d.degraded)} of capacity lost`),
  ].filter(Boolean).join(', ')
}

const W = 420
const H = 150
const LEFT = 46

function axes(r: Report, top: number, unit: (v: number) => string) {
  const x = (t: number) => LEFT + t / r.profile.durationS * (W - LEFT - 8)
  const y = (v: number) => H - 20 - v / top * (H - 34)
  const marks = (r.profile.outages ?? []).map((o) => {
    const to = Math.min(o.atS + o.forS, r.profile.durationS)
    return `<rect class="trouble" x="${x(o.atS).toFixed(1)}" y="${y(top)}" width="${Math.max(1, x(to) - x(o.atS)).toFixed(1)}" height="${y(0) - y(top)}"/>`
  }).join('')
  const grid = [0, top / 2, top].map((v) => `<line class="grid" x1="${LEFT}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}"/><text x="${LEFT - 6}" y="${y(v) + 3}" text-anchor="end">${esc(unit(v))}</text>`).join('')
  const times = [0, 0.5, 1].map((f) => `<text x="${x(f * r.profile.durationS)}" y="${H - 5}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${esc(timeText(f * r.profile.durationS))}</text>`).join('')
  const line = (of: (s: Report['series'][number]) => number) => r.series.map((s) => `${x(s.t).toFixed(1)},${y(Math.min(top, of(s))).toFixed(1)}`)
  return { under: marks + grid + times, line }
}

// A round number at or above the highest value, so that the axis reads well.
function above(v: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)))
  return [1, 2, 4, 5, 8, 10].map((m) => m * unit).find((m) => m >= v * 0.999)!
}

function trafficChart(r: Report): string {
  const top = above(Math.max(...r.series.map((s) => s.rps), 1))
  const { under, line } = axes(r, top, fmt)
  const sent = line((s) => s.rps)
  const answered = line((s) => s.rps * (1 - s.errorRate))
  const trouble = r.profile.outages?.length ? '<span class="key trouble-key">Component trouble</span>' : ''
  return `<figure><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Requests sent and answered over the test">${under}
<polygon class="failed" points="${[...sent, ...[...answered].reverse()].join(' ')}"/><polyline class="sent" points="${sent.join(' ')}"/><polyline class="main" points="${answered.join(' ')}"/></svg>
<figcaption>Requests a second<br><span class="key main-key">Answered</span><span class="key sent-key">Sent</span><span class="key failed-key">Failed</span>${trouble}</figcaption></figure>`
}

function latencyChart(r: Report): string {
  const top = above(Math.max(...r.series.map((s) => s.p99Ms), 1))
  const { under, line } = axes(r, top, ms)
  return `<figure><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="p99 latency over the test">${under}<polyline class="main" points="${line((s) => s.p99Ms).join(' ')}"/></svg>
<figcaption>p99 latency: 99 of 100 requests are faster than this</figcaption></figure>`
}

const css = `
body { font: 15px/1.55 system-ui, sans-serif; color: #14283c; max-width: 60rem; margin: 2.5rem auto; padding: 0 1.25rem; }
h1 { font-size: 1.9rem; line-height: 1.2; margin: 0; } h2 { font-size: 1.2rem; margin: 2.2rem 0 0.5rem; } h3 { font-size: 1rem; margin: 1.5rem 0 0.3rem; }
p, ul { margin: 0.4rem 0; } ul { padding-left: 1.2rem; } .quiet, small, figcaption { color: #4a6076; } small { display: block; font-size: 0.88em; }
.tiles { display: flex; flex-wrap: wrap; gap: 0.75rem 2.5rem; margin: 1.5rem 0; } .tiles dt { color: #4a6076; font-size: 0.85rem; } .tiles dd { margin: 0; font-size: 1.5rem; font-weight: 650; }
.picture { margin: 0; } .picture img { max-width: 100%; max-height: 34rem; display: block; border: 1px solid #d5dfe9; }
.wide { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-size: 0.9em; } th { text-align: left; color: #4a6076; font-weight: 600; } th, td { padding: 0.4rem 0.8rem 0.4rem 0; border-bottom: 1px solid #d5dfe9; vertical-align: top; }
.number { text-align: right; padding-right: 0; font-variant-numeric: tabular-nums; } .miss { color: #cf2f1f; }
.charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr)); gap: 1rem; margin: 1rem 0; } figure { margin: 0; } figcaption { font-size: 0.86em; }
svg { width: 100%; height: auto; display: block; } svg text { font-size: 10px; fill: #4a6076; } .grid { stroke: #e3eaf1; } .trouble { fill: #14283c; opacity: 0.09; }
.main { fill: none; stroke: #1d6fb8; stroke-width: 2; } .sent { fill: none; stroke: #4a6076; stroke-dasharray: 4 3; } .failed { fill: #cf2f1f; opacity: 0.3; }
.key { margin-right: 1rem; } .key::before { content: ''; display: inline-block; width: 12px; margin-right: 5px; vertical-align: middle; border-top: 3px solid #1d6fb8; } .sent-key::before { border-top: 2px dashed #4a6076; }
.failed-key::before, .trouble-key::before { border: 0; height: 9px; background: #cf2f1f; opacity: 0.4; } .trouble-key::before { background: #14283c; opacity: 0.15; }
.bar { display: inline-block; height: 9px; background: #1d6fb8; } .columns { columns: 2; } footer { margin-top: 2.5rem; font-size: 0.9em; } a { color: #1d5f9e; }
@media print { body { margin: 0; padding: 0; max-width: none; font-size: 12px; } figure, tr, .keep { break-inside: avoid; } h2 { break-after: avoid; } * { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
`
