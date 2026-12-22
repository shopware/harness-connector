import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { McpToolResult, On } from 'claude-code'

const NOW = Date.parse('2026-12-22T09:41:00Z')
const SURFACES = ['terminal', 'desktop'] as const
const CONFIG = { shopware_url: 'https://shop.test', shopware_access_key_id: 'SWIA', shopware_secret_access_key: 's' }
const SHOP_TODAY = {
  command: 'shop-today',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
} as const
const CHECKS_OFF = {
  check_stuck_orders: false,
  check_payment_failures: false,
  check_bestsellers_low_stock: false,
  check_bestsellers_unavailable: false,
  check_sales_drop: false,
  check_unbuyable_products: false,
}
// Health checks are off unless a test turns them on, so count tests see only count queries.
const view = (dashboard_view = 'band') => ({ options: { ...CONFIG, ...CHECKS_OFF, dashboard_view } })

const PANE = {
  plugin: 'shopware',
  component: 'Pane',
  requestId: 'shop-today',
  props: {
    title: 'Shop · today',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'shopware',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

type Counts = Partial<Record<string, number>>
/** Tells the aggregates apart by entity and filters, as the fake shop answers per indicator. */
function indicatorOf(args: Record<string, unknown>): string {
  const f = String(args.filters)
  if (args.entity === 'customer_group') return 'signupGroups'
  if (args.entity === 'product_review') return 'reviews'
  if (args.entity === 'customer') return 'businessRequests'
  if (args.entity === 'product') return f.includes('"lt":0') ? 'oversold' : f.includes('"gt":0') ? 'lowStock' : 'outOfStock'
  if (f.includes('"returned"')) return 'returnsToRefund'
  if (f.includes('"unconfirmed"')) return f.includes('"gte"') ? 'awaitingPayment' : 'staleUnpaid'
  if (f.includes('primaryOrderDelivery')) return 'toShip'
  if (f.includes('"chargeback"')) return 'chargebacks'
  if (f.includes('"failed"')) return 'failedPayments'
  if (f.includes('"unconfirmed"')) return f.includes('"gte"') ? 'awaitingPayment' : 'staleUnpaid'
  return 'toCapture'
}

function engine(
  on: On,
  answer: (args: Record<string, unknown>) => unknown,
  onOpen = () => {},
  store = new Map<string, unknown>(),
  sleepEnds = (_ms: number) => false, // by default a sleep never ends: shop calls never time out
) {
  const calls: Record<string, unknown>[] = []
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:shopware:shopware' } }))
  on('mcp.call', async (_, e) => {
    calls.push(e.args)
    return { value: (await answer(e.args)) as McpToolResult }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => {
    onOpen()
    return { value: { isPlaced: true } }
  })
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => new Promise(() => {}))
  on('clock.after', () => ({ value: undefined }))
  on('clock.sleep', (_, e) => (sleepEnds(e.ms) ? { value: undefined } : new Promise(() => {})))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return calls
}

const counts = (c: Counts) => (args: Record<string, unknown>) => {
  const n = c[indicatorOf(args)] ?? (indicatorOf(args) === 'signupGroups' ? 1 : 0)
  return { isError: false, content: [], structuredContent: { aggregations: { n: { count: n } } } }
}

/** Starts the session and waits for its first refresh (joined through the command). */
async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(SHOP_TODAY)
}

async function texts($: Engine, target: typeof PANE | typeof BAND, surface: (typeof SURFACES)[number]): Promise<string> {
  const ui = target === PANE ? await $.ui.mount({ ...PANE, surface }) : await $.ui.mount({ ...BAND, surface })
  const all = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return all.map(t => t.text).join('\n')
}

test('band lists non-zero indicators', view(), async ($, on) => {
  engine(on, counts({ toShip: 12, reviews: 7 }))
  await start($)
  for (const s of SURFACES) {
    expect(await texts($, BAND, s)).toContain('📦 12 to ship · ⭐ 7 reviews')
  }
})

test('band says nothing waiting', view(), async ($, on) => {
  engine(on, counts({}))
  await start($)
  for (const s of SURFACES) expect(await texts($, BAND, s)).toContain('✅ Nothing waiting')
})

test('band shows unreachable', view(), async ($, on) => {
  engine(on, () => {
    throw new Error('ECONNREFUSED')
  })
  await start($)
  for (const s of SURFACES) {
    const t = await texts($, BAND, s)
    expect(t).toContain('⚠ shop unreachable')
    expect(/\b0\b/.test(t)).toBe(false)
  }
})

test('pane collapses an all-zero category', view(), async ($, on) => {
  engine(on, counts({ toShip: 1, reviews: 2 }))
  await start($)
  for (const s of SURFACES) expect(await texts($, PANE, s)).toMatch(/Catalog · all good/)
})

test('pane shows ? for denied indicator', view(), async ($, on) => {
  engine(on, args =>
    args.entity === 'product_review'
      ? { isError: true, content: [], structuredContent: { error: { code: 'missing_privilege' } } }
      : counts({ toShip: 1 })(args),
  )
  await start($)
  for (const s of SURFACES) expect(await texts($, PANE, s)).toMatch(/\?\s+needs product_review:read/)
})

test('failed refresh keeps last snapshot', view(), async ($, on) => {
  let isDown = false
  engine(on, args => {
    if (isDown) throw new Error('ECONNREFUSED')
    return counts({ toShip: 3 })(args)
  })
  await start($)
  isDown = true
  await $.command.run(SHOP_TODAY)
  for (const s of SURFACES) {
    const t = await texts($, PANE, s)
    expect(t).toMatch(/To ship.*3/)
    expect(t).toMatch(/last refresh failed/)
  }
})

test('concurrent refreshes share one fetch', view(), async ($, on) => {
  const calls = engine(on, counts({ toShip: 1 }))
  await start($)
  const before = calls.length
  await Promise.all([
    $.command.run(SHOP_TODAY),
    $.command.run(SHOP_TODAY),
  ])
  expect(before).toBe(13) // 12 counts + 1 sign-up check
  expect(calls.length - before).toBe(13)
})

test('off makes no calls', view('off'), async ($, on) => {
  const calls = engine(on, counts({ toShip: 1 }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await start($)
  const ran = await $.command.run(SHOP_TODAY)

  expect(calls.length).toBe(0)
  expect(ran.text ?? '').toMatch(/dashboard is off/)
  expect(await texts($, BAND, 'terminal')).toBe('engine')
})

test('pane view opens the pane at start', view('pane'), async ($, on) => {
  let opened = 0
  engine(on, counts({}), () => (opened += 1))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(opened).toBe(1)
})

test('stale stored shape is declined', view(), async ($, on) => {
  on('state.get', () => ({ value: { value: { counts: 1 }, version: 1 } }))
  for (const s of SURFACES) expect(await texts($, PANE, s)).toMatch(/Loading|Orders/)
})

test('band never claims nothing waiting while a count is unknown', view(), async ($, on) => {
  engine(on, args =>
    args.entity === 'product_review'
      ? { isError: true, content: [], structuredContent: { error: { code: 'missing_privilege' } } }
      : counts({})(args),
  )
  await start($)
  for (const s of SURFACES) {
    const t = await texts($, BAND, s)
    expect(t).not.toContain('Nothing waiting')
    expect(t).toContain('? 1 unavailable')
  }
})

test('band marks stale numbers with their time', view(), async ($, on) => {
  let isDown = false
  engine(on, args => {
    if (isDown) throw new Error('ECONNREFUSED')
    return counts({ toShip: 3 })(args)
  })
  await start($)
  isDown = true
  await $.command.run(SHOP_TODAY)
  for (const s of SURFACES) expect(await texts($, BAND, s)).toMatch(/📦 3 to ship · ⚠ as of \d\d:\d\d/)
})

test('pane values line up in one column', view(), async ($, on) => {
  engine(on, counts({ toShip: 14, staleUnpaid: 75, outOfStock: 26, lowStock: 621, reviews: 11, toCapture: 2 }))
  await start($)
  const rows = (await texts($, PANE, 'terminal')).split('\n').filter(r => / \.\.+ /.test(r))
  const columns = new Set(rows.map(r => {
    const m = / \.{2,} /.exec(r)!
    return m.index + m[0].length
  }))

  expect(rows.length).toBe(12)
  expect(columns.size).toBe(1)
})

test('pane shows one line per finding, no hint lines', view(), async ($, on) => {
  engine(on, counts({ toShip: 14, oversold: 2, businessRequests: 2 }))
  await start($)
  const t = await texts($, PANE, 'terminal')

  expect(t).not.toContain('waiting > 2 days')
  expect(t).not.toContain('stock below zero')
  expect(t).not.toContain('sign-ups for a customer group')
})

test('pane hides business account requests when no group has sign-up', view(), async ($, on) => {
  engine(on, args => (indicatorOf(args) === 'signupGroups' ? counts({ signupGroups: 0 })(args) : counts({ reviews: 1 })(args)))
  await start($)
  expect(await texts($, PANE, 'terminal')).not.toContain('Business account requests')
})

test('pane names the low stock threshold from the setting', { options: { ...CONFIG, ...CHECKS_OFF, low_stock_threshold: 7 } }, async ($, on) => {
  const calls = engine(on, counts({ lowStock: 4 }))
  await start($)

  expect(await texts($, PANE, 'terminal')).toContain('Low stock (≤ 7)')
  expect(calls.some(a => String(a.filters).includes('"lte":7'))).toBe(true)
})

test('band leaves out awaiting payment', view(), async ($, on) => {
  engine(on, counts({ awaitingPayment: 5 }))
  await start($)
  expect(await texts($, BAND, 'terminal')).toContain('✅ Nothing waiting')
})

const SHOP_FIX = (args: string) => ({ ...SHOP_TODAY, command: 'shop-fix', args })
/** The /shop-fix prompt is queued on a timer: let pending work run until it arrives. */
async function until(isDone: () => boolean) {
  for (let i = 0; i < 200 && !isDone(); i++) await Promise.resolve()
}
function prompts(on: On) {
  const sent: { text: string; asUser?: boolean }[] = []
  on('prompt.submit', (_, e) => {
    const origin = e.origin as { asUser?: boolean }
    sent.push({ text: e.text, asUser: origin.asUser })
    return { text: e.text }
  })
  return sent
}

test('rows with findings have a Review button, zero rows none', view(), async ($, on) => {
  engine(on, counts({ staleUnpaid: 70, reviews: 11 }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key)
  await ui.unmount()

  expect(keys).toContain('fix-staleUnpaid')
  expect(keys).toContain('fix-reviews')
  expect(keys).not.toContain('fix-toShip')
})

test('pressing Review asks Claude as the merchant', view(), async ($, on) => {
  engine(on, counts({ staleUnpaid: 70 }))
  const sent = prompts(on)
  await start($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'fix-staleUnpaid' })
    await ui.unmount()
  }

  expect(sent.length).toBe(2)
  expect(sent[0]!.text).toMatch(/orders older than 14 days that are not shipped yet/i)
  expect(sent[0]!.text).toMatch(/ask me before/i)
  expect(sent[0]!.asUser).toBe(true)
})

test('/shop-fix <topic> asks Claude about that finding', view(), async ($, on) => {
  engine(on, counts({}))
  const sent = prompts(on)
  await start($)
  await $.command.run(SHOP_FIX('reviews'))
  await until(() => sent.length > 0)

  expect(sent.length).toBe(1)
  expect(sent[0]!.text).toMatch(/reviews waiting for approval/i)
})

test('/shop-fix without a known topic lists the topics', view(), async ($, on) => {
  engine(on, counts({}))
  const sent = prompts(on)
  await start($)
  const ran = await $.command.run(SHOP_FIX('nonsense'))

  expect(sent.length).toBe(0)
  for (const topic of ['ship', 'returns', 'capture', 'awaiting', 'unpaid', 'failed', 'chargebacks', 'oversold', 'out', 'low', 'reviews', 'accounts']) {
    expect(ran.text ?? '').toContain(topic)
  }
})

test('money requests send the merchant to the payment provider', view(), async ($, on) => {
  engine(on, counts({}))
  const sent = prompts(on)
  await start($)
  for (const topic of ['capture', 'returns', 'chargebacks']) await $.command.run(SHOP_FIX(topic))
  await until(() => sent.length >= 3)

  expect(sent.length).toBe(3)
  for (const p of sent) expect(p.text).toMatch(/payment provider/i)
})

test('low stock request uses the threshold', { options: { ...CONFIG, ...CHECKS_OFF, low_stock_threshold: 7 } }, async ($, on) => {
  engine(on, counts({}))
  const sent = prompts(on)
  await start($)
  await $.command.run(SHOP_FIX('low'))
  await until(() => sent.length > 0)
  expect(sent[0]!.text).toContain('7 or fewer')
})

test('categories are separated by a blank line', view(), async ($, on) => {
  engine(on, counts({ toShip: 1, toCapture: 1, reviews: 1 })) // Catalog collapses to one line
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = JSON.stringify(await ui.drawn())
  await ui.unmount()

  expect(drawn.match(/"marginTop":1/g)?.length).toBe(4)
})

// ---- Health checks ----

const HOUR = 3_600_000
const checksOn = (only: Partial<Record<keyof typeof CHECKS_OFF, boolean>> = {}, dashboard_view = 'band') => ({
  options: { ...CONFIG, ...CHECKS_OFF, ...only, dashboard_view },
})
/** Which health check a query belongs to; undefined for the dashboard's counts. */
function healthOf(args: Record<string, unknown>): string | undefined {
  const f = String(args.filters)
  if (args.entity === 'order_line_item' || (args.entity === 'product' && args.criteria)) return 'bestsellers'
  if (args.entity === 'product' && f.includes('visibilities')) return 'unbuyableProducts'
  if (args.entity === 'order' && f.includes('primaryOrderDelivery') && f.includes('orderDateTime') && !f.includes('"unconfirmed"')) return 'stuckOrders'
  if (args.entity === 'order' && f.includes('"failed"') && f.includes('"lt"')) return 'paymentFailuresRising'
  if (args.entity === 'order' && f.includes('"lt"') && !f.includes('primaryOrderTransaction')) return 'salesDrop'
  return undefined
}
const shop = (health: Partial<Record<string, number>>, c: Counts = {}) => (args: Record<string, unknown>) => {
  const h = healthOf(args)
  if (h === 'bestsellers') {
    return { isError: false, content: [], structuredContent: { aggregations: { p: { buckets: [] } }, result: [] } }
  }
  if (h) return { isError: false, content: [], structuredContent: { aggregations: { n: { count: health[h] ?? 0 } } } }
  return counts(c)(args)
}
const ranHealth = (calls: Record<string, unknown>[], id: string) => calls.filter(a => healthOf(a) === id).length
const seeded = (results: Record<string, unknown>, shopUrl = CONFIG.shopware_url) =>
  new Map<string, unknown>([['health', { shopUrl, results }]])
const allOk = (at: number) =>
  Object.fromEntries(
    ['stuckOrders', 'paymentFailuresRising', 'bestsellersLowStock', 'bestsellersUnavailable', 'salesDrop', 'unbuyableProducts'].map(
      id => [id, { status: 'ok', at }],
    ),
  )
const ALL_ON = {
  check_stuck_orders: true,
  check_payment_failures: true,
  check_bestsellers_low_stock: true,
  check_bestsellers_unavailable: true,
  check_sales_drop: true,
  check_unbuyable_products: true,
}
// The test runner has timers; the mod's own typings leave them out.
declare const setTimeout: (run: () => void, ms: number) => unknown
/** Checks run in the background after start: wait until the query count stops changing. */
async function settle(calls: Record<string, unknown>[]) {
  let last = -1
  for (let i = 0; i < 50 && calls.length !== last; i++) {
    last = calls.length
    for (let j = 0; j < 5; j++) await new Promise<void>(r => setTimeout(r, 0))
  }
}
const bare = ($: Engine) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

test('due checks run at start and show in the pane', checksOn({ check_stuck_orders: true }), async ($, on) => {
  const calls = engine(on, shop({ stuckOrders: 4 }))
  await start($)
  await settle(calls)
  const t = await texts($, PANE, 'terminal')

  expect(t).toContain('⛔ Stuck orders')
  expect(t).toMatch(/Stuck orders \.+ 4/)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Button' })).map(b => b.key)).toContain('health-stuckOrders')
  await ui.unmount()
})

test('results persist: a check that ran today is not run again', checksOn({ check_stuck_orders: true }), async ($, on) => {
  const calls = engine(on, shop({ stuckOrders: 4 }), () => {}, seeded({ stuckOrders: { status: 'ok', at: NOW - HOUR } }))
  await bare($)
  await settle(calls)
  expect(ranHealth(calls, 'stuckOrders')).toBe(0)
})

test('results from another shop are discarded', checksOn({ check_stuck_orders: true }), async ($, on) => {
  const old = { stuckOrders: { status: 'found', at: NOW - HOUR, count: 9, text: '9 orders not shipped after 3 days' } }
  const calls = engine(on, shop({}), () => {}, seeded(old, 'https://other.test'))
  await bare($)
  await settle(calls)

  expect(ranHealth(calls, 'stuckOrders')).toBe(1)
  expect(await texts($, PANE, 'terminal')).not.toContain('Stuck orders')
})

test('disabled check is neither run nor shown', checksOn({ check_sales_drop: true }), async ($, on) => {
  const old = { stuckOrders: { status: 'found', at: NOW - HOUR, count: 9, text: 'x' } }
  const calls = engine(on, shop({}), () => {}, seeded(old))
  await bare($)
  await settle(calls)

  expect(ranHealth(calls, 'stuckOrders')).toBe(0)
  expect(await texts($, PANE, 'terminal')).not.toContain('Stuck orders')
})

test('errors are retried after 15 minutes', checksOn({ check_stuck_orders: true, check_sales_drop: true }), async ($, on) => {
  const results = {
    stuckOrders: { status: 'error', at: NOW - 10 * 60_000, error: 'down' },
    salesDrop: { status: 'error', at: NOW - 16 * 60_000, error: 'down' },
  }
  const calls = engine(on, shop({}), () => {}, seeded(results))
  await bare($)
  await settle(calls)

  expect(ranHealth(calls, 'stuckOrders')).toBe(0)
  expect(ranHealth(calls, 'salesDrop')).toBe(5)
  expect(await texts($, PANE, 'terminal')).toMatch(/Stuck orders \.+ \?  down/)
})

test('refresh re-runs only checks with findings', checksOn({ check_stuck_orders: true, check_sales_drop: true }), async ($, on) => {
  const results = {
    stuckOrders: { status: 'found', at: NOW - HOUR, count: 4, text: '4 orders not shipped after 3 days' },
    salesDrop: { status: 'ok', at: NOW - HOUR },
  }
  const calls = engine(on, shop({ stuckOrders: 0 }), () => {}, seeded(results))
  await bare($)
  await settle(calls)
  expect(ranHealth(calls, 'stuckOrders')).toBe(0)

  await $.command.run(SHOP_TODAY)
  await settle(calls)
  expect(ranHealth(calls, 'stuckOrders')).toBe(1)
  expect(ranHealth(calls, 'salesDrop')).toBe(0)
  expect(await texts($, PANE, 'terminal')).toContain('Health · all good')
})

test('health all good collapses to one line', checksOn(ALL_ON), async ($, on) => {
  const calls = engine(on, shop({}), () => {}, seeded(allOk(NOW - HOUR)))
  await start($)
  await settle(calls)
  const t = await texts($, PANE, 'terminal')

  expect(t).toContain('🩺 Health · all good')
  expect(t).not.toContain('HEALTH')
})

test('checking… before first results', checksOn({ check_stuck_orders: true }), async ($, on) => {
  engine(on, () => new Promise(() => {})) // the shop never answers
  await bare($)
  expect(await texts($, PANE, 'terminal')).toContain('🩺 Health · checking…')
})

test('band shows critical and warning counts', checksOn(ALL_ON), async ($, on) => {
  const f = (text: string) => ({ status: 'found', at: NOW - HOUR, count: 1, text })
  const results = { ...allOk(NOW - HOUR), stuckOrders: f('a'), paymentFailuresRising: f('b'), salesDrop: f('c') }
  const calls = engine(on, shop({}), () => {}, seeded(results))
  await start($)
  await settle(calls)
  expect(await texts($, BAND, 'terminal')).toContain('🩺 2 critical · 🩺 1 warning')
})

test('/shop-fix stuck asks with the finding text', checksOn({ check_stuck_orders: true }), async ($, on) => {
  const results = { stuckOrders: { status: 'found', at: NOW - HOUR, count: 4, text: '4 orders not shipped after 3 days' } }
  const calls = engine(on, shop({ stuckOrders: 4 }), () => {}, seeded(results))
  const sent = prompts(on)
  await bare($)
  await settle(calls)
  await $.command.run(SHOP_FIX('stuck'))
  await until(() => sent.length > 0)

  expect(sent[0]!.text).toContain('4 orders not shipped after 3 days')
  expect(sent[0]!.text).toContain('Ask me before every change.')
})

test('/shop-fix lists health topics', checksOn(), async ($, on) => {
  engine(on, shop({}))
  await start($)
  const ran = await $.command.run(SHOP_FIX(''))
  for (const topic of ['stuck', 'failures', 'bestsellers-low', 'bestsellers-out', 'sales-drop', 'unbuyable']) {
    expect(ran.text ?? '').toContain(topic)
  }
})

test('off runs no checks', checksOn(ALL_ON, 'off'), async ($, on) => {
  const calls = engine(on, shop({}))
  await bare($)
  await settle(calls)
  expect(calls.length).toBe(0)
})

test('a health check that cannot run is not "Nothing waiting"', checksOn({ check_unbuyable_products: true }), async ($, on) => {
  // Recent enough not to be retried yet.
  const results = { unbuyableProducts: { status: 'error', at: NOW - 5 * 60_000, error: 'needs product_visibility:read' } }
  const calls = engine(on, shop({}), () => {}, seeded(results))
  await bare($)
  await settle(calls)
  const band = await texts($, BAND, 'terminal')

  expect(band).toContain('? 1 unavailable')
  expect(band).not.toContain('Nothing waiting')
})

test('a refresh during a running pass still re-runs findings', checksOn({ check_stuck_orders: true, check_sales_drop: true }), async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  const results = { stuckOrders: { status: 'found', at: NOW - HOUR, count: 4, text: '4 orders not shipped after 3 days' } }
  const answer = shop({})
  const calls = engine(on, async args => (healthOf(args) === 'salesDrop' ? gate.then(() => answer(args)) : answer(args)), () => {}, seeded(results))
  await bare($) // sales drop is due: the pass waits on it
  await settle(calls)
  await $.command.run(SHOP_TODAY)
  release()
  await settle(calls)

  expect(ranHealth(calls, 'stuckOrders')).toBe(1)
})

// ---- Slow or silent shops ----

const silent = () => new Promise(() => {})

test('a shop that never answers times out instead of freezing the dashboard', view(), async ($, on) => {
  engine(on, silent, () => {}, new Map(), ms => ms === 30_000)
  await bare($)
  await $.command.run(SHOP_TODAY) // would wait forever on the stuck refresh

  expect(await texts($, BAND, 'terminal')).toContain('shop unreachable')
})

test('/shop-today answers while a slow refresh is still running', view(), async ($, on) => {
  engine(on, silent, () => {}, new Map(), ms => ms === 8_000)
  await bare($)
  const ran = await $.command.run(SHOP_TODAY)

  expect(ran.text ?? '').toContain('Refreshing')
})

