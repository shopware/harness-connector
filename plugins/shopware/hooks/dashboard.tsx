import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { ASK, CATEGORIES, DEFAULT_LOW_STOCK, fetchSnapshot } from './counts'
import type { Indicator } from './counts'
import { HEALTH_CHECKS, isDue, runCheck } from './health'
import type { HealthCheck } from './health'
import type { Count, DashboardState, HealthCheckId, HealthResult, IndicatorId, McpCall } from '../types'

const PANE = 'shop-today'
const TITLE = 'Shop · today'
const EVERY_MS = 300_000
const HEALTH_EVERY_MS = 900_000
const CALL_TIMEOUT_MS = 30_000
// A command hook has 10 s: wait for the shop a little less, then answer anyway.
const COMMAND_WAIT_MS = 8_000

// Awaiting payment is left out: a recent order waiting for a bank transfer needs nothing from you.
const BAND_LABEL: Partial<Record<IndicatorId, string>> = {
  toShip: '📦 {n} to ship',
  returnsToRefund: '↩️ {n} to refund',
  toCapture: '💰 {n} to capture',
  staleUnpaid: '💳 {n} unpaid > 14d',
  failedPayments: '⚠ {n} failed',
  chargebacks: '🚩 {n} chargebacks',
  oversold: '🔻 {n} oversold',
  outOfStock: '🏷️ {n} out',
  lowStock: '📉 {n} low',
  reviews: '⭐ {n} reviews',
  businessRequests: '👥 {n} account requests',
}

// Change the tag when DashboardState changes: it declines what an earlier version stored.
const dashboard = atom(
  { plugin: 'shopware', key: 'dashboard' } as const,
  { health: {}, snapshot: null, lastError: null, refreshedAt: null } as DashboardState,
  { shape: 'dashboard-3' },
)

const valueOf = (c: Count | undefined) => (c && 'value' in c ? c.value : undefined)
const hhmm = (ms: number) => {
  const d = new Date(ms) // local time
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
let lowStock = DEFAULT_LOW_STOCK

const labelOf = (item: Indicator) => (item.id === 'lowStock' ? `${item.label} (≤ ${lowStock})` : item.label)
const healthLabel = (check: HealthCheck) => `${check.severity === 'critical' ? '⛔' : '⚠'} ${check.title}`
// Dot leaders to one column, so values line up whatever the label's length.
const row = (label: string, value: string) => {
  const labels = [...CATEGORIES.flatMap(c => c.items.map(labelOf)), ...HEALTH_CHECKS.map(healthLabel)]
  const width = Math.max(...labels.map(l => l.length)) + 2
  return `  ${label} ${'.'.repeat(width - label.length)} ${value}`
}
const message = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 80)

let inflight: Promise<void> | undefined
let checking: Promise<void> | undefined
let enabledChecks: readonly HealthCheck[] = []
let shopUrl = ''

const ITEMS = CATEGORIES.flatMap(c => c.items)
const fixText = (item: Indicator) => item.fix.replace('{T}', String(lowStock))
const healthText = (check: HealthCheck, result: HealthResult | undefined) =>
  result?.status === 'found'
    ? `${result.text}. Show me the details and help me fix it. ${ASK}`
    : `Check my shop for: ${check.title}. Show me what you find. ${ASK}`
const hasFinding = (r: HealthResult | undefined) => r?.status === 'found' || r?.status === 'error'

// Sent as the merchant's own request: Claude then works through it with the plugin's skills,
// showing each change before it is made.
function askClaude($: EngineInterface, text: string, consent?: string) {
  return $.prompt.submit({ text, asUser: true, ...(consent ? { consent } : {}) })
}

async function shopCall($: EngineInterface): Promise<McpCall> {
  const conn = await $.mcp.connect('shopware')
  if (!conn.isConnected) throw new Error(`shop not connected (${conn.reason})`)
  // ponytail: the timed-out call is abandoned, not cancelled; the shop may still finish it.
  return (tool, args) =>
    Promise.race([
      $.mcp.call(conn.server, tool, args),
      $.clock.sleep(CALL_TIMEOUT_MS).then(() => {
        throw new Error('the shop did not answer in 30 s')
      }),
    ])
}

type StoredHealth = { shopUrl: string; results: Partial<Record<HealthCheckId, HealthResult>> }

/**
 * Runs the enabled health checks that are due (or forced), one after another, keeping results
 * in the store so they survive the session. One run at a time: a call during a run joins it.
 */
function runDueChecks($: EngineInterface, force: ReadonlySet<HealthCheckId> = new Set()): Promise<void> {
  // A forced recheck asked during a run would be lost by joining it: run it after.
  if (checking && force.size) return checking.then(() => runDueChecks($, force))
  checking ??= (async () => {
    const stored = (await $.store.get('health')) as StoredHealth | undefined
    // Results from another shop (the Shop URL changed) are not this shop's.
    const results = stored?.shopUrl === shopUrl ? { ...stored.results } : {}
    const show = () => update($, dashboard, s => ({ ...s, health: { ...results } }))
    await show()
    let call: McpCall
    try {
      call = await shopCall($)
    } catch (e) {
      const reason = message(e)
      call = async () => {
        throw new Error(reason)
      }
    }
    for (const check of enabledChecks) {
      const now = await $.clock.now()
      if (!force.has(check.id) && !isDue(check, results[check.id], now)) continue
      results[check.id] = await runCheck(call, check.id, now)
      await $.store.set('health', { shopUrl, results } satisfies StoredHealth)
      await show()
    }
  })()
    .catch(() => {}) // a store or state write failed: the module is unloading
    .finally(() => (checking = undefined))

  return checking
}

/** Re-runs the checks currently showing a finding or an error, so a fixed problem clears. */
async function recheckFindings($: EngineInterface) {
  const { health } = await read($, dashboard)
  void runDueChecks($, new Set(enabledChecks.filter(c => hasFinding(health[c.id])).map(c => c.id)))
}

// One fetch at a time: a refresh asked during a running one joins it.
function refresh($: EngineInterface): Promise<void> {
  inflight ??= (async () => {
    try {
      const call = await shopCall($)
      const snapshot = await fetchSnapshot(call, await $.clock.now(), lowStock)
      await update($, dashboard, s => ({ ...s, snapshot, lastError: null, refreshedAt: snapshot.at }))
    } catch (e) {
      await update($, dashboard, s => ({ ...s, lastError: message(e) }))
    }
  })()
    .catch(() => {}) // the state write itself failed: the module is unloading
    .finally(() => (inflight = undefined))

  return inflight
}

export const register: Register = (on, options) => {
  const view = String(options.dashboard_view ?? 'band')
  const isOff = view === 'off'
  const hasBand = view === 'band' || view === 'both'
  const opensPane = view === 'pane' || view === 'both'
  lowStock = Number(options.low_stock_threshold ?? DEFAULT_LOW_STOCK)
  shopUrl = String(options.shopware_url ?? '')
  enabledChecks = isOff ? [] : HEALTH_CHECKS.filter(c => options[c.setting] !== false)
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'shop-today', description: 'Show what needs you today in your Shopware shop' })
    await $.command.register({
      name: 'shop-fix',
      description: 'Work through a dashboard finding with Claude, e.g. /shop-fix unpaid',
    })
    if (!isOff) {
      if (opensPane) void $.ui.open({ id: PANE, title: TITLE })
      void refresh($)
      $.clock.every(EVERY_MS, () => void refresh($))
      if (enabledChecks.length) {
        void runDueChecks($)
        $.clock.every(HEALTH_EVERY_MS, () => void runDueChecks($))
      }
    }

    return next(e)
  })

  on('command.run', { command: 'shop-today' }, async $ => {
    if (isOff) return { text: 'The shop dashboard is off. Turn it on in /plugin → shopware → Dashboard view.' }
    void $.ui.open({ id: PANE, title: TITLE })
    await recheckFindings($)
    const done = await Promise.race([refresh($).then(() => true), $.clock.sleep(COMMAND_WAIT_MS).then(() => false)])

    return { text: done ? 'Shop dashboard refreshed.' : 'Refreshing the shop dashboard: it updates when the shop answers.' }
  })

  on('command.run', { command: 'shop-fix' }, async ($, e) => {
    const topic = e.args.trim().toLowerCase()
    const item = ITEMS.find(i => i.topic === topic)
    const check = HEALTH_CHECKS.find(c => c.topic === topic)
    if (!item && !check) {
      const lines = [...ITEMS.map(i => [i.topic, i.label]), ...HEALTH_CHECKS.map(c => [c.topic, `Health: ${c.title}`])]
      return { text: `Usage: /shop-fix <topic>\n${lines.map(([t, l]) => `  ${t!.padEnd(16)} ${l}`).join('\n')}` }
    }
    const text = item ? fixText(item) : healthText(check!, (await read($, dashboard)).health[check!.id])
    // The host refuses prompt.submit inside command.run (2.1.352), with or without consent, though the
    // PromptSubmitArgs docs allow it: queue it for just after the hook returns. It then runs without consent.
    $.clock.after(0, () => void askClaude($, text))

    return { text: `Asking Claude about: ${item ? item.label : check!.title}` }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!hasBand || e.props.hasSurvey) return next(e)
    const { Text } = $.ui.resolve(e)
    const { snapshot, lastError, refreshedAt, health } = await read($, dashboard)

    if (!snapshot) return lastError ? <Text color="warning">⚠ shop unreachable</Text> : next(e)
    const foundOf = (severity: string) =>
      enabledChecks.filter(c => c.severity === severity && health[c.id]?.status === 'found').length
    const counts = CATEGORIES.flatMap(c => c.items).map(({ id }) => [id, snapshot.counts[id]] as const)
    const unknown = counts.filter(([, c]) => c && 'error' in c).length
    const parts = counts.flatMap(([id, c]) => {
      const n = valueOf(c)
      const label = BAND_LABEL[id]
      return n && label ? [label.replace('{n}', String(n))] : []
    })
    const healthUnknown = enabledChecks.filter(c => health[c.id]?.status === 'error').length
    if (unknown + healthUnknown) parts.push(`? ${unknown + healthUnknown} unavailable`)
    const critical = foundOf('critical')
    const warnings = foundOf('warning')
    if (critical) parts.push(`🩺 ${critical} critical`)
    if (warnings) parts.push(`🩺 ${warnings} warning${warnings === 1 ? '' : 's'}`)
    // Nothing waiting only when every count is known to be zero.
    const line = parts.length ? parts.join(' · ') : '✅ Nothing waiting'
    const stale = lastError && refreshedAt ? ` · ⚠ as of ${hhmm(refreshedAt)}` : ''

    return <Text>{line + stale}</Text>
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { snapshot, lastError, refreshedAt, health } = await read($, dashboard)
    const findings = enabledChecks
      .filter(c => hasFinding(health[c.id]))
      .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1))
    const newest = Math.max(0, ...enabledChecks.map(c => health[c.id]?.at ?? 0))

    return (
      <Box flexDirection="column">
        <Box gap="sm">
          <Text dimColor>{refreshedAt ? `↻ ${hhmm(refreshedAt)}` : 'Loading…'}</Text>
          <Button
            key="refresh"
            label="Refresh"
            onPress={() => {
              // Not awaited: a slow shop must not hold the press past its budget.
              void recheckFindings($)
              void refresh($)
            }}
          />
        </Box>
        {!snapshot && lastError && <Text color="warning">⚠ shop unreachable: {lastError}</Text>}
        {snapshot &&
          CATEGORIES.map(cat => {
            const rows = cat.items.flatMap(item => {
              const count = snapshot.counts[item.id]
              return count ? [{ item, count }] : [] // absent: does not apply to this shop
            })
            if (rows.every(r => valueOf(r.count) === 0)) {
              return (
                <Box marginTop={1}>
                  <Text>{`${cat.icon} ${cat.title} · all good`}</Text>
                </Box>
              )
            }

            return (
              <Box flexDirection="column" marginTop={1} mono>
                <Text bold>{`${cat.icon} ${cat.title.toUpperCase()}`}</Text>
                {rows.map(({ item, count }) => (
                  <Box gap="sm">
                    <Text>{row(labelOf(item), 'error' in count ? `?  ${count.error}` : String(count.value))}</Text>
                    {'value' in count && count.value > 0 && (
                      <Button
                        key={`fix-${item.id}`}
                        label="Review"
                        onPress={() => askClaude($, fixText(item), `Pressed Review on ${item.label}`)}
                      />
                    )}
                  </Box>
                ))}
              </Box>
            )
          })}
        {enabledChecks.length > 0 &&
          (findings.length ? (
            <Box flexDirection="column" marginTop={1} mono>
              <Text bold>{`🩺 HEALTH · ${hhmm(newest)}`}</Text>
              {findings.map(check => {
                const result = health[check.id]!
                return (
                  <Box gap="sm">
                    <Text>
                      {row(healthLabel(check), result.status === 'found' ? String(result.count) : `?  ${result.status === 'error' ? result.error : ''}`)}
                    </Text>
                    {result.status === 'found' && (
                      <Button
                        key={`health-${check.id}`}
                        label="Review"
                        onPress={() => askClaude($, healthText(check, result), `Pressed Review on ${check.title}`)}
                      />
                    )}
                  </Box>
                )
              })}
            </Box>
          ) : (
            <Box marginTop={1}>
              <Text>{enabledChecks.every(c => health[c.id]) ? '🩺 Health · all good' : '🩺 Health · checking…'}</Text>
            </Box>
          ))}
        {snapshot && lastError && <Text dimColor>last refresh failed: {lastError}</Text>}
      </Box>
    )
  })
}
