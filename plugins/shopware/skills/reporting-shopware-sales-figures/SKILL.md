---
name: reporting-shopware-sales-figures
description: >
  Computes Shopware sales figures: revenue, order counts, bestsellers and
  period comparisons from aggregate or paged order data. Use when the user asks
  for Shopware sales figures: "revenue last month", "how many orders this
  week", "best-selling products", "top 10 products", "compare this month to
  last month", "average order value", "Umsatz letzten Monat", "Bestseller" or
  "Anzahl Bestellungen".
metadata:
  version: "1.0.0"
---

# Reporting Shopware sales figures

Follow `using-shopware-mcp` for Shopware data and tool notes.

## Definitions

- "Last month" means the previous calendar month; "last 30 days" means today minus 30 days until today.
- Revenue excludes cancelled orders (`stateMachineState.technicalName` = `cancelled`) and includes unpaid orders unless the merchant asks otherwise.
- Revenue means `amountTotal` (gross, incl. tax and shipping). Net is `amountNet`.
- One total per currency. Never add different currencies together, never convert.

Date and state filter used below, for August 2026:

```json
[
  {"type":"range","field":"orderDateTime","parameters":{"gte":"2026-08-01","lt":"2026-09-01"}},
  {"type":"not","operator":"OR","queries":[{"type":"equals","field":"stateMachineState.technicalName","value":"cancelled"}]}
]
```

## Revenue for a period

If `merchant-revenue-report` is in the available tool list, call it with the period and grouping (day, week, month).

Otherwise use `shopware-entity-aggregate`: put the date/state filter above in `filters`, and a `terms` aggregation on `currencyId` with a nested `sum` on `amountTotal` in `aggregations`. Resolve each `key` (a currency id) to an ISO code with `shopware-entity-search` on `currency`.

Get the order count with a separate `count` aggregation on `id`, not from `_meta.total`.

Grouped by day, week or month: run one aggregated call per group (same filter, narrowed date range).

Fallback: if `shopware-entity-aggregate` fails, page through `order` with the same filter, `includes` limited to `amountTotal`, `amountNet`, `currencyId`, `orderDateTime`, and `limit` 500 until `_meta.total` is reached, summing per currency in memory; the count is `_meta.total` of a filtered search with `limit` 1. For more than 2,000 orders, `SwagMcpMerchantTools` has faster reports.

## Bestsellers

If `merchant-bestseller-report` is in the available tool list, call it with the period and N.

Otherwise use `shopware-entity-aggregate` on `order_line_item`: filter on `type` = `product`, a `range` on `order.orderDateTime`, and the cancelled-order `not` filter on `order.stateMachineState.technicalName`; use a `terms` aggregation on `productId` with a nested `sum` on `quantity`.

A `limit` on the `terms` aggregation truncates the bucket list without sorting it first, and a `sort`/`sorting` key errors with `Error while executing tool`. Omit `limit`, fetch all buckets, then sort by `qty.sum` descending and take the top N. Look up name and product number for the top N with `shopware-entity-search` on `product`.

Revenue per product uses the currency rule: first find the currencies present in the period (reuse the `per_currency` order aggregate from the Revenue section for the same date range). With exactly one currency, run a second `shopware-entity-aggregate` on `order_line_item` with the same period/type/cancelled filter plus `equalsAny` on `productId` for the top N ids, a `terms` aggregation on `productId` and a nested `sum` on `totalPrice`. With more than one currency, run that second aggregate once per currency (add an `equals` filter on `order.currencyId`) and report separate per-currency figures; if that is more than the question calls for, report quantity only and omit revenue because the period spans multiple currencies.

Safety check: if the number of buckets returned is suspiciously round (exactly 10, 25, 50, 100, 500 or similar) or the product catalog is large, the aggregate result may be truncated — page through `order_line_item` instead for an exact answer.

Fallback paging over `order_line_item`: same filter, `includes` limited to `productId`, `label`, `quantity`, `totalPrice`, `order.currencyId`, and sum per `(productId, currencyId)` in memory until `_meta.total`; never combine line items in different currencies into one total.

Default N = 10.

## Compare two periods

Run the same report for both periods and report per currency; never combine currencies into one comparison.
