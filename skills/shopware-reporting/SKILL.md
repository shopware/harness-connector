---
name: shopware-reporting
description: >
  This skill should be used when the user asks for Shopware sales figures:
  "revenue last month", "how many orders this week", "best-selling products",
  "top 10 products", "compare this month to last month", "average order value",
  "Umsatz letzten Monat", "Bestseller" or "Anzahl Bestellungen".
metadata:
  version: "0.1.1"
---

# Reports

Follow `shopware-mcp-basics` for session setup, reading data and error handling. Reports are read-only: never call `shopware-entity-upsert`, `shopware-entity-delete`, `shopware-order-state` or any other write tool from this skill.

## Rules for every report

- State the exact period used, as dates. "Last month" means the previous calendar month; "last 30 days" means today minus 30 days until today.
- Exclude cancelled orders (`stateMachineState.technicalName` = `cancelled`) and say so. Include unpaid orders unless the merchant asks otherwise, and say so.
- Revenue means `amountTotal` (gross, incl. tax and shipping). Also give net (`amountNet`) when asked.
- One total per currency. Never add different currencies together, never convert.
- Say which method was used: aggregate tool, or paging through orders.

Date and state filter used below, for August 2026 (the same array goes in `shopware-entity-aggregate`'s `filters` string and in `shopware-entity-search`'s `criteria.filter`):

```json
[
  {"type":"range","field":"orderDateTime","parameters":{"gte":"2026-08-01","lt":"2026-09-01"}},
  {"type":"not","operator":"OR","queries":[{"type":"equals","field":"stateMachineState.technicalName","value":"cancelled"}]}
]
```

## Revenue for a period

If `merchant-revenue-report` is in the available tool list, call it with the period and grouping (day, week, month) and present its result under the rules above.

Otherwise, **preferred: `shopware-entity-aggregate`.** It is a separate tool from `shopware-entity-search`, with its own params: `entity`, `aggregations` (a JSON **string** holding an array), `filters` (a JSON **string** holding an array, default `"[]"`). Put the date/state filter above into `filters`, and a `terms` aggregation on `currencyId` with a nested `sum` on `amountTotal` into `aggregations`:

```json
{
  "entity": "order",
  "filters": "[{\"type\":\"range\",\"field\":\"orderDateTime\",\"parameters\":{\"gte\":\"2026-08-01\",\"lt\":\"2026-09-01\"}},{\"type\":\"not\",\"operator\":\"OR\",\"queries\":[{\"type\":\"equals\",\"field\":\"stateMachineState.technicalName\",\"value\":\"cancelled\"}]}]",
  "aggregations": "[{\"name\":\"per_currency\",\"type\":\"terms\",\"field\":\"currencyId\",\"aggregation\":{\"name\":\"revenue\",\"type\":\"sum\",\"field\":\"amountTotal\"}}]"
}
```

Verified response shape (one bucket per currency actually present):

```json
{"aggregations":{"per_currency":{"buckets":[
  {"extensions":[],"key":"<currencyId>","count":76,"revenue":{"extensions":[],"name":"revenue","sum":1928955.21}}
]}}}
```

`key` is the `currencyId`; `count` is the order count for that currency; `revenue.sum` is its total. Resolve each `key` to an ISO code with `shopware-entity-search` on entity `currency` (filter `equals` `id`, include `isoCode`). Never print the raw currency id to the merchant.

**Order count:** prefer a separate `shopware-entity-aggregate` call with a `count` aggregation (verified, shape below), not `_meta.total`. Combining a `count` aggregation with the `terms` aggregation above in one call is untested — use two calls, not one:

```json
{"aggregations": "[{\"name\":\"order_count\",\"type\":\"count\",\"field\":\"id\"}]"}
```

Response: `{"aggregations":{"order_count":{"count":76}}}`. `_meta` does not exist on aggregate responses. Older shops wrapped the same object as `{"success":true,"data":{"aggregations":...}}`; read `aggregations` from whichever level it is on.

**Fallback: paging**, if `shopware-entity-aggregate` fails or errors on this shop. Use `shopware-entity-search` on `order` with the same filter, `criteria.includes` limited to `amountTotal`, `amountNet`, `currencyId`, `orderDateTime`, `limit` 500, page until `_meta.total` is reached, sum per currency in memory. Order count then is `_meta.total` of a filtered search with `limit` 1. For more than 2,000 orders say it will take a moment, and suggest `SwagMcpMerchantTools` for faster reports.

Average order value: revenue ÷ count, per currency.

Grouped by day, week or month: run one aggregated call per group (same filter, narrowed date range), or group the paged orders by `orderDateTime` in the fallback.

## Bestsellers

If `merchant-bestseller-report` is in the available tool list, call it with the period and N.

Otherwise, **preferred: `shopware-entity-aggregate`** on entity `order_line_item`, with a `terms` aggregation on `productId` and a nested `sum` on `quantity`:

```json
{
  "entity": "order_line_item",
  "filters": "[{\"type\":\"equals\",\"field\":\"type\",\"value\":\"product\"},{\"type\":\"range\",\"field\":\"order.orderDateTime\",\"parameters\":{\"gte\":\"2026-08-01\",\"lt\":\"2026-09-01\"}},{\"type\":\"not\",\"operator\":\"OR\",\"queries\":[{\"type\":\"equals\",\"field\":\"order.stateMachineState.technicalName\",\"value\":\"cancelled\"}]}]",
  "aggregations": "[{\"name\":\"top_products\",\"type\":\"terms\",\"field\":\"productId\",\"aggregation\":{\"name\":\"qty\",\"type\":\"sum\",\"field\":\"quantity\"}}]"
}
```

Verified response shape, one bucket per product actually sold:

```json
{"aggregations":{"top_products":{"buckets":[
  {"extensions":[],"key":"<productId1>","count":4,"qty":{"extensions":[],"name":"qty","sum":4}},
  {"extensions":[],"key":"<productId2>","count":1,"qty":{"extensions":[],"name":"qty","sum":10}}
]}}}
```

Verified: a `limit` on the `terms` aggregation is accepted and truncates the bucket list, but does **not** sort it first, so it cannot be used to get "top N" — it just returns an arbitrary N buckets. A `sort`/`sorting` key on the `terms` aggregation errored (`Error while executing tool`, no further detail returned). So: omit `limit`, fetch all buckets, then sort by `qty.sum` descending yourself and take the top N. `key` is the `productId`; look up name and product number for the top N with `shopware-entity-search` on `product` (filter `equalsAny` `id`).

Revenue per product must follow the same currency rule as everywhere else in this skill (see "Rules for every report" above): `order_line_item.totalPrice` is in that line item's order currency, so a sum across orders in different currencies is not one real number. First find which currencies are actually present in the period — reuse the `per_currency` order aggregate from the Revenue section above, run for the same date range. If it has exactly one bucket (one currency), get revenue with a second `shopware-entity-aggregate` call on `order_line_item`: same period/type/cancelled filter, plus `equalsAny` on `productId` for the top N ids, with a `terms` aggregation on `productId` and a nested `sum` on `totalPrice` — this returns one revenue figure per product, in that one currency. If more than one currency is present, run that same second aggregate call once per currency (add an `equals` filter on `order.currencyId` each time), so each run yields one revenue-per-product figure in a single currency; report them as separate per-currency figures and never add the runs together. If running it once per currency is more than the merchant's question calls for, show quantity only for that period and say revenue is omitted because the period spans multiple currencies.

This "omit `limit`, fetch all buckets" approach was only verified with a small catalog (6 buckets came back, unlimited). Whether the server caps the bucket count for a `terms` aggregation on a large catalog is untested, and a silent cap would truncate the ranking without any error. **Safety check:** after the call, if the number of buckets returned is suspiciously round (exactly 10, 25, 50, 100, 500 or similar) or the merchant's product catalog is large, do not trust the result as complete — switch to the paging fallback below over `order_line_item` for an exact answer instead. Always state in the answer which method (aggregate or paging) actually produced the ranking.

**Fallback: paging**, if the aggregate call fails, or the safety check above says the bucket list may be truncated. Page through `order_line_item` with the same filter, `includes` limited to `productId`, `label`, `quantity`, `totalPrice`, `order.currencyId`, and add up per `productId` **and** `order.currencyId` together in memory (a keyed sum, e.g. `(productId, currencyId) -> {quantity, revenue}`) — never combine line items in different currencies into one running total. This always fetches every matching line item (via `_meta.total`), so it cannot be truncated the way an unbounded `terms` aggregation might be.

Show a table: rank, product number, name, quantity sold, revenue with currency. If the period has more than one currency, show one such table per currency (ranked separately), or the quantity-only table described above — never one table with revenue summed across currencies. Default N = 10, say so. If fewer products were sold than N, show all of them and say fewer than N were sold.

## Compare two periods

Run the same report for both periods. Show a table: metric, period A, period B, change, change in percent. Per currency — never combine currencies into one comparison row.
