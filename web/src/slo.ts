import type { Slo } from './design'
import type { Report } from './sim'
import { ms } from './format.ts'

export type { Slo }
export type SloCheck = { label: string; target: string; actual: string; pass: boolean }

export const hasSlo = (slo: Slo | undefined): slo is Slo =>
  !!slo && (slo.p99Ms !== undefined || slo.errorRate !== undefined || slo.costPerMonth !== undefined)

const pct = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`
const usd = (n: number) => `$${Math.round(n).toLocaleString()}`

// checkSlo compares a load test's worst moments with the targets. cost is the
// monthly cost the test points to. With catchUp, queues also have to be all but empty at the end.
export function checkSlo(report: Report, slo: Slo, cost: number, catchUp = false): SloCheck[] {
  const checks: SloCheck[] = []
  if (slo.p99Ms !== undefined) checks.push({ label: 'p99 latency', target: `under ${ms(slo.p99Ms)}`, actual: ms(report.peakP99Ms), pass: report.peakP99Ms <= slo.p99Ms })
  if (slo.errorRate !== undefined) {
    const lost = report.lostQueued ?? 0 // work that failed behind a queue, out of sight of users
    checks.push({
      label: 'Failure rate', target: `under ${pct(slo.errorRate)}`, pass: Math.max(report.maxErrorRate, lost) <= slo.errorRate,
      actual: lost > report.maxErrorRate ? `${pct(lost)} of queued work` : pct(report.maxErrorRate),
    })
  }
  if (slo.costPerMonth !== undefined) checks.push({ label: 'Cost', target: `under ${usd(slo.costPerMonth)}/mo`, actual: `${usd(cost)}/mo`, pass: cost <= slo.costPerMonth })
  if (catchUp) {
    const left = Math.round(report.leftInQueues ?? 0)
    checks.push({ label: 'Left in queues', target: 'under 1,000', actual: left.toLocaleString('en-US'), pass: left < 1000 })
  }
  return checks
}
