# "What needs me today" Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An always-visible, categorised "what needs me today" dashboard (band above the prompt and/or side pane) inside the `shopware` Claude Code plugin, fed by direct MCP calls.

**Architecture:** A hooks module ("mod") in `plugins/shopware/hooks/`. `counts.ts` turns seven indicator definitions into Shopware MCP count calls and a `Snapshot`; `dashboard.tsx` refreshes the snapshot into `$.state` on session start, every 5 minutes and on `/shop-today`, and draws it as a band and/or pane according to the `dashboard_view` setting.

**Tech Stack:** Claude Code mod API (`claude-code`, `claude-code/testing`, TSX against `$.ui.resolve`), Shopware MCP tools `shopware-entity-search` / `shopware-entity-aggregate`.

**Spec:** `docs/superpowers/specs/2026-12-22-shop-today-dashboard-design.md`

**Mod API reference:** `/private/tmp/claude-501/bundled-skills/2.1.352/5368efe6d0a0aae1bba3fadad5385ce9/plugin-authoring/` — `reference.md`, `examples/pane.tsx`, `examples/band.tsx`, `examples/pane.test.tsx`, `types/claude-code.d.ts` (grep it). If that folder is gone, load the `plugin-authoring` skill to get the current path.

## Global Constraints

- **No `git commit`, no `git push`** — the maintainer commits. Every task ends with changes left in the working tree.
- Shopware ≥ 6.7.16 (unchanged).
- CI pins Claude Code 2.1.353; the mod must load and its tests pass on it.
- Setting `dashboard_view`: options `band`, `pane`, `both`, `off`; default `band`.
- Refresh: session start, every 5 minutes (300 000 ms), and `/shop-today`. No interval setting.
- Low stock: 0 < stock ≤ 10. Age hints: to ship > 2 days, unpaid > 7 days.
- A failed or denied count shows `?`, never `0`.
- Only new privilege: `product_review:read`. No new MCP tools.
- Everything outside the dashboard (skills, MCP connection) must keep working on Claude Code versions without mods.

## Review Focus

1. **Shop unreachable at first refresh** (no snapshot yet): band shows `⚠ shop unreachable`, pane shows the reason; no zeros. → Task 3, `band shows unreachable`.
2. **One indicator denied, others fine** (`missing_privilege` on `product_review`): only that row shows `?` with `needs product_review:read`; band skips it. → Task 2, `denied indicator is an error, others count`; Task 3, `pane shows ? for denied indicator`.
3. **Refresh fails after a good one:** previous numbers stay, marked with their time, not replaced by `?`. → Task 3, `failed refresh keeps last snapshot`.
4. **Overlapping refreshes** (timer fires while `/shop-today` refresh is in flight): one fetch at a time; the second call joins the first. → Task 3, `concurrent refreshes share one fetch`.
5. **`dashboard_view = off`:** no band, no pane, no MCP calls, `/shop-today` answers that the dashboard is off. → Task 3, `off makes no calls`.

---

## File Structure

| File | Responsibility |
|---|---|
| `plugins/shopware/hooks/hooks.json` | `{ "modules": ["./dashboard.tsx"] }` |
| `plugins/shopware/hooks/counts.ts` | Indicator definitions, categories, MCP calls, result parsing → `Snapshot` |
| `plugins/shopware/hooks/dashboard.tsx` | `register`: refresh loop, `/shop-today`, band and pane rendering |
| `plugins/shopware/types/index.d.ts` | Shared types + `PluginState['shopware']` contract |
| `plugins/shopware/hooks/counts.test.ts` | Count layer tests |
| `plugins/shopware/hooks/dashboard.test.tsx` | Band / pane / refresh tests |
| `plugins/shopware/.claude-plugin/plugin.json` | `dashboard_view` userConfig, `"types"` entry |
| `docs/mcp-contract.md` | Payload shapes and the older-CLI finding from Task 1 |
| READMEs, setup skill, CHANGELOG, CI, e2e | Task 4 |

---

### Task 1: Verify assumptions against a real shop and an older CLI

Throwaway probing; only the findings are kept (in `docs/mcp-contract.md`). Use the maintainer's configured shop or `scripts/e2e.sh --keep`.

**Files:**
- Modify: `docs/mcp-contract.md` (new section "Dashboard counts")

**Interfaces:**
- Produces for Task 2: the confirmed field paths and the shape of a count result (where `total` / the count lives in `structuredContent` for `shopware-entity-search` with `limit: 1` and for `shopware-entity-aggregate` with a `count` aggregation), and the `structuredContent.error.code` value for a denied entity.

- [ ] **Step 1: Confirm field paths** with `shopware-entity-schema` on `order`, `order_transaction`, `product`, `product_review`, `customer`:
  - `order.primaryOrderTransaction` and `order.primaryOrderDelivery` exist (6.7) — these stand for "latest transaction/delivery". If they don't, fall back to `transactions.stateMachineState.technicalName` and note the over-count ceiling.
  - Cash on delivery: `primaryOrderTransaction.paymentMethod.technicalName` = `payment_cashpayment`.
  - `product.childCount`, `product.stock`, `product.active`; `product_review.status`; `customer.requestedGroupId`.
- [ ] **Step 2: Record result shapes:** one `shopware-entity-search` (`limit: 1`, `total-count-mode` as needed) and one `shopware-entity-aggregate` (`count` on `id`) call; one call on `product_review` from an integration without `product_review:read`. Paste the trimmed JSON of each into the new contract section.
- [ ] **Step 3: Older CLI check.** Copy `plugins/shopware` to a temp dir, add `hooks/hooks.json` = `{ "modules": ["./x.ts"] }` and an empty `register`, run `npx @anthropic-ai/claude-code@<a version ≥ 3 months old> --plugin-dir <copy> -p "list shopware tools"`.
  Expected: skills and MCP tools still load. If the plugin fails to load, **stop and report to the maintainer** before Task 3 (spec constraint). Note the result and the minimum version that loads mods in the contract section.
- [ ] **Step 4: Leave uncommitted.**

---

### Task 2: Count layer

**Files:**
- Create: `plugins/shopware/types/index.d.ts`
- Create: `plugins/shopware/hooks/counts.ts`
- Test: `plugins/shopware/hooks/counts.test.ts`

**Interfaces:**
- Consumes: Task 1's field paths and result shapes.
- Produces (in `types/index.d.ts`, imported from `'../types'`):

```ts
export type IndicatorId =
  | 'toShip' | 'unpaid' | 'failedPayments'
  | 'outOfStock' | 'lowStock'
  | 'reviews' | 'groupRequests'
export type Count = { value: number; aged?: number } | { error: string }
export type Snapshot = { at: number; counts: Record<IndicatorId, Count> }
export type DashboardState = { snapshot: Snapshot | null; lastError: string | null; refreshedAt: number | null }
```

- Produces (in `counts.ts`):

```ts
export const CATEGORIES: readonly { title: string; icon: string; items: readonly { id: IndicatorId; label: string }[] }[]
export async function fetchSnapshot($: <the `$` type exported by 'claude-code'>, server: string): Promise<Snapshot>  // throws only when every call failed to reach the shop
```

Labels and order, exactly: 📦 Orders — `To ship`, `Unpaid`, `Failed payments`; 🏷️ Catalog — `Out of stock`, `Low stock`; 👥 Customers — `Reviews to approve`, `Group requests`.

Filters (use Task 1's confirmed paths; `S` = `primaryOrderTransaction.stateMachineState.technicalName`; every order indicator also has `not stateMachineState.technicalName = cancelled`):

| id | entity | filter | aged |
|---|---|---|---|
| toShip | order | `primaryOrderDelivery.stateMachineState.technicalName = open` and (`S ∈ {paid, paid_partially, authorized}` or payment method `payment_cashpayment`) | `orderDateTime < now − 2 d` |
| unpaid | order | `S ∈ {open, reminded}` | `orderDateTime < now − 7 d` |
| failedPayments | order | `S = failed` | — |
| outOfStock | product | `active = true`, `childCount = 0`, `stock ≤ 0` | — |
| lowStock | product | `active = true`, `childCount = 0`, `0 < stock ≤ 10` | — |
| reviews | product_review | `status = false` | — |
| groupRequests | customer | `requestedGroupId != null` | — |

All calls run in parallel (`Promise.all`); a `missing_privilege` result becomes `{ error: 'needs <entity>:read' }`, any other error `{ error: <short message> }`.

- [ ] **Step 1: Write failing tests** in `counts.test.ts`, mocking the engine's `mcp.call` with `on('mcp.call', (_, e) => ({ value: <result by e.args.entity> }))` (pattern of `examples/pane.test.tsx`):
  - `counts every indicator` — all calls return totals 1..7 → each `counts[id].value` matches; `toShip.aged` and `unpaid.aged` come from their second call.
  - `denied indicator is an error, others count` — `product_review` returns `isError: true`, `structuredContent.error.code = 'missing_privilege'` → `counts.reviews` equals `{ error: 'needs product_review:read' }`, the other six are numbers.
  - `every call failing throws` — all calls reject → `fetchSnapshot` rejects.
  - `low stock excludes zero` — assert the `lowStock` call's criteria contain a range `gt: 0, lte: 10` and `outOfStock` contains `lte: 0`.
- [ ] **Step 2: Run** `claude plugin test plugins/shopware` — expected FAIL (`fetchSnapshot` not defined).
- [ ] **Step 3: Implement** `CATEGORIES` and `fetchSnapshot` in `counts.ts`; types in `types/index.d.ts` with `declare module 'claude-code' { interface PluginState { shopware: { dashboard: Shaped<DashboardState> } } }`; add `"types": "./types/index.d.ts"` to `plugin.json`. Parse counts from `structuredContent` per Task 1, falling back to `JSON.parse` of the first text block.
- [ ] **Step 4: Run** `claude plugin test plugins/shopware` and `tsc -p plugins/shopware` — expected PASS, no type errors.
- [ ] **Step 5: Leave uncommitted.**

---

### Task 3: Dashboard mod — refresh, command, band, pane, setting

**Files:**
- Create: `plugins/shopware/hooks/hooks.json`
- Create: `plugins/shopware/hooks/dashboard.tsx`
- Modify: `plugins/shopware/.claude-plugin/plugin.json` (add `userConfig.dashboard_view`)
- Test: `plugins/shopware/hooks/dashboard.test.tsx`

**Interfaces:**
- Consumes: `CATEGORIES`, `fetchSnapshot`, `DashboardState` from Task 2.
- Produces: `export const register: Register`; state atom `{ plugin: 'shopware', key: 'dashboard' }` with `shape: 'dashboard-1'`; pane id `shop-today`; command `shop-today`.

`plugin.json` addition, exactly:

```json
"dashboard_view": {
  "type": "string",
  "title": "Dashboard view",
  "description": "What needs you today: band above the prompt, side pane, both, or off",
  "options": ["band", "pane", "both", "off"],
  "default": "band"
}
```

Behaviour:
- `session.start`: if view ≠ `off`: register command, resolve the server with `$.mcp.connect('shopware')` (use its `server`), refresh, start `$.clock.every(300_000, refresh)`; if view ∈ {`pane`,`both`} call `$.ui.open({ id: 'shop-today', title: 'Shop · today' })` without awaiting placement.
- `refresh()`: module-level in-flight promise — a call during a running fetch returns that promise. Success → `{ snapshot, lastError: null, refreshedAt: now }`. Failure → keep `snapshot`, set `lastError`.
- `command.run` `shop-today`: view `off` → `{ text: 'The shop dashboard is off. Turn it on in /plugin → shopware → Dashboard view.' }`; else open pane, refresh, `{ text: 'Shop dashboard refreshed.' }`.
- Band (`AbovePrompt`, only for `band`/`both`; `next(e)` when `e.props.hasSurvey`): non-zero numeric indicators as `<icon> <value> <short label>` joined by ` · ` (icon + short label per indicator: `📦 to ship`, `💳 unpaid`, `⚠ failed`, `🏷️ out`, `📉 low`, `⭐ reviews`, `👥 requests`); all zero → `✅ Nothing waiting`; no snapshot and `lastError` → `⚠ shop unreachable`.
- Pane (`Pane`, `requestId: 'shop-today'`): header `↻ HH:MM` from `refreshedAt` plus a `Refresh` button; per category a title row, then `label ........ value (aged)`; a category with all values 0 renders one row `<icon> <Title> · all good`; `{ error }` renders `?  <error>`; `lastError` with a snapshot adds a dim row `last refresh failed: <lastError>`.

- [ ] **Step 1: Write failing tests** in `dashboard.test.tsx`, looping `['terminal', 'desktop'] as const`, passing `{ options: { dashboard_view: … } }` to `test(...)`, and mocking `mcp.call`, `mcp.connect`, `command.register`, `ui.open`, `clock.every`:
  - `band lists non-zero indicators` — toShip 12, reviews 7, rest 0 → band text `📦 12 to ship · ⭐ 7 reviews`.
  - `band says nothing waiting` — all 0 → `✅ Nothing waiting`.
  - `band shows unreachable` — every `mcp.call` rejects → `⚠ shop unreachable`; no `0` anywhere.
  - `pane collapses an all-zero category` — catalog 0/0 → a Text matching `/Catalog · all good/`.
  - `pane shows ? for denied indicator` — reviews `{ error: 'needs product_review:read' }` → Text matching `/\?\s+needs product_review:read/`.
  - `failed refresh keeps last snapshot` — first refresh OK (toShip 3), second rejects → pane still shows `3`, plus `/last refresh failed/`.
  - `concurrent refreshes share one fetch` — run the `/shop-today` command twice without awaiting the first → the `order` count `mcp.call` hook ran 1× per indicator, not 2×.
  - `off makes no calls` — `dashboard_view: 'off'` → `mcp.call` hook never ran; band hook returns the engine's node; command text matches `/dashboard is off/`.
  - `stale stored shape is declined` — `state.get` returns `{ value: { counts: 1 }, version: 1 }` → pane renders without throwing (pattern of `examples/pane.test.tsx`).
- [ ] **Step 2: Run** `claude plugin test plugins/shopware` — expected FAIL (module missing).
- [ ] **Step 3: Implement** `hooks.json`, `dashboard.tsx`, the `plugin.json` userConfig.
- [ ] **Step 4: Run** `claude plugin test plugins/shopware`, `tsc -p plugins/shopware`, `claude plugin validate plugins/shopware` (without `--strict`) — expected PASS; validate reports only the directory-review note.
- [ ] **Step 5: Manual check** — maintainer restarts `claude --plugin-dir /Users/n.saliu/projects/harness-connector/plugins/shopware` (or `/reload-plugins`), sees the band, runs `/shop-today`, switches the view in `/plugin` → shopware.
- [ ] **Step 6: Leave uncommitted.**

---

### Task 4: Docs, permissions, CI, e2e

**Files:**
- Modify: `plugins/shopware/README.md` — add `product_review` to the Read privileges list; new section "Dashboard" (what it shows, `Dashboard view` setting with the four options, `/shop-today`, minimum Claude Code version from Task 1, `?` meaning a missing privilege); Contributing: validation without `--strict` for the plugin plus `claude plugin test plugins/shopware`.
- Modify: `README.md` (root) — same Development changes.
- Modify: `plugins/shopware/skills/setting-up-shopware-for-mcp/SKILL.md` — add `product_review:read` wherever privileges are listed.
- Modify: `CHANGELOG.md` — `Unreleased` → `Added: "What needs me today" dashboard (band/pane, /shop-today).`
- Modify: `.github/workflows/*.yml` — the two `plugins/shopware` validate lines lose `--strict`, with a YAML comment `# hooks module: --strict fails on the directory-review note`; add `- run: claude plugin test plugins/shopware` to `validate`.
- Modify: `scripts/e2e.sh` — grant `product_review:read` to the provisioned role.

- [ ] **Step 1: Make the edits above.**
- [ ] **Step 2: Run** `claude plugin validate --strict .`, `claude plugin validate plugins/shopware`, `claude plugin validate --profile directory plugins/shopware`, `claude plugin test plugins/shopware` — expected all pass.
- [ ] **Step 3: Run** `scripts/e2e.sh` — expected pass (needs Docker; skip and say so if unavailable).
- [ ] **Step 4: Leave uncommitted;** summarise the diff for the maintainer.
