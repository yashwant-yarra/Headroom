import type { Kind, NodeState, SimState } from './sim'

// How close a component is to its limit.
export function heat(util: number): 'calm' | 'strain' | 'over' {
  return util >= 1 ? 'over' : util >= 0.7 ? 'strain' : 'calm'
}

export const buffers = (k: Kind | undefined) => k === 'queue' || k === 'pubsub'

// tightestOf finds the component with the least headroom. A queue that is only holding work isn't out of it.
export function tightestOf(kinds: { id: string; kind: Kind }[], state: SimState | null) {
  let tightest: { id: string; util: number } | undefined
  for (const { id, kind } of kinds) {
    const s = state?.nodes[id]
    if (!s || kind === 'client' || (buffers(kind) && s.dropped <= 0.5)) continue
    const util = s.dropped > 0.5 ? Math.max(s.util, 1) : s.util
    if (!tightest || util > tightest.util) tightest = { id, util }
  }
  return tightest
}

// nodeHeat: a queue above capacity is doing its job (buffering), so it only turns red when it drops.
export function nodeHeat(kind: Kind | undefined, s: NodeState | undefined) {
  if (!s || kind === 'client') return 'calm'
  if (buffers(kind)) return s.dropped > 0.5 ? 'over' : heat(Math.min(s.util, 0.99))
  return heat(s.util)
}
