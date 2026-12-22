import type { Count, IndicatorId, McpCall, Snapshot } from '../types'

/**
 * `topic` names it in `/shop-fix <topic>`; `fix` is the request sent to Claude for it,
 * `{T}` standing for the low stock threshold.
 */
export type Indicator = { id: IndicatorId; label: string; topic: string; fix: string }

export const ASK = 'Ask me before every change.'
const PROVIDER = 'This happens in the payment provider, not by changing the payment state in Shopware: changing it here moves no money.'
export type Category = { title: string; icon: string; items: readonly Indicator[] }

export const CATEGORIES: readonly Category[] = [
  {
    title: 'Orders',
    icon: '📦',
    items: [
      { id: 'toShip', label: 'To ship', topic: 'ship', fix: `Show me the orders whose primary payment is paid, authorized or cash on delivery and whose delivery is still open (not shipped yet), oldest first, and help me mark them as shipped with their tracking numbers. ${ASK}` },
      { id: 'returnsToRefund', label: 'Returns to refund', topic: 'returns', fix: `Show me the returned orders whose payment is still marked as paid. Refunds are sent from the payment provider. ${PROVIDER} After I confirm I refunded an order there, mark its payment as refunded. ${ASK}` },
    ],
  },
  {
    title: 'Payments',
    icon: '💳',
    items: [
      { id: 'toCapture', label: 'To capture', topic: 'capture', fix: `Show me the orders whose payment is authorized but not captured, oldest first, with amount and payment method, and tell me which to capture first. Payments are captured in the payment provider. ${PROVIDER}` },
      { id: 'awaitingPayment', label: 'Awaiting payment', topic: 'awaiting', fix: 'Show me the orders from the last 14 days that are not cancelled and whose primary payment is open, reminded or unconfirmed, with payment method, amount and age.' },
      { id: 'staleUnpaid', label: 'Unpaid > 14 days', topic: 'unpaid', fix: `Show me the orders older than 14 days that are not shipped yet (delivery open), not cash on delivery, and whose primary payment is open, reminded or unconfirmed, with payment method and age. Help me decide which to remind and which to cancel to free up their stock. ${ASK}` },
      { id: 'failedPayments', label: 'Failed (7 days)', topic: 'failed', fix: 'Show me the orders from the last 7 days whose payment failed, with customer email and amount, so I can contact the customers.' },
      { id: 'chargebacks', label: 'Chargebacks (30 days)', topic: 'chargebacks', fix: `Show me the orders with a chargeback in the last 30 days, with amount, date and customer. Evidence for a chargeback is submitted in the payment provider. ${PROVIDER}` },
    ],
  },
  {
    title: 'Catalog',
    icon: '🏷️',
    items: [
      { id: 'oversold', label: 'Oversold', topic: 'oversold', fix: `Show me the active products with stock below zero and the open orders that contain them, and help me update their stock. ${ASK}` },
      { id: 'outOfStock', label: 'Out of stock', topic: 'out', fix: `Show me the active products that are out of stock and help me update their stock. ${ASK}` },
      { id: 'lowStock', label: 'Low stock', topic: 'low', fix: `Show me the active products with stock of {T} or fewer, lowest first, and help me update their stock. ${ASK}` },
    ],
  },
  {
    title: 'Customers',
    icon: '👥',
    items: [
      { id: 'reviews', label: 'Reviews to approve', topic: 'reviews', fix: `Show me the product reviews waiting for approval, one by one with product, rating and text, and help me approve or delete them. ${ASK}` },
      { id: 'businessRequests', label: 'Business account requests', topic: 'accounts', fix: `Show me the customers waiting for approval of their customer group request, with company and requested group, and help me accept or decline them. Tell me first that accepting here does not send Shopware's acceptance email. ${ASK}` },
    ],
  },
]

export const DEFAULT_LOW_STOCK = 3
const DAY = 86_400_000

export type Filter = Record<string, unknown>
export const eq = (field: string, value: unknown): Filter => ({ type: 'equals', field, value })
export const not = (q: Filter): Filter => ({ type: 'not', operator: 'AND', queries: [q] })
export const any = (field: string, value: string[]): Filter => ({ type: 'equalsAny', field, value })
export const range = (field: string, parameters: Record<string, unknown>): Filter => ({ type: 'range', field, parameters })
export const or = (...queries: Filter[]): Filter => ({ type: 'multi', operator: 'OR', queries })
export const and = (...queries: Filter[]): Filter => ({ type: 'multi', operator: 'AND', queries })

export const PAYMENT = 'primaryOrderTransaction.stateMachineState.technicalName'
const DELIVERY = 'primaryOrderDelivery.stateMachineState.technicalName'
const CASH_ON_DELIVERY = 'primaryOrderTransaction.paymentMethod.technicalName'
const UNPAID = ['open', 'reminded', 'unconfirmed']
export const notCancelled = not(eq('stateMachineState.technicalName', 'cancelled'))
// Variants usually store active and childCount as NULL and inherit active from their parent.
export const sellable = [
  or(eq('active', true), and(eq('active', null), eq('parent.active', true))),
  or(eq('childCount', 0), eq('childCount', null)),
]
/** Orders waiting to be shipped: paid, authorized or cash on delivery, delivery still open. */
export const toShipFilters: Filter[] = [
  notCancelled,
  eq(DELIVERY, 'open'),
  or(
    any(PAYMENT, ['paid', 'paid_partially', 'authorized']),
    eq(CASH_ON_DELIVERY, 'payment_cashpayment'),
  ),
]

type Query = {
  entity: string
  filters: Filter[]
  /** Count only when this finds something; a failed check counts anyway. */
  onlyIf?: { entity: string; filters: Filter[] }
}

function queries(now: number, lowStock: number): Record<IndicatorId, Query> {
  const ago = (days: number) => new Date(now - days * DAY).toISOString()

  return {
    toShip: { entity: 'order', filters: toShipFilters },
    returnsToRefund: {
      entity: 'order',
      filters: [any(DELIVERY, ['returned', 'returned_partially']), any(PAYMENT, ['paid', 'paid_partially'])],
    },
    toCapture: { entity: 'order', filters: [notCancelled, eq(PAYMENT, 'authorized')] },
    awaitingPayment: {
      entity: 'order',
      filters: [notCancelled, any(PAYMENT, UNPAID), range('orderDateTime', { gte: ago(14) })],
    },
    staleUnpaid: {
      entity: 'order',
      // Shipped orders on invoice terms are normally unpaid at 14 days; cancelling them frees no stock.
      filters: [
        notCancelled,
        any(PAYMENT, UNPAID),
        range('orderDateTime', { lt: ago(14) }),
        eq(DELIVERY, 'open'),
        not(eq(CASH_ON_DELIVERY, 'payment_cashpayment')),
      ],
    },
    failedPayments: {
      entity: 'order',
      filters: [notCancelled, eq(PAYMENT, 'failed'), range('orderDateTime', { gte: ago(7) })],
    },
    chargebacks: {
      entity: 'order',
      filters: [eq(PAYMENT, 'chargeback'), range('primaryOrderTransaction.updatedAt', { gte: ago(30) })],
    },
    oversold: { entity: 'product', filters: [...sellable, range('stock', { lt: 0 })] },
    outOfStock: { entity: 'product', filters: [...sellable, eq('stock', 0)] },
    lowStock: { entity: 'product', filters: [...sellable, range('stock', { gt: 0, lte: lowStock })] },
    reviews: { entity: 'product_review', filters: [eq('status', false)] },
    businessRequests: {
      entity: 'customer',
      filters: [not(eq('requestedGroupId', null))],
      onlyIf: { entity: 'customer_group', filters: [eq('registrationActive', true)] },
    },
  }
}

/** One count, or the reason it has none. Rejects only when the shop was not reached. */
export async function count(call: McpCall, entity: string, filters: Filter[]): Promise<Count> {
  const result = await call('shopware-entity-aggregate', {
    entity,
    filters: JSON.stringify(filters),
    aggregations: JSON.stringify([{ name: 'n', type: 'count', field: 'id' }]),
  })
  const data = (result.structuredContent ?? parseText(result.content)) as
    | { aggregations?: { n?: { count?: unknown } }; error?: { code?: string; message?: string } }
    | undefined

  if (result.isError || data?.error) {
    // The server's message names the exact privilege (often an associated entity's).
    const fallback = data?.error?.code === 'missing_privilege' ? `needs ${entity}:read` : 'query failed'
    return { error: (data?.error?.message || fallback).slice(0, 80) }
  }
  const n = data?.aggregations?.n?.count

  return typeof n === 'number' ? { value: n } : { error: 'unexpected answer' }
}

function parseText(content: readonly unknown[]): unknown {
  const block = content.find(b => (b as { type?: string }).type === 'text') as { text?: string } | undefined
  try {
    return block?.text ? JSON.parse(block.text) : undefined
  } catch {
    return undefined
  }
}

async function indicator(call: McpCall, q: Query): Promise<Count | undefined> {
  if (q.onlyIf) {
    const check = await count(call, q.onlyIf.entity, q.onlyIf.filters)
    if ('value' in check && check.value === 0) return undefined
  }
  return count(call, q.entity, q.filters)
}

export async function fetchSnapshot(call: McpCall, now: number, lowStock = DEFAULT_LOW_STOCK): Promise<Snapshot> {
  const all = queries(now, lowStock)
  const ids = Object.keys(all) as IndicatorId[]
  const settled = await Promise.allSettled(ids.map(id => indicator(call, all[id])))

  if (settled.every(s => s.status === 'rejected')) {
    throw (settled[0] as PromiseRejectedResult).reason
  }
  const counts: Snapshot['counts'] = {}
  settled.forEach((s, i) => {
    const value = s.status === 'fulfilled' ? s.value : { error: message(s.reason) }
    if (value) counts[ids[i]!] = value
  })

  return { at: now, counts }
}

const message = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 80)
