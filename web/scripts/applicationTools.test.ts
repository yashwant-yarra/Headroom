// Run: node --test web/scripts/applicationTools.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkFlow, flowMarkdown, tidyLayout } from '../src/applicationTools.ts'

const step = (id: string, kind: string, title = id) =>
  ({ id, type: 'appStep', position: { x: 0, y: 0 }, data: { title, kind, route: '', notes: '' } }) as any
const edge = (source: string, target: string, label = 'Continue') => ({ id: `${source}-${target}`, source, target, label })

const checkout = {
  title: 'Checkout',
  entryId: 'cart',
  nodes: [step('cart', 'Screen'), step('checkout', 'Screen'), step('payment', 'Decision'), step('receipt', 'Outcome'), step('failed', 'Screen')],
  edges: [edge('cart', 'checkout'), edge('checkout', 'payment'), edge('payment', 'receipt'), edge('payment', 'failed'), edge('failed', 'checkout')],
}

test('checkout example has no issues', () => assert.deepEqual(checkFlow(checkout), []))

test('stray step is unreachable and a dead end', () => {
  const issues = checkFlow({ ...checkout, nodes: [...checkout.nodes, step('stray', 'Screen')] })
  assert.equal(issues.filter((i) => i.stepId === 'stray').length, 2)
})

test('decision with one branch is flagged', () => {
  const issues = checkFlow({ ...checkout, edges: checkout.edges.filter((e) => e.target !== 'failed') })
  assert.ok(issues.some((i) => i.stepId === 'payment' && /one branch/.test(i.message)))
})

test('missing entry is reported', () => {
  assert.ok(checkFlow({ ...checkout, entryId: undefined }).some((i) => !i.stepId))
})

test('tidy puts steps in columns by depth, unreachable last', () => {
  const { nodes: laid, edges } = tidyLayout({ ...checkout, nodes: [...checkout.nodes, step('stray', 'Screen')] })
  const x = Object.fromEntries(laid.map((n) => [n.id, n.position.x]))
  assert.deepEqual(x, { cart: 0, checkout: 300, payment: 600, receipt: 900, failed: 900, stray: 1200 })
  assert.notEqual(laid.find((n) => n.id === 'receipt')!.position.y, laid.find((n) => n.id === 'failed')!.position.y)
  assert.equal(edges.find((e) => e.id === 'failed-checkout')!.sourceHandle, 'bottom') // back, around the outside
  assert.equal(edges.find((e) => e.id === 'cart-checkout')!.sourceHandle, 'right')
})

test('tidy runs down the page on a phone, with no steps touching', () => {
  const { nodes, edges } = tidyLayout(checkout, true)
  const at = Object.fromEntries(nodes.map((n) => [n.id, n.position]))
  assert.deepEqual([at.cart.y, at.checkout.y, at.payment.y, at.receipt.y], [0, 168, 336, 572])
  assert.equal(at.receipt.y, at.failed.y)
  assert.ok(Math.abs(at.receipt.x - at.failed.x) >= 188)
  assert.equal(edges.find((e) => e.id === 'failed-checkout')!.sourceHandle, 'right')
})

test('markdown lists steps in path order with transitions', () => {
  const md = flowMarkdown(checkout as any, () => undefined)
  assert.ok(md.indexOf('### cart') < md.indexOf('### payment'))
  assert.match(md, /- Continue → receipt/)
  assert.doesNotMatch(md, /Open issues/)
})
