# "What needs me today" dashboard — design

Status: draft, awaiting approval · 2026-12-22

## Intent

A merchant using the Shopware plugin in Claude Code wants to see, at a glance and without asking, what in their shop is waiting on them. It is a to-do list with numbers, not a report: every count is something they would act on, and zero is good news. Follow-up work ("show me the 3 old ones", "approve those reviews") stays in the chat through the existing skills.

## Goals

- Always-visible indicators inside Claude Code, refreshed automatically, grouped by category.
- The merchant picks the form: a side **pane**, a one-line **band** above the prompt, both, or off.
- Costs no model tokens: the numbers come from direct MCP calls, not from Claude.

## Non-goals

- Revenue, bestsellers, period comparisons ("how is the shop doing"): the existing `reporting-shopware-sales-figures` skill covers them; a later feature may add that view.
- Acting from the dashboard (approve, ship): it only counts. Actions go through the chat.
- Other AI tools: mods are Claude Code only. Other harnesses keep working without the dashboard.

## Anti-goals

- A dashboard that shows a wrong count with confidence. A failed or denied query shows `?` with the reason, never `0`.
- Noise on quiet days: a category where everything is zero collapses to one line.
- Breaking the plugin for shops whose integration lacks the new privileges: missing privilege degrades that one indicator, nothing else.

## Indicators

Revised 2026-12-22 after a live test and research on Shopify Home, WooCommerce and Magento admin to-do lists (maintainer approved the full proposal).

| Category | Indicator | Counts | Hint (pane, shown when > 0) | Band |
|---|---|---|---|---|
| 📦 Orders | To ship | Not cancelled, primary delivery `open`, payment `paid`/`paid_partially`/`authorized` or cash on delivery | `N waiting > 2 days` | yes |
| 📦 Orders | Returns to refund | Primary delivery `returned`/`returned_partially`, payment `paid`/`paid_partially` | returned, still marked paid | yes |
| 💳 Payments | To capture | Not cancelled, payment `authorized` | authorizations expire after ~7 days | yes |
| 💳 Payments | Awaiting payment | Not cancelled, payment `open`/`reminded`/`unconfirmed`, ordered in the last 14 days | orders from the last 14 days | no (informational) |
| 💳 Payments | Unpaid > 14 days | Same payment states, ordered more than 14 days ago | cancel to free up stock | yes |
| 💳 Payments | Failed (7 days) | Not cancelled, payment `failed`, ordered in the last 7 days | — | yes |
| 💳 Payments | Chargebacks (30 days) | Payment `chargeback`, transaction updated in the last 30 days | answer before the bank's deadline | yes |
| 🏷️ Catalog | Oversold | Active sellable products (variants included, parents excluded), stock < 0 | stock below zero | yes |
| 🏷️ Catalog | Out of stock | Same set, stock = 0 | — | yes |
| 🏷️ Catalog | Low stock (≤ T) | Same set, 0 < stock ≤ T, T = setting `low_stock_threshold`, default 3 | — | yes |
| 👥 Customers | Reviews to approve | `product_review.status` = false | — | yes |
| 👥 Customers | Business account requests | `customer.requestedGroupId` set; shown only when a `customer_group` has `registrationActive` (if that check is denied, shown anyway) | sign-ups for a customer group such as wholesale | yes |

"Payment state" is the order's primary transaction, "delivery" its primary delivery. Not countable in core Shopware, so left out: abandoned carts, customer messages, fraud scores.

## Approaches considered

- **A. Side pane** (`$.ui.open` + `ui.render` on `Pane`): full categorised view, refresh button. Needs ~144 columns to open by itself; opened by command it fits any width.
- **B. Band above the prompt** (`ui.render` on `AbovePrompt`): one line, e.g. `📦 12 to ship · 💳 5 unpaid · ⚠ 1 failed · 🏷️ 4 out · ⭐ 7 reviews`. Fits narrow terminals; loses categories.
- **C. Chat-only skill**: no code, works in every harness; not always visible.

**Picked: A and B, user-selectable** (maintainer's decision). C rejected because "always visible" is the point.

Packaging, also the maintainer's decision: **inside the existing `shopware` plugin**, not a separate `shopware-dashboard` plugin. Accepted trade-offs: `claude plugin validate --strict` reports the hooks module as a note the directory reviews separately, so strict validation of the plugin no longer passes (see Checks); the plugin's directory listing now depends on the directory's review of mod code.

## Design

### Shape

The Shopware plugin gains a hooks module (a Claude Code "mod") inside `plugins/shopware/`:

- `plugins/shopware/hooks/hooks.json` → `{ "modules": ["./dashboard.tsx"] }`
- `plugins/shopware/hooks/dashboard.tsx` — the module
- `plugins/shopware/types/index.d.ts` — `$.state` contract (last snapshot, last refresh time, errors)
- `plugins/shopware/hooks/dashboard.test.tsx` — `claude plugin test` check

### Setting

New `userConfig` field in `plugin.json`:

```json
"dashboard_view": {
  "type": "string",
  "title": "Dashboard view",
  "description": "What needs you today: band above the prompt, side pane, both, or off",
  "options": ["band", "pane", "both", "off"],
  "default": "band"
}
```

Second field, `low_stock_threshold`: number, title "Low stock threshold", default 3.

Changing either in the config menu reloads the module. *My call:* default `band` — unobtrusive, fits any width; the pane is one command away.

### Behaviour

- **Data:** `$.mcp.call` on the plugin's own `shopware` server, one count per indicator with `shopware-entity-aggregate` (count on `id`) or `shopware-entity-search` with `limit: 1` reading `_meta.total`, in parallel. Age hints are a second count with an added date range.
- **Refresh:** at `session.start`, then every 5 minutes (`$.clock`), and on demand. *My call:* fixed interval, no setting.
- **Command `/shop-today`:** opens the pane (any view except `off`), and refreshes. With `pane`/`both`, the pane also opens itself at session start when the terminal is wide enough.
- **Pane:** categories as in the sketch below, last-refresh time, refresh button. Zero-only categories collapse to `🏷️ Catalog · all good`.
- **Band:** non-zero indicators only, in category order; `✅ Nothing waiting` when all zero; `⚠ shop unreachable` when every call fails.
- **Errors:** per indicator. `missing_privilege` / allowlist denial → `?` with a one-line reason in the pane (e.g. "needs product_review:read"); the band skips the indicator. Connection failure → stale numbers kept, marked with their time.
- Works on `terminal` and `desktop` surfaces (`$.ui.resolve(e)`).

```
┌ Shop · today ─── ↻ 09:41 ┐
│ 📦 ORDERS                │
│   To ship ........ 12 (3)│
│   Unpaid .......... 5 (2)│
│   Failed payment .. 1    │
│ 🏷️ CATALOG · all good    │
│ 👥 CUSTOMERS             │
│   Reviews ......... 7    │
│   Group requests .. 2    │
└──────────────────────────┘
```

### Hints removed (revision 3)

The maintainer found the dim hint lines (e.g. `14 waiting > 2 days`) made the pane harder to read: the pane shows one line per finding, and the indicator table's Hint column no longer applies. The aged count for To ship is dropped with it. Explanations live in the plugin README.

### Fixing findings (revision 2)

Maintainer picked approach A over direct one-click shop changes (B), so every change stays visible and confirmed. Each pane row with a count > 0 has a **Review** button; `/shop-fix <topic>` does the same from the prompt. Both send a prepared request as the merchant's own words (`$.prompt.submit`, `asUser`); Claude works it through with the plugin's skills and asks before each change. Capture, refunds and chargebacks are not done by a state change: the requests say so and point to the payment provider. Optional privileges to act: `product_review:update`, `customer:update`.

### Permissions and docs

- Integration role gains `product_review:read`. Every other filter (delivery and payment state via `state_machine_state`, `order_delivery`, `order_transaction`, `payment_method`, `customer`, `product`) uses entities the recommended role already reads. Indicators a shop's role can't read show `?` with the missing privilege.
- No new MCP tools: `shopware-entity-search` / `shopware-entity-aggregate` are already in the allowlist.
- Update `plugins/shopware/README.md` (role list, a "Dashboard" section with the setting and `/shop-today`), the `setting-up-shopware-for-mcp` skill if it lists privileges, and `CHANGELOG.md`.

### Checks

- `claude plugin test plugins/shopware`: mocked `$.mcp.call` → counts render in pane and band; a `missing_privilege` result shows `?`, never `0`; all-zero collapses.
- CI: keep `claude plugin validate --strict .`; run the two `plugins/shopware` validations without `--strict` (with a comment why). Mirror the change in both READMEs' development sections. *Builder check finding:* with a hooks module present, `--strict` fails on the directory-review note.
- `scripts/e2e.sh`: grant `product_review:read` to the provisioned integration; seeding reviews is optional.

## Constraints

- Shopware ≥ 6.7.16 (unchanged).
- Claude Code version with hooks modules / `$.mcp.call` — CI pins 2.1.353. *My call:* the README states the minimum Claude Code version for the dashboard; the rest of the plugin (skills, MCP) must keep working on older versions. The builder checks once whether an older CLI loads the plugin with the `modules` hooks file; if it errors, raise it before shipping.
- No commits or pushes without the maintainer's explicit ask.

## Left to the builder

- Exact Shopware criteria per indicator (how to express "latest transaction" and "not a parent product" efficiently; how to detect cash on delivery).
- Pane and band styling within the sketch above.
- Whether counts use `aggregate` or `search` + `_meta.total`, per indicator.
