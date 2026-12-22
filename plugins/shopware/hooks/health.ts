import { and, count, eq, not, notCancelled, or, PAYMENT, range, sellable, toShipFilters } from './counts'
import type { Filter } from './counts'
import type { Count, HealthCheckId, HealthResult, McpCall, Severity } from '../types'

export type HealthCheck = {
  id: HealthCheckId
  title: string
  severity: Severity
  cadence: 'daily' | 'weekly'
  /** userConfig key that switches it on or off */
  setting: string
  /** /shop-fix topic */
  topic: string
}

export const HEALTH_CHECKS: readonly HealthCheck[] = [
  { id: 'stuckOrders', title: 'Stuck orders', severity: 'critical', cadence: 'daily', setting: 'check_stuck_orders', topic: 'stuck' },
  { id: 'paymentFailuresRising', title: 'Payment failures rising', severity: 'critical', cadence: 'daily', setting: 'check_payment_failures', topic: 'failures' },
  { id: 'bestsellersLowStock', title: 'Bestsellers low on stock', severity: 'warning', cadence: 'daily', setting: 'check_bestsellers_low_stock', topic: 'bestsellers-low' },
  { id: 'bestsellersUnavailable', title: 'Bestsellers unavailable', severity: 'critical', cadence: 'daily', setting: 'check_bestsellers_unavailable', topic: 'bestsellers-out' },
  { id: 'salesDrop', title: 'Sales drop', severity: 'warning', cadence: 'daily', setting: 'check_sales_drop', topic: 'sales-drop' },
  { id: 'unbuyableProducts', title: 'Products nobody can buy', severity: 'warning', cadence: 'weekly', setting: 'check_unbuyable_products', topic: 'unbuyable' },
]

const MIN = 60_000
const DAY = 86_400_000
const STUCK_DAYS = 3
const FAILURES_MIN = 3
const FAILURES_FACTOR = 2
const TOP = 20
const BESTSELLER_DAYS = 30
const STOCK_DAYS = 7
const DROP_RATIO = 0.6
const DROP_MIN_AVG = 5
const RETRY_MS = 15 * MIN

const utcDay = (ms: number) => Math.floor(ms / DAY)
const iso = (ms: number) => new Date(ms).toISOString()
const round1 = (n: number) => String(Number(n.toFixed(1)))

export function isDue(check: HealthCheck, last: HealthResult | undefined, now: number): boolean {
  if (!last) return true
  // A result is stamped a little after the 15-minute timer started: allow a minute so the next tick retries it.
  if (last.status === 'error') return now - last.at >= RETRY_MS - MIN
  return check.cadence === 'daily' ? utcDay(last.at) < utcDay(now) : now - last.at >= 7 * DAY
}

/** Thrown inside a check to report why it could not run. */
class CheckError extends Error {}

const valueOf = (c: Count): number => {
  if ('error' in c) throw new CheckError(c.error)
  return c.value
}
const found = (at: number, n: number, text: string): HealthResult => ({ status: 'found', at, count: n, text })

/** Orders in [from, to) as UTC ms, with extra filters. */
const between = (from: number, to: number) => range('orderDateTime', { gte: iso(from), lt: iso(to) })

type Product = { id: string; stock: number; active: boolean | null; parent?: { active?: boolean | null } | null }
type Seller = { product: Product; qty: number }

/** Top sellers of the last 30 days with their product, most sold first. Empty when nothing sold. */
async function bestsellers(call: McpCall, now: number): Promise<Seller[]> {
  const agg = await call('shopware-entity-aggregate', {
    entity: 'order_line_item',
    filters: JSON.stringify([
      eq('type', 'product'),
      not(eq('productId', null)), // the product was deleted
      range('order.orderDateTime', { gte: iso(now - BESTSELLER_DAYS * DAY) }),
      not(eq('order.stateMachineState.technicalName', 'cancelled')),
    ]),
    // No limit: a terms limit truncates before sorting (see the reporting skill).
    aggregations: JSON.stringify([
      { name: 'p', type: 'terms', field: 'productId', aggregation: { name: 'qty', type: 'sum', field: 'quantity' } },
    ]),
  })
  const data = agg.structuredContent as
    | { aggregations?: { p?: { buckets?: { key: string; qty?: { sum?: number } }[] } }; error?: { code?: string; message?: string } }
    | undefined
  if (agg.isError || data?.error) {
    throw new CheckError(data?.error?.message || (data?.error?.code === 'missing_privilege' ? 'needs order_line_item:read' : 'query failed'))
  }
  const buckets = data?.aggregations?.p?.buckets
  if (!Array.isArray(buckets)) throw new CheckError('unexpected answer from the shop')
  const top = buckets
    .filter(b => b.key)
    .map(b => ({ id: b.key, qty: b.qty?.sum ?? 0 }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, TOP)
  if (!top.length) return []

  const search = await call('shopware-entity-search', {
    entity: 'product',
    criteria: JSON.stringify({
      filter: [{ type: 'equalsAny', field: 'id', value: top.map(t => t.id) }],
      limit: TOP,
      associations: { parent: {} },
    }),
  })
  const page = search.structuredContent as { result?: Product[]; error?: { message?: string } } | undefined
  if (search.isError || page?.error) throw new CheckError(page?.error?.message || 'needs product:read')
  if (!Array.isArray(page?.result)) throw new CheckError('unexpected answer from the shop')
  const byId = new Map(page.result.map(p => [p.id, p]))

  return top.flatMap(t => {
    const product = byId.get(t.id)
    return product ? [{ product, qty: t.qty }] : []
  })
}

// Variants store active as NULL and inherit it; a product with neither counts as active.
const isActive = (p: Product) => p.active ?? p.parent?.active ?? true

async function evaluate(call: McpCall, id: HealthCheckId, now: number): Promise<HealthResult> {
  const today = utcDay(now) * DAY
  const yesterday = today - DAY

  switch (id) {
    case 'stuckOrders': {
      const n = valueOf(await count(call, 'order', [...toShipFilters, range('orderDateTime', { lt: iso(now - STUCK_DAYS * DAY) })]))
      return n ? found(now, n, `${n} orders not shipped after ${STUCK_DAYS} days`) : { status: 'ok', at: now }
    }
    case 'paymentFailuresRising': {
      const failed = eq(PAYMENT, 'failed')
      const [y, prior] = await Promise.all([
        count(call, 'order', [failed, between(yesterday, today)]),
        count(call, 'order', [failed, between(yesterday - 7 * DAY, yesterday)]),
      ])
      const n = valueOf(y)
      const avg = valueOf(prior) / 7
      return n >= FAILURES_MIN && n >= FAILURES_FACTOR * avg
        ? found(now, n, `${n} failed yesterday vs. ~${round1(avg)}/day`)
        : { status: 'ok', at: now }
    }
    case 'bestsellersLowStock': {
      const low = (await bestsellers(call, now)).filter(({ product, qty }) => {
        const week = Math.max(1, (qty / BESTSELLER_DAYS) * STOCK_DAYS)
        return isActive(product) && product.stock > 0 && product.stock <= week
      })
      return low.length ? found(now, low.length, `${low.length} bestsellers with under a week of stock`) : { status: 'ok', at: now }
    }
    case 'bestsellersUnavailable': {
      const out = (await bestsellers(call, now)).filter(({ product }) => !isActive(product) || product.stock <= 0)
      return out.length ? found(now, out.length, `${out.length} bestsellers can't be bought`) : { status: 'ok', at: now }
    }
    case 'salesDrop': {
      const day = (from: number) => count(call, 'order', [notCancelled, between(from, from + DAY)])
      const [y, ...weeks] = await Promise.all([day(yesterday), ...[1, 2, 3, 4].map(k => day(yesterday - 7 * k * DAY))])
      const n = valueOf(y!)
      const avg = weeks.reduce((sum, c) => sum + valueOf(c), 0) / weeks.length
      return avg >= DROP_MIN_AVG && n < DROP_RATIO * avg
        ? found(now, n, `${n} orders yesterday vs. ~${round1(avg)} usual`)
        : { status: 'ok', at: now }
    }
    case 'unbuyableProducts': {
      // Variants inherit sales channels and categories from their parent.
      const none = (field: string): Filter => and(eq(`${field}.id`, null), eq(`parent.${field}.id`, null))
      const n = valueOf(
        await count(call, 'product', [...sellable, range('stock', { gt: 0 }), or(none('visibilities'), none('categories'))]),
      )
      return n ? found(now, n, `${n} in-stock products in no sales channel or category`) : { status: 'ok', at: now }
    }
  }
}

/** Runs one check. Never rejects: anything that stops it is reported as an error result. */
export async function runCheck(call: McpCall, id: HealthCheckId, now: number): Promise<HealthResult> {
  try {
    return await evaluate(call, id, now)
  } catch (e) {
    return { status: 'error', at: now, error: String((e as Error)?.message ?? e).slice(0, 80) }
  }
}
