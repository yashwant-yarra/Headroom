import type { TimeSpent } from './sim'

export type TimeRow = { id?: string; name: string; workMs: number; waitMs: number; ms: number; share: number }

// timeRows lists where the time goes, longest first. What doesn't fit in max rows is added up in the last one.
export function timeRows({ nodes, networkMs = 0 }: TimeSpent, labelOf: (id: string) => string, max = 6): TimeRow[] {
  const parts = Object.entries(nodes).map(([id, { workMs, waitMs = 0 }]) => ({ id, name: labelOf(id), workMs, waitMs }))
  const all: Omit<TimeRow, 'ms' | 'share'>[] = networkMs > 0 ? [...parts, { name: 'Network', workMs: networkMs, waitMs: 0 }] : parts
  all.sort((a, b) => b.workMs + b.waitMs - a.workMs - a.waitMs)
  const total = all.reduce((sum, r) => sum + r.workMs + r.waitMs, 0)
  if (total <= 0) return []
  const rest = all.length > max ? all.splice(max - 1) : []
  if (rest.length) {
    const add = (key: 'workMs' | 'waitMs') => rest.reduce((sum, r) => sum + r[key], 0)
    all.push({ name: `${rest.length} others`, workMs: add('workMs'), waitMs: add('waitMs') })
  }
  return all.map((r) => ({ ...r, ms: r.workMs + r.waitMs, share: (r.workMs + r.waitMs) / total }))
}

// shareText never rounds a real share down to 0%.
export const shareText = (share: number) => share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`
