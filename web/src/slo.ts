import type { Slo } from './design'
import type { Report } from './sim'
import { ms } from './SysNode'

export type { Slo }
export type SloCheck = { label: string; target: string; actual: string; pass: boolean }

export const hasSlo = (slo: Slo | undefined): slo is Slo =>
  !!slo && (slo.p99Ms !== undefined || slo.errorRate !== undefined || slo.costPerMonth !== undefined)

const pct = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`
const usd = (n: number) => `$${Math.round(n).toLocaleString()}`

// checkSlo compares a load test's worst moments with the targets. cost is the
// monthly cost at the replica counts the test peaked at.
export function checkSlo(report: Report, slo: Slo, cost: number): SloCheck[] {
  const checks: SloCheck[] = []
  if (slo.p99Ms !== undefined) checks.push({ label: 'p99 latency', target: `under ${ms(slo.p99Ms)}`, actual: ms(report.peakP99Ms), pass: report.peakP99Ms <= slo.p99Ms })
  if (slo.errorRate !== undefined) checks.push({ label: 'Failure rate', target: `under ${pct(slo.errorRate)}`, actual: pct(report.maxErrorRate), pass: report.maxErrorRate <= slo.errorRate })
  if (slo.costPerMonth !== undefined) checks.push({ label: 'Cost', target: `under ${usd(slo.costPerMonth)}/mo`, actual: `${usd(cost)}/mo`, pass: cost <= slo.costPerMonth })
  return checks
}
