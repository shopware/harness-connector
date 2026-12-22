# Shop health checks — design

Status: approved, implemented · 2026-12-22 · extends `2026-12-22-shop-today-dashboard-design.md`

## Intent

The dashboard answers "what is waiting for me right now". Health checks answer "is something quietly going wrong?": a jump in failed payments, a bestseller about to run out, a product nobody can buy. Each check runs on its own schedule in the background while Claude Code is open, and appears in the dashboard only when it finds something, with a severity and a **Review** button that hands the finding to Claude.

The maintainer's reference was a "Shop health at a glance" screen (groups of checks with Daily/Weekly cadence and Critical/Warning/Opportunity badges). The idea was taken, the screen was not: results live in the existing pane and band.

## Goals

- Six checks (below), each with a fixed cadence and severity, run deterministically from Shopware MCP queries — no model calls, no tokens.
- Results and last-run times survive closing Claude Code; a check that was due while Claude was closed runs at the next session start.
- Findings appear in the pane's new **🩺 HEALTH** section and as a short band entry; each finding has **Review** → prepared request to Claude, as the existing rows do.
- Each check can be switched off in the plugin settings.

## Non-goals

- Running while Claude Code is closed (maintainer: "running only while Claude is open is fine"). No cloud schedule, no cron.
- Changing the shop. Checks only read; fixes go through **Review** and Claude's confirmations.
- Catalog quality / SEO ("Opportunity" group), configuration checks, failed emails, conversion: later or not possible in core Shopware.
- User-tunable thresholds; they are constants in code for now.

## Anti-goals

- A check that cannot run (denied privilege, shop down) must not read as "healthy": it shows `?` with the reason, like the counts.
- Noise: a rule that fires on tiny numbers (1 failed payment vs. an average of 0.3) teaches the merchant to ignore the section. Every comparison has a minimum volume.
- Startup cost: checks never block the session start or the 5-minute counts refresh.

## The six checks

Times are compared in UTC against Shopware's `orderDateTime`; "yesterday" is the last whole UTC calendar day. *My call* — the session clock's time zone is not reliably the shop's, and comparing a part of today against whole-day averages would fire late or never (builder check).

| Id | Title (pane) | Cadence | Severity | Rule (fires when …) | Finding text |
|---|---|---|---|---|---|
| `stuckOrders` | Stuck orders | daily | Critical | The **To ship** filter (paid/authorized or cash on delivery, delivery `open`, not cancelled) plus `orderDateTime` older than 3 days: count ≥ 1. *Reuse the To ship query, do not copy it.* | `N orders not shipped after 3 days` |
| `paymentFailuresRising` | Payment failures rising | daily | Critical | Failed (primary transaction `failed`) orders created **yesterday** (a whole UTC day) ≥ 3 **and** ≥ 2 × the daily average of the 7 days before it | `N failed yesterday vs. ~A/day` |
| `bestsellersLowStock` | Bestsellers low on stock | daily | Warning | Of the top 20 products by quantity sold in the last 30 days (not cancelled), those with 0 < stock ≤ 7 days of sales (`qty30 / 30 × 7`, at least 1): count ≥ 1 | `N bestsellers with under a week of stock` |
| `bestsellersUnavailable` | Bestsellers unavailable | daily | Critical | Of the same top 20, those inactive or with stock ≤ 0: count ≥ 1 | `N bestsellers can't be bought` |
| `salesDrop` | Sales drop | daily | Warning | Orders (not cancelled) yesterday < 60 % of the average for the same weekday over the previous 4 weeks, when that average ≥ 5 | `N orders yesterday vs. ~A usual` |
| `unbuyableProducts` | Products nobody can buy | weekly | Warning | Active sellable products (same variant-aware filter as the counts) with stock > 0 and no sales channel **or** no category, where a variant is judged by its own **or its parent's** `visibilities` / `categories` (variants inherit both): count ≥ 1 | `N in-stock products in no sales channel or category` |

"Top 20 bestsellers": `shopware-entity-aggregate` on `order_line_item`, `type = product`, `order.orderDateTime` in the last 30 days, order not cancelled, `terms` on `productId` with nested `sum` on `quantity`, all buckets (no `limit`, per the reporting skill), sorted in code. Then one `shopware-entity-search` on `product` for those ids (`stock`, `active`, `parentId`, `parent.active`; inherit `active` from the parent when null).

Overlap noted and accepted: `stuckOrders` and the "To ship" count look at the same orders; the count says how many, the check says some are late.

## Approaches considered

- **A. Deterministic checks inside the dashboard mod** — zero tokens, repeatable, testable; only coded rules. **Picked.**
- **B. Claude runs the checks on schedule** — catches uncoded oddities, but costs tokens each run, varies, untestable; wrong for alarms. Rejected.
- **C. Cloud scheduled task** — runs while closed; ruled out by the maintainer.

Switches: **plugin settings** (picked by the maintainer) over a `/shop-health` screen.

## Design

### Files

- `plugins/shopware/hooks/health.ts` — the six checks: `HEALTH_CHECKS: readonly HealthCheck[]` and `runCheck(call, check, now): Promise<HealthResult>`. Reuses `count` / filters from `counts.ts` (export what is needed; no copy).
- `plugins/shopware/hooks/dashboard.tsx` — scheduler, state, pane section, band entry, Review.
- `plugins/shopware/types/index.d.ts` — `HealthCheckId`, `HealthResult`, state contract.
- Tests: `hooks/health.test.ts` (rules), additions to `hooks/dashboard.test.tsx` (schedule, rendering).

### Types

```ts
type Severity = 'critical' | 'warning'
type HealthResult =
  | { status: 'ok'; at: number }
  | { status: 'found'; at: number; count: number; text: string }
  | { status: 'error'; at: number; error: string }
```

### Settings

Six `boolean` `userConfig` fields, default `true`, titled after the check: `check_stuck_orders`, `check_payment_failures`, `check_bestsellers_low_stock`, `check_bestsellers_unavailable`, `check_sales_drop`, `check_unbuyable_products`. `dashboard_view = off` disables checks too.

### Scheduling

- Last results in `$.store` under `health` (one object keyed by check id), so they survive sessions. *My call:* `$.store` is per user, not per shop; if the Shop URL changes, results are discarded (store the URL alongside).
- On `session.start` (after the counts refresh is kicked off, not awaited) and every 15 minutes (`$.clock.every`): run each enabled check that is due. **Daily** = its last run was on an earlier UTC day (so it runs once per UTC day and always sees a whole "yesterday"); **weekly** = its last run was 7 or more days ago. Checks run one after another, not in parallel, to keep load on the shop low; one in-flight run at a time, like `refresh`.
- A check that errors is retried at the next 15-minute tick, not after a full cadence.
- The pane's **Refresh** and `/shop-today` re-run the checks that currently show a finding or an error (so a fixed problem clears without waiting a day); checks that were `ok` are not re-run. *My call (builder check: findings would otherwise stay up to 7 days after a fix).*

### Display

- Pane: a **🩺 HEALTH** section after Customers, same spacing. Only `found` and `error` results are listed, Critical first: `  ⛔ Stuck orders ............. 4 [Review]` / `  ⚠ Sales drop ........ 12 [Review]` (the number is `count`; the finding text is not shown, per the maintainer's "no hint lines" preference), `?  <reason>` for errors. All checks `ok` → `🩺 Health · all good`. Never run yet → `🩺 Health · checking…`. Last run time of the section: the newest `at`, shown in the section title (`🩺 HEALTH · 07:12`).
- Band: `🩺 N critical` and/or `🩺 N warnings` appended when any `found`.
- `/shop-fix` gains one topic per check — `stuck`, `failures`, `bestsellers-low`, `bestsellers-out`, `sales-drop`, `unbuyable` — so band-only users (the default view) can act on a finding; with no finding the request still asks Claude to look. *My call (builder check).*
- Review: request built from the check: `"<finding text>. Show me the details and help me fix it. Ask me before every change."` — the finding text is used here, where Claude needs it.

### Permissions and docs

- `order_line_item:read` (bestsellers) and `product_visibility:read`, `category:read` (unbuyable) — `order_line_item`, `category` are already in the recommended role; add `product_visibility` to Read.
- README: a "Health checks" subsection (the six, cadence, severity, the settings, "runs while Claude Code is open"); CHANGELOG line.

## Constraints

- Same as the dashboard: Claude Code with mods, Shopware ≥ 6.7.16, no commits/pushes without the maintainer's ask.
- `shopware-entity-aggregate` `terms` buckets are unsorted and may be truncated by `limit`: never pass `limit`, sort in code.

## Left to the builder

- Exact DAL shapes for the line-item aggregate and the visibility/category "none" filters (`not` + `equals … null` on the association id, or `count` of the association — verify on the shop).
- The weekday-average query shape for `salesDrop` (four single-day counts are fine).
- Pane styling inside the sketch above.
