// Pure flow helpers: type-only imports so `node --test` can run them without a bundler.
import type { ApplicationFlow, FlowStep } from './applicationFlow'

export type Issue = { stepId?: string; message: string }

const endingKinds = new Set(['Outcome', 'Success state', 'Error state', 'Redirect'])
const name = (step: FlowStep) => step.data.title || 'Untitled step'

function entryOf({ nodes, entryId }: Pick<ApplicationFlow, 'nodes' | 'entryId'>) {
  return nodes.find((node) => node.id === entryId) ?? nodes[0]
}

// depths: breadth-first distance from the starting step; unreachable steps are absent.
function depths(flow: Pick<ApplicationFlow, 'nodes' | 'edges' | 'entryId'>) {
  const depth = new Map<string, number>()
  const start = entryOf(flow)
  if (!start) return depth
  depth.set(start.id, 0)
  const queue = [start.id]
  for (let i = 0; i < queue.length; i++) {
    for (const edge of flow.edges) {
      if (edge.source !== queue[i] || depth.has(edge.target)) continue
      depth.set(edge.target, depth.get(queue[i])! + 1)
      queue.push(edge.target)
    }
  }
  return depth
}

export function checkFlow(flow: Pick<ApplicationFlow, 'nodes' | 'edges' | 'entryId'>): Issue[] {
  const { nodes, edges, entryId } = flow
  if (!nodes.length) return []
  const issues: Issue[] = []
  if (!nodes.some((node) => node.id === entryId)) issues.push({ message: 'No starting step is set; the walkthrough starts at the first step.' })
  const reached = depths(flow)
  for (const node of nodes) {
    const out = edges.filter((edge) => edge.source === node.id).length
    if (!reached.has(node.id)) issues.push({ stepId: node.id, message: `${name(node)} can't be reached from the starting step.` })
    if (node.data.kind === 'Decision' && out < 2) issues.push({ stepId: node.id, message: `${name(node)} is a decision with ${out === 0 ? 'no branches' : 'only one branch'}.` })
    else if (!out && !endingKinds.has(node.data.kind)) issues.push({ stepId: node.id, message: `${name(node)} is a dead end. Connect it or end with an outcome.` })
  }
  return issues
}

// A decision is drawn as a diamond, taller than the other steps.
const heightOf = (step: FlowStep) => step.data.kind === 'Decision' ? 152 : 84
const widthOf = (step: FlowStep) => step.data.kind === 'Decision' ? 152 : 188

// tidyLayout: a column per step of distance from the start, or a row on an upright phone, with
// unreachable steps last. Transitions that lead back go around the outside.
export function tidyLayout(flow: Pick<ApplicationFlow, 'nodes' | 'edges' | 'entryId'>, down = false): Pick<ApplicationFlow, 'nodes' | 'edges'> {
  const depth = depths(flow)
  const last = Math.max(-1, ...depth.values()) + 1
  const rankOf = (id: string) => depth.get(id) ?? last
  const ranks = Array.from({ length: last + 1 }, (_, rank) => flow.nodes.filter((step) => rankOf(step.id) === rank))
  const placed = new Map<string, FlowStep['position']>()
  let along = 0 // how far the flow has come
  for (const steps of ranks) {
    const [size, gap] = down ? [widthOf, 34] : [heightOf, 51]
    let across = -steps.reduce((sum, step) => sum + size(step) + gap, -gap) / 2
    for (const step of steps) {
      placed.set(step.id, down ? { x: across, y: along } : { x: along, y: across })
      across += size(step) + gap
    }
    along += down ? Math.max(0, ...steps.map(heightOf)) + 84 : 300
  }
  return {
    nodes: flow.nodes.map((node) => ({ ...node, position: placed.get(node.id)! })),
    edges: flow.edges.map((edge) => {
      const back = rankOf(edge.target) <= rankOf(edge.source)
      return {
        ...edge,
        sourceHandle: down === back ? 'right' : 'bottom',
        targetHandle: down ? 'top' : 'left',
      }
    }),
  }
}

export function flowMarkdown(flow: ApplicationFlow, referenceLabel: (step: FlowStep) => string | undefined): string {
  const depth = depths(flow)
  const byId = new Map(flow.nodes.map((node) => [node.id, node]))
  const ordered = [...flow.nodes].sort((a, b) => (depth.get(a.id) ?? Infinity) - (depth.get(b.id) ?? Infinity))
  const start = entryOf(flow)
  const lines = [`# ${flow.title || 'Untitled application'}`, '']
  if (start) lines.push(`Starting step: **${name(start)}**`, '')
  lines.push('## Steps', '')
  for (const step of ordered) {
    lines.push(`### ${name(step)}`, '', `- Type: ${step.data.kind}`)
    if (step.data.route) lines.push(`- ${referenceLabel(step) ?? 'Reference'}: \`${step.data.route}\``)
    if (step.data.notes) lines.push(`- Notes: ${step.data.notes.replace(/\s*\n\s*/g, ' ')}`)
    const out = flow.edges.filter((edge) => edge.source === step.id)
    if (out.length) {
      lines.push('- Transitions:')
      for (const edge of out) lines.push(`  - ${edge.label || 'Continue'} → ${byId.has(edge.target) ? name(byId.get(edge.target)!) : 'missing step'}`)
    }
    lines.push('')
  }
  const issues = checkFlow(flow)
  if (issues.length) lines.push('## Open issues', '', ...issues.map((issue) => `- ${issue.message}`), '')
  return lines.join('\n')
}
