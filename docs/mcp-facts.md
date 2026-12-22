# MCP facts (verified against test shop, 2026-09-23, Shopware 6.7.13.0)

## Tool prefix in Claude

`mcp__plugin_shopware_shopware__<tool-name>`

This is the prefix when the plugin is loaded via `--plugin-dir` (as `scripts/e2e.sh` does, and as
end users load it). `mcp__shopware__<tool-name>` is a **different, narrower prefix that only
appears when Claude Code is started from inside this repo**, because the repo's own
`.mcp.json` is then also picked up as a project-scope MCP server named `"shopware"` — separate
from, and in addition to, the plugin's copy of the same server. That project-scope pickup was a
test artifact, not something an installed plugin exposes to its users, so the test harness now
`cd`s into a fresh `mktemp -d` directory before invoking `claude`, so the repo's `.mcp.json` is
never auto-loaded and only the plugin-provided server is present.

Verification predates the rename of the plugin from `shopware-ai-toolkit` to `shopware`. At that
time, from outside the repo with `--plugin-dir "$REPO"`, `--output-format json --verbose` showed
only the plugin-provided server `plugin:<plugin-name>:shopware` (`status: "pending"→"connected"`,
no `"shopware"`-only server present), a `ToolSearch` result listing
`mcp__plugin_<plugin-name>_shopware__shopware-entity-search` as a `tool_reference`, and a real
tool call to that exact name returning
`{"success":true,"data":[{"orderNumber":"10004","apiAlias":"order"}],"_meta":{"total":5,"page":1,"limit":1}}`.
The prefix follows the plugin name, so the renamed plugin exposes
`mcp__plugin_shopware_shopware__<tool-name>`; this prefix has not been re-verified after the rename.
The whole-server `--allowedTools` form worked with no permission prompt, so `mcp__<server>__*`
was not needed.

## Toolsets and tools

There is **no toolset concept**. All 14 tools are exposed directly at connection with no
enable/discovery step (confirmed: no `shopware-toolsets-list`, no `shopware-tool-search`, no
tool or resource with "toolset" in the name). One flat set:

- `shopware-entity-search`, `shopware-entity-read`, `shopware-entity-schema`,
  `shopware-entity-aggregate`, `shopware-entity-upsert`, `shopware-entity-delete`
- `shopware-media-upload`
- `shopware-order-state`
- `shopware-system-config-read`, `shopware-system-config-write`
- `shopware-theme-config`
- `swag-admin-users-admin-users`, `swag-admin-users-acl-roles`, `swag-admin-users-set-active`

Gating (per the server's own tool descriptions) is done by the authenticated integration's ACL
permissions at call time, not by any enable step.

## Parameters of tools used by skills

`shopware-entity-search`
```json
{
  "type": "object",
  "properties": {
    "entity": { "type": "string" },
    "criteria": { "type": "string", "default": "{}" },
    "limit": { "type": "integer", "default": 25 },
    "page": { "type": "integer", "default": 1 },
    "term": { "type": "string", "default": "" }
  },
  "required": ["entity"]
}
```
Description: search/filter entities via Admin API criteria JSON (passed as a **string**, not a
nested object). Returns `{success, data: [...], _meta: {total, page, limit}}`. `_meta.total` is
pagination metadata, not a reporting count — use `shopware-entity-aggregate` for sums/counts.

`shopware-entity-schema`
```json
{
  "type": "object",
  "properties": { "entity": { "type": "string" } },
  "required": ["entity"]
}
```
Returns entity field names/types — use before building criteria/payload for an unfamiliar entity.

`shopware-entity-aggregate` (spec did not mention this tool; it is real and needed for reporting)
```json
{
  "type": "object",
  "properties": {
    "entity": { "type": "string" },
    "aggregations": { "type": "string" },
    "filters": { "type": "string", "default": "[]" }
  },
  "required": ["entity", "aggregations"]
}
```

`shopware-entity-upsert`
```json
{
  "type": "object",
  "properties": {
    "entity": { "type": "string" },
    "payload": { "type": "string" },
    "dryRun": { "type": "boolean", "default": true }
  },
  "required": ["entity", "payload"]
}
```
`payload` is a JSON **string**. `dryRun` defaults to `true` — safe by default.

`shopware-entity-delete` (spec did not mention this tool; it is real)
```json
{
  "type": "object",
  "properties": {
    "entity": { "type": "string" },
    "ids": { "type": "string" },
    "dryRun": { "type": "boolean", "default": true }
  },
  "required": ["entity", "ids"]
}
```

`shopware-order-state`
```json
{
  "type": "object",
  "properties": {
    "orderId": { "type": "string", "default": "" },
    "orderNumber": { "type": "string", "default": "" },
    "orderAction": { "type": "string", "default": "" },
    "transactionAction": { "type": "string", "default": "" },
    "deliveryAction": { "type": "string", "default": "" },
    "dryRun": { "type": "boolean", "default": true }
  }
}
```
No fields are marked `required` in the schema itself; the tool description states at least one
order identifier (`orderNumber`/`orderId`) and at least one of `orderAction` /
`transactionAction` / `deliveryAction` are needed — enforced server-side, not by the schema.
`dryRun` defaults to `true`. No `trackingCodes` parameter (see "Tracking codes" below).

Other real tools not named in the spec's guess list, recorded for completeness:
`shopware-media-upload` (`url` required, `fileName`/`productId`/`mediaFolderId` optional),
`shopware-system-config-read`/`-write`, `shopware-theme-config`,
`swag-admin-users-admin-users`/`-acl-roles`/`-set-active`.

## Merchant tools installed?

Partially / by another name. There is no tool literally named "merchant" or discovered via a
`shopware-tool-search` (that tool does not exist). Domain-specific (non-generic-CRUD) tools that
exist:

- Orders: `shopware-order-state` (state transitions for order/transaction/delivery)
- Products: `shopware-media-upload` (attach media to a product)
- Customers: none — customer read/write goes entirely through the generic
  `shopware-entity-search` / `-read` / `-upsert` / `-delete` tools
- Admin/users: `swag-admin-users-admin-users`, `swag-admin-users-acl-roles`,
  `swag-admin-users-set-active` (these are admin-user management, not merchant/commerce tools)

So: order and product management have one dedicated helper tool each; everything else
(customers, categories, etc.) is done via the generic entity tools.

## Merchant tools toolset

N/A — there is no toolset/discovery-group mechanism on this server (see "Toolsets and tools").
All tools, including the order/media helpers above, are available immediately with no enable
step, gated only by the integration's ACL permissions.

## State machines

`order.state`: `open`, `in_progress`, `completed`, `cancelled`
- open --process--> in_progress; open --cancel--> cancelled
- in_progress --complete--> completed; in_progress --cancel--> cancelled
- completed --reopen--> open; cancelled --reopen--> open

`order_transaction.state`: `open`, `in_progress`, `unconfirmed`, `authorized`, `paid`,
`paid_partially`, `reminded`, `refunded`, `refunded_partially`, `chargeback`, `cancelled`,
`failed`

All 62 transitions, read directly from `shopware://state-machines` (from-state -> action ->
to-state):

```
open -> cancel -> cancelled
open -> remind -> reminded
reminded -> cancel -> cancelled
paid_partially -> remind -> reminded
paid_partially -> refund_partially -> refunded_partially
paid_partially -> refund -> refunded
paid_partially -> cancel -> cancelled
paid -> refund_partially -> refunded_partially
paid -> refund -> refunded
paid -> cancel -> cancelled
refunded_partially -> refund -> refunded
refunded_partially -> cancel -> cancelled
cancelled -> reopen -> open
cancelled -> refund -> refunded
cancelled -> refund_partially -> refunded_partially
in_progress -> reopen -> open
in_progress -> fail -> failed
in_progress -> cancel -> cancelled
in_progress -> paid -> paid
in_progress -> paid_partially -> paid_partially
failed -> reopen -> open
failed -> fail -> failed
failed -> paid -> paid
failed -> paid_partially -> paid_partially
open -> fail -> failed
reminded -> reopen -> open
paid_partially -> reopen -> open
paid -> reopen -> open
refunded_partially -> reopen -> open
open -> paid -> paid
open -> paid_partially -> paid_partially
in_progress -> authorize -> authorized
open -> authorize -> authorized
reminded -> authorize -> authorized
authorized -> paid -> paid
authorized -> paid_partially -> paid_partially
authorized -> fail -> failed
authorized -> cancel -> cancelled
paid -> chargeback -> chargeback
paid_partially -> chargeback -> chargeback
chargeback -> paid -> paid
chargeback -> paid_partially -> paid_partially
chargeback -> cancel -> cancelled
cancelled -> paid -> paid
open -> process_unconfirmed -> unconfirmed
reminded -> process_unconfirmed -> unconfirmed
failed -> process_unconfirmed -> unconfirmed
cancelled -> process_unconfirmed -> unconfirmed
paid_partially -> process_unconfirmed -> unconfirmed
unconfirmed -> paid -> paid
unconfirmed -> paid_partially -> paid_partially
unconfirmed -> fail -> failed
unconfirmed -> cancel -> cancelled
unconfirmed -> authorize -> authorized
unconfirmed -> reopen -> open
paid_partially -> paid -> paid
reminded -> paid -> paid
reminded -> paid_partially -> paid_partially
open -> process -> in_progress
paid_partially -> process -> in_progress
reminded -> process -> in_progress
failed -> process -> in_progress
```

`failed -> fail -> failed` is a genuine self-loop in the machine. `refunded` has no outgoing
transitions at all (terminal); `refunded_partially` is not terminal (can go to `refunded`,
`cancelled`, or `open`).

`order_delivery.state`: `open`, `shipped`, `shipped_partially`, `returned`,
`returned_partially`, `cancelled`
- open --ship--> shipped; open --ship_partially--> shipped_partially; open --cancel-->
  cancelled
- shipped --retour--> returned; shipped --retour_partially--> returned_partially; shipped
  --cancel--> cancelled; shipped --reopen--> open
- shipped_partially --ship--> shipped; --retour--> returned; --retour_partially-->
  returned_partially; --cancel--> cancelled; --reopen--> open
- returned/returned_partially --reopen--> open (returned_partially --retour--> returned)
- cancelled --reopen--> open

The resource also exposes `order_transaction_capture.state` and
`order_transaction_capture_refund.state`, not requested by the spec.

## Tracking codes

`shopware-order-state` does **not** accept tracking codes (no such parameter in its schema).
The `order_delivery` entity has a `trackingCodes` field (type `json`, per
`shopware-entity-schema`), so tracking codes must be set via
`shopware-entity-upsert` on entity `order_delivery` with a `trackingCodes` array in the payload.

## Aggregations

Yes. `shopware-entity-aggregate` (a separate tool from `shopware-entity-search`) returns
aggregations. Response shape observed for a sum aggregation on `order.amountTotal`:

```json
{"success": true, "data": {"aggregations": {"amount_total_sum": {"sum": 17813.479999999996}}}}
```

There is no `_meta` field on aggregate responses — `_meta.total` only appears on
`shopware-entity-search` and is pagination metadata, not a reporting count. Skills that need
sums/counts/averages must call `shopware-entity-aggregate`, not rely on `_meta` from
`shopware-entity-search`.

Further verified for the `shopware-reporting` skill (2026-09-23), all read-only, `filters` is a
JSON string holding a DAL filter array (same shape as `criteria.filter`), `aggregations` a JSON
string holding an array of aggregation definitions:

- **`count`**: `{"name":"order_count","type":"count","field":"id"}` on entity `order` with
  `filters:"[]"` returned `{"success":true,"data":{"aggregations":{"order_count":{"count":5}}}}`.
- **`terms` + nested `sum`**, currency: `{"name":"per_currency","type":"terms","field":"currencyId","aggregation":{"name":"revenue","type":"sum","field":"amountTotal"}}`
  on entity `order` returned one bucket per currency actually present:
  `{"success":true,"data":{"aggregations":{"per_currency":{"buckets":[{"key":"<currencyId>","count":5,"revenue":{"name":"revenue","sum":17813.48}}]}}}}`.
  Works as documented — nested terms+sum did not need a fallback.
- **`terms` + nested `sum`**, products: same shape with `field:"productId"` and the nested sum on
  `quantity`, run on entity `order_line_item` (filtered to `type = product`), returned one bucket
  per product actually sold, e.g. `{"key":"<productId>","count":2,"qty":{"name":"qty","sum":6}}`.
- **`limit` on a `terms` aggregation is accepted** and truncates the bucket list, but does **not**
  sort first — it is not usable for "top N by sum". Adding a `sort`/`sorting` key to the `terms`
  aggregation object made the whole call fail (`Error while executing tool`, no further detail in
  the response). Conclusion: fetch all buckets (omit `limit`), sort client-side by the nested
  aggregation's value, then take the top N.
- Test shop's actual order data (as opposed to configured sales-channel currencies) is much
  smaller than "Currencies in test shop" above implies: only 5 orders total, all `EUR`, all
  `completed`, dated 2026-03-18 to 2026-04-20. The 9-currency, 6-sales-channel setup describes
  channel *configuration*, not orders actually placed — no order in any non-EUR currency exists
  to test multi-currency aggregation output against real data.

## Currencies in test shop

Test shop has 6 sales channels; all default to EUR. Distinct currencies assigned across
channels (9): EUR, USD, GBP, PLN, CHF, SEK, DKK, NOK, CZK. Two channels ("Vent" and
"Headless") are multi-currency; the other four are EUR-only. (Channel/domain names are the
shop's internal labels, not hostnames — no real hostname is recorded here.)

Note: `shopware://sales-channels` itself did not expose currency data directly; the assistant
fell back to a `sales_channel` entity search with `currency`/`currencies` associations to get
this. Worth confirming in a later task whether that resource's shape is what skills should
actually rely on, or whether entity-search is the more reliable path for this fact.

## Differences from spec

- Tool prefix: the plugin-install prefix follows the plugin name, so the renamed plugin exposes
  `mcp__plugin_shopware_shopware__<tool>`. Before the rename, `--allowedTools` with the
  whole-server prefix worked with no permission prompt. `mcp__shopware__<tool>` only appears when
  Claude Code is run from inside this repo, because the repo's own `.mcp.json` is then additionally
  loaded as a separate project-scope server — that is a test artifact of running from the repo
  root, not something an installed plugin's users would see. The test harness runs from a
  `mktemp -d` directory outside the repo so only the plugin-provided server is present.
- No toolset/discovery mechanism exists (`shopware-toolsets-list`, "Enable every toolset")
  — all 14 tools are flat and available immediately. This part of the spec's plan does not
  apply to this server version.
- No `shopware-tool-search` tool exists — merchant-tool discovery by keyword search is not
  possible via a dedicated tool; the tool list must be enumerated directly (14 tools, fixed).
- The spec's guessed core tools (`shopware-entity-search`, `shopware-entity-upsert`,
  `shopware-order-state`, `shopware-entity-schema`) are all real and match. Additionally real,
  not in the spec's guess list: `shopware-entity-read`, `shopware-entity-aggregate`,
  `shopware-entity-delete`, `shopware-media-upload`, `shopware-system-config-read/-write`,
  `shopware-theme-config`, `swag-admin-users-admin-users/-acl-roles/-set-active`.
- No dedicated "merchant" tools beyond `shopware-order-state` (orders) and
  `shopware-media-upload` (product media); customer/product/category work is generic
  entity-search/upsert. Skills should be written against the generic entity tools plus
  `shopware-order-state`, not against toolset-gated merchant tools.
- Shop version is Shopware **6.7.13.0**, not "6.7.14+" as assumed in task context. Recorded
  exactly as returned by `/api/_info/version`.
- `--setting-sources project` did not fully isolate the session from the user's other
  configured MCP servers/plugins (`/mcp` reported 23 servers total, 1 connected — the other
  22 are the user's personal `claude.ai` connectors in `needs-auth` state, not project
  config); it did not interfere with the shopware server itself or require a different flag,
  so the test harness was kept as specified.

## Response shapes (verified 2026-12-17, Shopware 6.7.x with toolsets)

No tool returned the exact version. Read-only calls via the test harness, after
`shopware-toolset-enable` for `entity`. The `{success, data, _meta}` envelope recorded above
(6.7.13.0, no toolsets) is gone on this shop; skills accept both.

- `shopware-entity-search` (`order`, includes `orderNumber`, limit 1):
  `{"result":[{"orderNumber":"10000","apiAlias":"order"}],"_meta":{"total":76,"page":1,"limit":1}}`
- `shopware-entity-upsert` with `"dryRun": true` (observed while testing PR #3, not re-run here):
  `{"result":[...],"_meta":{"dryRun":true}}`
- `shopware-entity-aggregate`, `count` on `order`, `filters:"[]"`:
  `{"aggregations":{"order_count":{"count":76}}}` (no `result`, no `_meta`)
- `shopware-entity-aggregate`, `terms` on `currencyId` with nested `sum` on `amountTotal`:
  `{"aggregations":{"per_currency":{"buckets":[{"extensions":[],"key":"b7d2554b0ce847cd82f3ac9bd1c0dfca","count":76,"revenue":{"extensions":[],"name":"revenue","sum":1928955.21}}]}}}`
- `shopware-entity-aggregate` on `order_line_item`, `terms` on `productId` (limit 2) with nested `sum` on `quantity`:
  `{"aggregations":{"top_products":{"buckets":[{"extensions":[],"key":"01a0818b54f371128e6d9141cb05beca","count":4,"qty":{"extensions":[],"name":"qty","sum":4}},{"extensions":[],"key":"01a240802cb17a5aa43288684c9e46f2","count":1,"qty":{"extensions":[],"name":"qty","sum":10}}]}}}`
- Error, `shopware-entity-search` on entity `does_not_exist`: a tool error (`isError`) with plain
  text, not JSON:
  `Entity "does_not_exist" not found. Use the shopware://entities resource for available entity names.`
