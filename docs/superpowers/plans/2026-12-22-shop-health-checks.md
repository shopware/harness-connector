# Shop Health Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Six deterministic shop health checks that run on their own cadence while Claude Code is open, persist between sessions, and show in the dashboard pane and band with Review and `/shop-fix` topics.

**Architecture:** `hooks/health.ts` defines the checks and evaluates each from Shopware MCP counts/aggregates through the same `McpCall` the counts use. `hooks/dashboard.tsx` schedules due checks (session start + every 15 min), keeps results in `$.store` (across sessions) mirrored into the `$.state` dashboard atom (for drawing), and renders a 🩺 HEALTH pane section and a band entry.

**Tech Stack:** Claude Code mod API (`claude-code`, `claude-code/testing`), Shopware MCP `shopware-entity-aggregate` / `shopware-entity-search`.

**Spec:** `docs/superpowers/specs/2026-12-22-shop-health-checks-design.md` (extends `docs/superpowers/specs/2026-12-22-shop-today-dashboard-design.md`)

**Mod API reference:** `/private/tmp/claude-501/bundled-skills/2.1.352/5368efe6d0a0aae1bba3fadad5385ce9/plugin-authoring/` (`types/claude-code.d.ts`: grep `store: {`, `'store.get'`). If gone, load the `plugin-authoring` skill.

## Global Constraints

- **No `git commit` / `git push`** — leave changes in the working tree.
- Checks only read the shop. No model calls.
- "Yesterday" = last whole UTC day. Daily due = last run on an earlier UTC day; weekly due = last run ≥ 7 days ago; an `error` result is due again after 15 minutes.
- Thresholds (constants): stuck > 3 days; failures yesterday ≥ 3 and ≥ 2× avg of 7 prior days; bestsellers = top 20 by quantity, last 30 days; low = 0 < stock ≤ max(1, qty30/30×7); sales drop = yesterday < 60 % of the same-weekday average of the previous 4 weeks, only when that average ≥ 5.
- A check that cannot run shows `?` with the reason, never "all good".
- Checks never block `session.start`; one run at a time, checks sequential.
- Settings: six `boolean` `userConfig` fields, default `true`. `dashboard_view = off` disables checks.
- `claude plugin test plugins/shopware`, strict `tsc`, and `claude plugin validate plugins/shopware` stay green after every task.

## Review Focus

1. **Shop URL changed** → stored results from the old shop are discarded, not shown. → Task 2, `results from another shop are discarded`.
2. **Check disabled in settings while it shows a finding** → the finding disappears and the check is not run. → Task 2, `disabled check is neither run nor shown`.
3. **Every check errors (shop down at start)** → HEALTH shows `?` rows, band shows no `🩺 all good`-style claim; retried 15 min later. → Task 2, `errors are retried after 15 minutes`.
4. **Bestseller aggregate returns no buckets (new shop, no orders)** → both bestseller checks `ok`, no product search with an empty id list. → Task 1, `no sales means no bestseller findings`.
5. **Refresh after fixing** → Refresh re-runs only checks showing a finding or error; `ok` checks are not re-queried. → Task 2, `refresh re-runs only checks with findings`.

---

## File Structure

| File | Responsibility |
|---|---|
| `plugins/shopware/hooks/health.ts` | `HEALTH_CHECKS`, `runCheck`, `isDue` |
| `plugins/shopware/hooks/health.test.ts` | Rule tests per check |
| `plugins/shopware/hooks/counts.ts` | Export `count`, filter helpers, `sellable`, `toShipFilters` for reuse (no behaviour change) |
| `plugins/shopware/types/index.d.ts` | `HealthCheckId`, `HealthResult`, `Severity`; `DashboardState.health` |
| `plugins/shopware/hooks/dashboard.tsx` | Scheduler, store, pane section, band entry, Review, `/shop-fix` topics |
| `plugins/shopware/hooks/dashboard.test.tsx` | Scheduling and display tests |
| `plugins/shopware/.claude-plugin/plugin.json` | Six `check_*` booleans |
| READMEs, CHANGELOG, spec status | Task 3 |

---

### Task 1: Health check rules

**Files:**
- Create: `plugins/shopware/hooks/health.ts`, `plugins/shopware/hooks/health.test.ts`
- Modify: `plugins/shopware/hooks/counts.ts` (exports only), `plugins/shopware/types/index.d.ts`

**Interfaces:**
- Consumes from `counts.ts` (add `export`, keep behaviour): `count(call, entity, filters): Promise<Count>`, `eq`, `not`, `any`, `range`, `or`, `and`, `sellable`, and a new `toShipFilters: Filter[]` that `queries().toShip` uses.
- Produces (types):

```ts
export type HealthCheckId =
  | 'stuckOrders' | 'paymentFailuresRising' | 'bestsellersLowStock'
  | 'bestsellersUnavailable' | 'salesDrop' | 'unbuyableProducts'
export type Severity = 'critical' | 'warning'
export type HealthResult =
  | { status: 'ok'; at: number }
  | { status: 'found'; at: number; count: number; text: string }
  | { status: 'error'; at: number; error: string }
```

- Produces (`health.ts`):

```ts
export type HealthCheck = {
  id: HealthCheckId; title: string; severity: Severity; cadence: 'daily' | 'weekly'
  setting: string   // userConfig key, e.g. 'check_stuck_orders'
  topic: string     // /shop-fix topic
}
export const HEALTH_CHECKS: readonly HealthCheck[]   // in spec table order
export function isDue(check: HealthCheck, last: HealthResult | undefined, now: number): boolean
export async function runCheck(call: McpCall, id: HealthCheckId, now: number): Promise<HealthResult> // never rejects: a thrown call becomes { status: 'error' }
```

Titles / settings / topics exactly: Stuck orders `check_stuck_orders` `stuck`; Payment failures rising `check_payment_failures` `failures`; Bestsellers low on stock `check_bestsellers_low_stock` `bestsellers-low`; Bestsellers unavailable `check_bestsellers_unavailable` `bestsellers-out`; Sales drop `check_sales_drop` `sales-drop`; Products nobody can buy `check_unbuyable_products` `unbuyable`. Severities and cadences from the spec table. Finding texts exactly as the spec table (`N`/`A` substituted, `A` rounded to one decimal).

Bestsellers: one `shopware-entity-aggregate` on `order_line_item` (`type = product`, `order.orderDateTime ≥ now−30 d`, not cancelled via `order.stateMachineState.technicalName`), aggregation `{ name: 'p', type: 'terms', field: 'productId', aggregation: { name: 'qty', type: 'sum', field: 'quantity' } }` with **no `limit`**; read `structuredContent.aggregations.p.buckets[].{ key, qty.sum }`; sort desc in code, top 20; then one `shopware-entity-search` on `product` with `equalsAny` on `id`, `limit: 20`, `associations: { parent: {} }`, reading `stock`, `active` (null → `parent.active`). Both bestseller checks call one shared helper; no caching between them.

- [ ] **Step 1: Write failing tests** in `health.test.ts` with the `recorder` pattern from `counts.test.ts`, `NOW = Date.parse('2026-12-22T09:00:00Z')`:
  - `stuck orders reuse the To ship filter, older than 3 days` — the call's filters contain every `toShipFilters` element and `"lt":"2026-12-19T09:00:00`; count 4 → `{ status: 'found', count: 4, text: '4 orders not shipped after 3 days' }`; count 0 → `ok`.
  - `payment failures fire only on a real rise` — yesterday filter `gte 2026-12-21T00:00:00`, `lt 2026-12-22T00:00:00`; (y=6, prior7=14) → found, text `6 failed yesterday vs. ~2/day`; (y=2, prior7=0) → ok (below 3); (y=4, prior7=21) → ok (< 2×3).
  - `bestsellers low on stock use a week of sales` — buckets qty30 = 60 (→ 14/week) for A, 30 (→ 7) for B; stocks A=10, B=8, C(qty 3 → min 1)=1 → found count 2 (A and C), text `2 bestsellers with under a week of stock`.
  - `bestsellers unavailable: inactive or no stock, inheriting active` — products: stock 0; active false; active null with parent.active false; active null with parent.active true and stock 5 → found count 3.
  - `only the top 20 bestsellers are looked at` — 25 buckets → the product search's `equalsAny` holds the 20 highest by `qty.sum`.
  - `no sales means no bestseller findings` — empty buckets → both checks `ok`, and no `product` call is made.
  - `sales drop compares the same weekday` — four weekday counts 10,10,10,10 and yesterday 5 → found `5 orders yesterday vs. ~10 usual`; yesterday 7 → ok; weekday avg 4, yesterday 0 → ok (below volume).
  - `unbuyable products judge variants by their parent` — filters contain `parent.visibilities.id` and `parent.categories.id` null checks and `sellable`; count 3 → found.
  - `a denied query is an error, not ok` — `missing_privilege` → `{ status: 'error', error: 'needs order:read' }`.
  - `a call that throws is an error` — `runCheck` resolves `{ status: 'error' }`.
  - `isDue` — daily: last at 2026-12-21T23:59Z → due at NOW; last at 2026-12-22T00:01Z → not due. Weekly: 6 d ago not due, 7 d due. Error 10 min ago not due, 16 min ago due. Undefined → due.
- [ ] **Step 2: Run** `claude plugin test plugins/shopware` — expected FAIL (`./health` missing).
- [ ] **Step 3: Implement** the exports in `counts.ts`, the types, and `health.ts`.
- [ ] **Step 4: Run** `claude plugin test plugins/shopware` (all pass, existing 37 included) and strict `tsc` (0 errors).
- [ ] **Step 5: Leave uncommitted.**

---

### Task 2: Scheduler, persistence, settings and display

**Files:**
- Modify: `plugins/shopware/hooks/dashboard.tsx`, `plugins/shopware/hooks/dashboard.test.tsx`, `plugins/shopware/.claude-plugin/plugin.json`, `plugins/shopware/types/index.d.ts`

**Interfaces:**
- Consumes: `HEALTH_CHECKS`, `isDue`, `runCheck` (Task 1).
- Produces: `DashboardState` gains `health: Partial<Record<HealthCheckId, HealthResult>>`; atom shape tag → `dashboard-3`. `$.store` key `health` = `{ shopUrl: string; results: Partial<Record<HealthCheckId, HealthResult>> }`.

Six `plugin.json` `userConfig` entries, each `{ "type": "boolean", "title": "Health check: <Title>", "description": "<cadence>, <severity>: <one line from the spec rule>", "default": true }`.

Behaviour:
- `runDueChecks($, force?: Set<HealthCheckId>)` — top-level, one in flight (join like `refresh`). Reads store; if `shopUrl` ≠ `options.shopware_url` start from `{}`. For each enabled check in order: run if `isDue` or in `force`; after each, write store and atom (so rows appear as they finish).
- `session.start`: after `void refresh($)`, `void runDueChecks($)`; `$.clock.every(900_000, () => void runDueChecks($))`. Nothing when view is `off`.
- Refresh button and `/shop-today`: also `void runDueChecks($, <ids whose result is found or error>)`.
- Pane: section after Customers, `marginTop={1}`, `mono`. Title `🩺 HEALTH · HH:MM` (newest `at`). Rows only for enabled checks with `found` (Critical first, then Warning) or `error`; row = existing `row(label, value)` with label `⛔ <title>` (critical) / `⚠ <title>` (warning) and value `count`; `?  <error>` for errors; Review button key `health-<id>`. No rows and every enabled check `ok` → `🩺 Health · all good`. Some enabled check has no result yet → `🩺 Health · checking…`. No enabled checks → no section.
- Band: append `🩺 N critical` / `🩺 N warnings` (count of found checks per severity; singular `1 warning`). Health errors do not count toward `? N unavailable`.
- Review / `/shop-fix <health topic>`: request `"<text>. Show me the details and help me fix it. ${ASK}"`; with no current finding: `"Check my shop for: <title>. Show me what you find. ${ASK}"`. `/shop-fix` usage lists health topics after the counts topics.

- [ ] **Step 1: Write failing tests** in `dashboard.test.tsx`. Extend `engine()` with `store.get` / `store.set` stand-ins backed by a `Map` (answer `{ value }`), and extend `indicatorOf`/`counts` so health calls get answers (identify `order_line_item` entity and the health filters). Tests:
  - `due checks run at start and show in the pane` — stuck count 4 → pane contains `⛔ Stuck orders` and `4`, Button `health-stuckOrders`.
  - `results persist: a check that ran today is not run again` — store pre-seeded `{ shopUrl, results: { stuckOrders: { status: 'ok', at: NOW − 1h } } }` → no stuck-orders query.
  - `results from another shop are discarded` — store seeded with `shopUrl: 'https://other.test'` and a `found` → that finding not shown; check runs.
  - `disabled check is neither run nor shown` — `check_stuck_orders: false` with a seeded `found` → no query, no row.
  - `errors are retried after 15 minutes` — seeded `error` 10 min old → not run at start; 16 min old → run.
  - `refresh re-runs only checks with findings` — seeded today: stuck `found`, sales `ok` → after `/shop-today`, a stuck query ran, no sales query.
  - `health all good collapses to one line` / `checking… before first results`.
  - `band shows critical and warning counts` — two critical found, one warning → band contains `🩺 2 critical · 🩺 1 warning`.
  - `/shop-fix stuck asks with the finding text` — seeded found → prompt contains `4 orders not shipped after 3 days` and `Ask me before every change.`
  - `off runs no checks` — `dashboard_view: 'off'` → no `order_line_item` or health query.
- [ ] **Step 2: Run** `claude plugin test plugins/shopware` — expected FAIL on the new tests only.
- [ ] **Step 3: Implement** in `dashboard.tsx`, `plugin.json`, types.
- [ ] **Step 4: Run** tests (all pass, 3 consecutive runs), strict `tsc`, `claude plugin validate plugins/shopware`, `claude plugin validate --strict .`.
- [ ] **Step 5: Manual check** (maintainer, `/reload-plugins`): HEALTH section appears within a minute; toggling a check in `/plugin` → shopware hides it.
- [ ] **Step 6: Leave uncommitted.**

---

### Task 3: Docs

**Files:** `plugins/shopware/README.md`, `CHANGELOG.md`, `plugins/shopware/skills/setting-up-shopware-for-mcp/SKILL.md`, spec status line.

- [ ] **Step 1:** README: add `product_visibility` to the Read privilege list (README and setup skill); new "Health checks" subsection under Dashboard: the six checks (title, cadence, severity, one line each), "run while Claude Code is open; one due while it was closed runs at the next start", the `Health check: …` switches, the new `/shop-fix` topics. CHANGELOG: one line under Unreleased → Added. Spec status → `approved, implemented`.
- [ ] **Step 2: Run** all validations and `claude plugin test plugins/shopware` — green.
- [ ] **Step 3: Leave uncommitted.**
