import { expect, test } from 'claude-code/testing'

import { CATEGORIES, fetchSnapshot } from './counts'
import type { McpCall } from '../types'

const NOW = Date.parse('2026-12-22T09:00:00Z')
const ok = (count: number) => ({
  isError: false,
  content: [],
  structuredContent: { aggregations: { n: { count } } },
})
const denied = {
  isError: true,
  content: [],
  structuredContent: { error: { code: 'missing_privilege' } },
}

type Call = { tool: string; args: Record<string, unknown> }
function recorder(answer: (c: Call) => unknown): { call: McpCall; calls: Call[] } {
  const calls: Call[] = []
  const call: McpCall = async (tool, args) => {
    calls.push({ tool, args })
    return answer({ tool, args }) as Awaited<ReturnType<McpCall>>
  }
  return { call, calls }
}
const filtersOf = (calls: Call[], entity: string) =>
  calls.filter(c => c.args.entity === entity).map(c => String(c.args.filters))
const ids = CATEGORIES.flatMap(c => c.items.map(i => i.id))

test('there are twelve indicators in four categories', () => {
  expect(CATEGORIES.map(c => c.title)).toEqual(['Orders', 'Payments', 'Catalog', 'Customers'])
  expect(ids).toEqual([
    'toShip', 'returnsToRefund',
    'toCapture', 'awaitingPayment', 'staleUnpaid', 'failedPayments', 'chargebacks',
    'oversold', 'outOfStock', 'lowStock',
    'reviews', 'businessRequests',
  ])
})

test('counts every indicator', async () => {
  const { call, calls } = recorder(() => ok(5))
  const snap = await fetchSnapshot(call, NOW)

  expect(snap.at).toBe(NOW)
  for (const id of ids) expect((snap.counts[id] as { value: number }).value).toBe(5)
  expect(snap.counts.toShip).toEqual({ value: 5 })
  expect(calls.length).toBe(13) // 12 counts + 1 sign-up check
})

test('business account requests are hidden when no group has sign-up', async () => {
  const { call } = recorder(c => ok(c.args.entity === 'customer_group' ? 0 : 2))
  const snap = await fetchSnapshot(call, NOW)

  expect(snap.counts.businessRequests).toBeUndefined()
  expect(snap.counts.reviews).toEqual({ value: 2 })
})

test('business account requests show when the sign-up check is denied', async () => {
  const { call } = recorder(c => (c.args.entity === 'customer_group' ? denied : ok(2)))
  const snap = await fetchSnapshot(call, NOW)

  expect(snap.counts.businessRequests).toEqual({ value: 2 })
})

test('denied indicator is an error, others count', async () => {
  const { call } = recorder(c => (c.args.entity === 'product_review' ? denied : ok(2)))
  const snap = await fetchSnapshot(call, NOW)

  expect(snap.counts.reviews).toEqual({ error: 'needs product_review:read' })
  expect(snap.counts.oversold).toEqual({ value: 2 })
})

test('denied indicator names the privilege the server reports', async () => {
  const { call } = recorder(c =>
    c.args.entity === 'order'
      ? { isError: true, content: [], structuredContent: { error: { code: 'missing_privilege', message: 'Missing privilege: order_delivery:read' } } }
      : ok(0),
  )
  const snap = await fetchSnapshot(call, NOW)
  expect(snap.counts.toShip).toEqual({ error: 'Missing privilege: order_delivery:read' })
})

test('every call failing throws', async () => {
  const call: McpCall = async () => {
    throw new Error('ECONNREFUSED')
  }
  let thrown: unknown
  await fetchSnapshot(call, NOW).catch(e => (thrown = e))
  expect(String(thrown)).toContain('ECONNREFUSED')
})

test('stock counts split oversold, out of stock and low stock by the threshold', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW, 5)
  const product = filtersOf(calls, 'product')

  expect(product.some(f => f.includes('{"type":"range","field":"stock","parameters":{"lt":0}}'))).toBe(true)
  expect(product.some(f => f.includes('{"type":"equals","field":"stock","value":0}'))).toBe(true)
  expect(product.some(f => f.includes('{"type":"range","field":"stock","parameters":{"gt":0,"lte":5}}'))).toBe(true)
})

test('low stock threshold defaults to 3', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  expect(filtersOf(calls, 'product').some(f => f.includes('"parameters":{"gt":0,"lte":3}'))).toBe(true)
})

test('stock counts include variants that inherit active and have no childCount', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  for (const f of filtersOf(calls, 'product')) {
    expect(f).toContain('{"type":"equals","field":"childCount","value":null}')
    expect(f).toContain('{"type":"equals","field":"parent.active","value":true}')
  }
})

test('payment windows: 14 days unpaid, 7 days failed, 30 days chargebacks', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  const order = filtersOf(calls, 'order')
  const unpaid = order.filter(f => f.includes('"unconfirmed"'))

  expect(unpaid.some(f => f.includes('"gte":"2026-12-08T09:00:00'))).toBe(true)
  expect(unpaid.some(f => f.includes('"lt":"2026-12-08T09:00:00'))).toBe(true)
  expect(order.some(f => f.includes('"failed"') && f.includes('"gte":"2026-12-15T09:00:00'))).toBe(true)
  expect(
    order.some(f => f.includes('"chargeback"') && f.includes('primaryOrderTransaction.updatedAt') && f.includes('"gte":"2026-11-22T09:00:00')),
  ).toBe(true)
})

test('returns to refund: returned delivery, still paid', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  const f = filtersOf(calls, 'order').find(f => f.includes('"returned"'))

  expect(f).toContain('"returned_partially"')
  expect(f).toContain('"paid"')
})

test('to capture: authorized payments of orders not cancelled', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  const f = filtersOf(calls, 'order').filter(f => f.includes('"authorized"') && !f.includes('primaryOrderDelivery'))

  expect(f.length).toBe(1)
  expect(f[0]).toContain('"cancelled"')
})

test('unpaid over 14 days counts only orders not shipped yet, without cash on delivery', async () => {
  const { call, calls } = recorder(() => ok(0))
  await fetchSnapshot(call, NOW)
  const stale = filtersOf(calls, 'order').find(f => f.includes('"unconfirmed"') && f.includes('"lt"'))!

  expect(stale).toContain('{"type":"equals","field":"primaryOrderDelivery.stateMachineState.technicalName","value":"open"}')
  expect(stale).toContain('{"type":"not","operator":"AND","queries":[{"type":"equals","field":"primaryOrderTransaction.paymentMethod.technicalName","value":"payment_cashpayment"}]}')
})

test('Review requests describe exactly what the count counts', () => {
  const fix = (id: string) => CATEGORIES.flatMap(c => c.items).find(i => i.id === id)!.fix

  expect(fix('toShip')).toContain('paid, authorized or cash on delivery')
  for (const id of ['awaitingPayment', 'staleUnpaid']) expect(fix(id)).toContain('open, reminded or unconfirmed')
  expect(fix('staleUnpaid')).toContain('not shipped yet')
  expect(fix('staleUnpaid')).not.toContain('abandoned')
})
