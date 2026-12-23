import { expect, test } from 'claude-code/testing'

import { toShipFilters } from './counts'
import { HEALTH_CHECKS, isDue, runCheck } from './health'
import type { McpCall } from '../types'

const NOW = Date.parse('2026-12-22T09:00:00Z')
const H = 3_600_000
const DAY = 24 * H
const ok = (count: number) => ({ isError: false, content: [], structuredContent: { aggregations: { n: { count } } } })
const buckets = (list: [string, number][]) => ({
  isError: false,
  content: [],
  structuredContent: { aggregations: { p: { buckets: list.map(([key, sum]) => ({ key, qty: { sum } })) } } },
})
type P = { id: string; stock: number; active: boolean | null; parent?: { active: boolean } | null }
const products = (list: P[]) => ({ isError: false, content: [], structuredContent: { result: list, _meta: { total: list.length } } })

type Call = { tool: string; args: Record<string, unknown> }
function recorder(answer: (c: Call) => unknown): { call: McpCall; calls: Call[] } {
  const calls: Call[] = []
  const call: McpCall = async (tool, args) => {
    calls.push({ tool, args })
    return answer({ tool, args }) as Awaited<ReturnType<McpCall>>
  }
  return { call, calls }
}
const text = (c: Call) => JSON.stringify(c.args)
const check = (id: string) => HEALTH_CHECKS.find(c => c.id === id)!

test('six checks with their settings and topics', () => {
  expect(HEALTH_CHECKS.map(c => [c.id, c.setting, c.topic, c.severity, c.cadence])).toEqual([
    ['stuckOrders', 'check_stuck_orders', 'stuck', 'critical', 'daily'],
    ['paymentFailuresRising', 'check_payment_failures', 'failures', 'critical', 'daily'],
    ['bestsellersLowStock', 'check_bestsellers_low_stock', 'bestsellers-low', 'warning', 'daily'],
    ['bestsellersUnavailable', 'check_bestsellers_unavailable', 'bestsellers-out', 'critical', 'daily'],
    ['salesDrop', 'check_sales_drop', 'sales-drop', 'warning', 'daily'],
    ['unbuyableProducts', 'check_unbuyable_products', 'unbuyable', 'warning', 'weekly'],
  ])
})

test('stuck orders reuse the To ship filter, older than 3 days', async () => {
  const { call, calls } = recorder(() => ok(4))
  const found = await runCheck(call, 'stuckOrders', NOW)
  const f = String(calls[0]!.args.filters)

  for (const part of toShipFilters) expect(f).toContain(JSON.stringify(part))
  expect(f).toContain('"lt":"2026-12-19T09:00:00')
  expect(found).toEqual({ status: 'found', at: NOW, count: 4, text: '4 orders not shipped after 3 days' })
  expect((await runCheck(recorder(() => ok(0)).call, 'stuckOrders', NOW)).status).toBe('ok')
})

test('payment failures fire only on a real rise', async () => {
  const run = (y: number, prior: number) => {
    const r = recorder(c => ok(String(c.args.filters).includes('"gte":"2026-12-21T00:00:00') ? y : prior))
    return runCheck(r.call, 'paymentFailuresRising', NOW).then(res => ({ res, calls: r.calls }))
  }
  const { res, calls } = await run(6, 14)
  expect(calls.some(c => text(c).includes('"gte\\":\\"2026-12-21T00:00:00') && text(c).includes('"lt\\":\\"2026-12-22T00:00:00'))).toBe(true)
  expect(res).toEqual({ status: 'found', at: NOW, count: 6, text: '6 failed yesterday vs. ~2/day' })
  expect((await run(2, 0)).res.status).toBe('ok')
  expect((await run(4, 21)).res.status).toBe('ok')
})

test('bestsellers low on stock use a week of sales', async () => {
  const { call } = recorder(c =>
    c.args.entity === 'order_line_item'
      ? buckets([['A', 60], ['B', 30], ['C', 3]])
      : products([
          { id: 'A', stock: 10, active: true },
          { id: 'B', stock: 8, active: true },
          { id: 'C', stock: 1, active: true },
        ]),
  )
  expect(await runCheck(call, 'bestsellersLowStock', NOW)).toEqual({
    status: 'found', at: NOW, count: 2, text: '2 bestsellers with under a week of stock',
  })
})

test('bestsellers unavailable: inactive or no stock, inheriting active', async () => {
  const { call } = recorder(c =>
    c.args.entity === 'order_line_item'
      ? buckets([['A', 9], ['B', 8], ['C', 7], ['D', 6]])
      : products([
          { id: 'A', stock: 0, active: true },
          { id: 'B', stock: 5, active: false },
          { id: 'C', stock: 5, active: null, parent: { active: false } },
          { id: 'D', stock: 5, active: null, parent: { active: true } },
        ]),
  )
  const res = await runCheck(call, 'bestsellersUnavailable', NOW)
  expect(res).toEqual({ status: 'found', at: NOW, count: 3, text: "3 bestsellers can't be bought" })
})

test('only the top 20 bestsellers are looked at', async () => {
  const list: [string, number][] = Array.from({ length: 25 }, (_, i) => [`p${i}`, i])
  const { call, calls } = recorder(c => (c.args.entity === 'order_line_item' ? buckets(list) : products([])))
  await runCheck(call, 'bestsellersUnavailable', NOW)
  const search = calls.find(c => c.args.entity === 'product')!
  const ids = JSON.parse(String(search.args.criteria)).filter[0].value as string[]

  expect(ids.length).toBe(20)
  expect(ids).not.toContain('p0')
  expect(ids).toContain('p24')
  expect(text(calls[0]!)).not.toContain('limit')
})

test('no sales means no bestseller findings', async () => {
  for (const id of ['bestsellersLowStock', 'bestsellersUnavailable'] as const) {
    const { call, calls } = recorder(() => buckets([]))
    expect((await runCheck(call, id, NOW)).status).toBe('ok')
    expect(calls.some(c => c.args.entity === 'product')).toBe(false)
  }
})

test('sales drop compares the same weekday', async () => {
  const run = (yesterday: number, weekday: number) =>
    runCheck(recorder(c => ok(String(c.args.filters).includes('"gte":"2026-12-21T00:00:00') ? yesterday : weekday)).call, 'salesDrop', NOW)

  expect(await run(5, 10)).toEqual({ status: 'found', at: NOW, count: 5, text: '5 orders yesterday vs. ~10 usual' })
  expect((await run(7, 10)).status).toBe('ok')
  expect((await run(0, 4)).status).toBe('ok')
})

test('unbuyable products judge variants by their parent', async () => {
  const { call, calls } = recorder(() => ok(3))
  const res = await runCheck(call, 'unbuyableProducts', NOW)
  const f = String(calls[0]!.args.filters)

  expect(f).toContain('parent.visibilities.id')
  expect(f).toContain('parent.categories.id')
  expect(f).toContain('{"type":"equals","field":"childCount","value":null}')
  expect(res).toEqual({ status: 'found', at: NOW, count: 3, text: '3 in-stock products in no sales channel or category' })
})

test('a denied query is an error, not ok', async () => {
  const denied = { isError: true, content: [], structuredContent: { error: { code: 'missing_privilege' } } }
  expect(await runCheck(recorder(() => denied).call, 'stuckOrders', NOW)).toEqual({
    status: 'error', at: NOW, error: 'needs order:read',
  })
})

test('a call that throws is an error', async () => {
  const call: McpCall = async () => {
    throw new Error('ECONNREFUSED')
  }
  expect(await runCheck(call, 'salesDrop', NOW)).toEqual({ status: 'error', at: NOW, error: 'ECONNREFUSED' })
})

test('isDue', () => {
  const daily = check('stuckOrders')
  const weekly = check('unbuyableProducts')
  expect(isDue(daily, undefined, NOW)).toBe(true)
  expect(isDue(daily, { status: 'ok', at: Date.parse('2026-12-21T23:59:00Z') }, NOW)).toBe(true)
  expect(isDue(daily, { status: 'ok', at: Date.parse('2026-12-22T00:01:00Z') }, NOW)).toBe(false)
  expect(isDue(weekly, { status: 'ok', at: NOW - 6 * DAY }, NOW)).toBe(false)
  expect(isDue(weekly, { status: 'ok', at: NOW - 7 * DAY }, NOW)).toBe(true)
  expect(isDue(daily, { status: 'error', at: NOW - 10 * 60_000, error: 'x' }, NOW)).toBe(false)
  expect(isDue(daily, { status: 'error', at: NOW - 16 * 60_000, error: 'x' }, NOW)).toBe(true)
})

test('sales of deleted products are left out of bestsellers', async () => {
  const { call, calls } = recorder(c => (c.args.entity === 'order_line_item' ? buckets([['', 50], ['A', 9]]) : products([])))
  await runCheck(call, 'bestsellersUnavailable', NOW)
  const search = calls.find(c => c.args.entity === 'product')!

  expect(JSON.parse(String(search.args.criteria)).filter[0].value).toEqual(['A'])
  expect(String(calls[0]!.args.filters)).toContain('{"type":"not","operator":"AND","queries":[{"type":"equals","field":"productId","value":null}]}')
})

test('an unexpected bestseller answer is an error, not ok', async () => {
  const { call } = recorder(() => ({ isError: false, content: [] }))
  expect((await runCheck(call, 'bestsellersLowStock', NOW)).status).toBe('error')
})

test('an error is due again at the first 15-minute tick after it', () => {
  // The result is stamped a little after the tick timer started.
  expect(isDue(check('stuckOrders'), { status: 'error', at: NOW - 14.5 * 60_000, error: 'x' }, NOW)).toBe(true)
})

test('an unexpected product search answer is an error, not ok', async () => {
  const { call } = recorder(c => (c.args.entity === 'order_line_item' ? buckets([['A', 9]]) : { isError: false, content: [] }))
  expect((await runCheck(call, 'bestsellersUnavailable', NOW)).status).toBe('error')
})
