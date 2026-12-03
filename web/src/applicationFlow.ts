import type { Edge, Node } from '@xyflow/react'
import { isStepKind, type StepKind } from './applicationComponents'
import { APPLICATION_SNAPSHOT_PREFIX } from './navigation'

export type FlowStep = Node<{ title: string; kind: StepKind; route: string; notes: string }, 'appStep'>
export type Transition = Edge & { label: string }
export type ApplicationFlow = { title: string; nodes: FlowStep[]; edges: Transition[]; entryId?: string }

const DRAFT_KEY = 'headroom:application-design'
export const blankFlow: ApplicationFlow = { title: 'Untitled application', nodes: [], edges: [] }

export function flowSnapshot({ title, nodes, edges, entryId }: ApplicationFlow) {
  const steps = nodes.map(({ id, position, data }) => ({ id, position, data }))
  const transitions = edges.map(({ id, source, target, sourceHandle, targetHandle, label }) =>
    ({ id, source, target, sourceHandle, targetHandle, label }))
  return APPLICATION_SNAPSHOT_PREFIX + JSON.stringify({ title, nodes: steps, edges: transitions, entryId })
}

export function readFlow(snapshot: string): ApplicationFlow | null {
  if (!snapshot.startsWith(APPLICATION_SNAPSHOT_PREFIX)) return null
  try {
    const { title, nodes, edges, entryId } = JSON.parse(snapshot.slice(APPLICATION_SNAPSHOT_PREFIX.length)) ?? {}
    if (typeof title !== 'string' || !Array.isArray(nodes) || !Array.isArray(edges)) return null
    const steps: FlowStep[] = []
    const ids = new Set<string>()
    for (const step of nodes as FlowStep[]) {
      if (!step || typeof step.id !== 'string' || !step.id || ids.has(step.id) || !step.data ||
        !isStepKind(step.data.kind) || typeof step.data.title !== 'string' ||
        typeof step.data.route !== 'string' || typeof step.data.notes !== 'string' ||
        !Number.isFinite(step.position?.x) || !Number.isFinite(step.position?.y)) return null
      ids.add(step.id)
      steps.push({ id: step.id, type: 'appStep', position: step.position, data: step.data })
    }
    const transitionIds = new Set<string>()
    const transitions: Transition[] = []
    for (const edge of edges as Transition[]) {
      if (!edge || typeof edge.id !== 'string' || !edge.id || transitionIds.has(edge.id) ||
        !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target ||
        typeof edge.label !== 'string') return null
      transitionIds.add(edge.id)
      const { id, source, target, sourceHandle, targetHandle, label } = edge
      const transition: Transition = { id, source, target, label }
      if (sourceHandle === 'right' || sourceHandle === 'bottom') transition.sourceHandle = sourceHandle
      if (targetHandle === 'left' || targetHandle === 'top') transition.targetHandle = targetHandle
      transitions.push(transition)
    }
    return { title, nodes: steps, edges: transitions, entryId: ids.has(entryId) ? entryId : undefined }
  } catch {
    return null
  }
}

export function readDraft(): ApplicationFlow {
  try {
    return readFlow(localStorage.getItem(DRAFT_KEY) ?? '') ?? blankFlow
  } catch {
    return blankFlow
  }
}

export function saveDraft(flow: ApplicationFlow) {
  localStorage.setItem(DRAFT_KEY, flowSnapshot(flow))
}

export function newStep(id: string, kind: StepKind, title: string, x: number, y: number, route = '', notes = ''): FlowStep {
  return { id, type: 'appStep', position: { x, y }, data: { title, kind, route, notes } }
}

export const checkoutFlow: ApplicationFlow = {
  title: 'Checkout flow',
  entryId: 'cart',
  nodes: [
    newStep('cart', 'Screen', 'Cart', 0, 150, '/cart', 'Review items and the order total.'),
    newStep('checkout', 'Screen', 'Checkout', 260, 150, '/checkout', 'Collect delivery details and payment.'),
    newStep('payment', 'Decision', 'Payment approved?', 520, 150, '', 'Branch on the payment provider response.'),
    newStep('receipt', 'Outcome', 'Order confirmed', 825, 15, '', 'Show the order number and send a receipt.'),
    newStep('failed', 'Screen', 'Payment failed', 825, 285, '/checkout/payment', 'Explain the failure and let the customer retry.'),
  ],
  edges: [
    { id: 'place', source: 'cart', target: 'checkout', label: 'Continue' },
    { id: 'submit', source: 'checkout', target: 'payment', label: 'Pay now' },
    { id: 'approved', source: 'payment', target: 'receipt', label: 'Approved' },
    { id: 'declined', source: 'payment', target: 'failed', label: 'Declined' },
    { id: 'retry', source: 'failed', target: 'checkout', label: 'Retry' },
  ],
}
