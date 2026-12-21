---
name: shopware-orders
description: >
  This skill should be used when the user asks about Shopware orders: "show open
  orders", "find order 10042", "orders from jane@example.com", "unpaid orders",
  "mark order as shipped", "cancel order", "add tracking number", "reopen order",
  "offene Bestellungen", "Bestellung versenden" or "Bestellung stornieren".
metadata:
  version: "0.1.1"
---

# Orders

Follow `shopware-mcp-basics` for session setup, confirmation and error handling. Every state change or tracking update goes through its confirm-before-write protocol.

## Three separate states

Each order has three state machines. Know which one the merchant means.

| Machine | Field on order | Common states | Common actions |
|---|---|---|---|
| Order | `stateMachineState` | open, in_progress, completed, cancelled | `process`, `complete`, `cancel`, `reopen` |
| Payment | `transactions.stateMachineState` | open, paid, paid_partially, refunded, refunded_partially, cancelled, failed | `paid`, `paid_partially`, `refund`, `refund_partially`, `cancel`, `reopen` |
| Delivery | `deliveries.stateMachineState` | open, shipped, shipped_partially, returned, returned_partially, cancelled | `ship`, `ship_partially`, `retour`, `retour_partially`, `cancel`, `reopen` |

"Shipped" means the delivery, "paid" means the payment, "cancel the order" means the order machine. These are the common transitions, not the full set — when in doubt, read `shopware://state-machines` for the valid transitions from the current state.

## Show one order

If a `merchant-*` tool for orders is in the available tool list, call it with the order number.

Otherwise `shopware-entity-search`, with associations inside the `criteria` string:

```json
{
  "entity": "order",
  "criteria": "{\"filter\":[{\"type\":\"equals\",\"field\":\"orderNumber\",\"value\":\"10042\"}],\"associations\":{\"lineItems\":{},\"transactions\":{\"associations\":{\"stateMachineState\":{},\"paymentMethod\":{}}},\"deliveries\":{\"associations\":{\"stateMachineState\":{},\"shippingMethod\":{}}},\"orderCustomer\":{},\"billingAddress\":{},\"currency\":{},\"stateMachineState\":{}}}"
}
```

Present: order number, date, customer name and email, the three states, line items (label, quantity, total), order total with currency, shipping method, tracking codes.

## List orders

Build filters from what the merchant asked, combine with `multi` / `AND`:

| Asked for | Filter |
|---|---|
| Open orders | `equals` `stateMachineState.technicalName` = `open` |
| Unpaid | `not` `equalsAny` `transactions.stateMachineState.technicalName` in `[paid, paid_partially, refunded, refunded_partially, cancelled, chargeback]` |
| Not shipped | `equals` `deliveries.stateMachineState.technicalName` = `open` |
| Date range | `range` `orderDateTime` with `gte` / `lt` as `YYYY-MM-DD` |
| By customer | `equals` `orderCustomer.email` |

Sort by `orderDateTime` `DESC`. Put filters, sort and `includes` inside the `criteria` string, same as the example above — request `orderNumber`, `orderDateTime`, `amountTotal`, `currency.isoCode`, `orderCustomer.email` and the relevant state association. Show a table: number, date, customer, total, state.

## Change a state

Use `shopware-order-state` with `orderNumber` and exactly the action the merchant asked for: `orderAction`, `deliveryAction` or `transactionAction`.

1. Read the order first and confirm the requested transition is valid from the current state (check against `shopware://state-machines` if the table above doesn't cover it). If not, say which transitions are possible instead of previewing anything.
2. Call with `dryRun: true`, show "Order 10042: delivery open → shipped", ask **Apply this change?**
3. After yes, call with `dryRun: false` and report the new state.

Example dry run:

```json
{ "orderNumber": "10042", "deliveryAction": "ship", "dryRun": true }
```

Cancelling an order: mention that cancelling does not refund the payment. Refunds are a separate `transactionAction: refund` (or `refund_partially`), previewed and confirmed on their own.

Several orders at once ("ship all paid orders from yesterday"): list them first, then follow the bulk rules in `shopware-mcp-basics`.

A request that combines two different changes (for example, "ship it and add tracking number 1Z999AA10123456784") is two writes, not one: preview and get a separate **Apply this change?** yes for each, per `shopware-mcp-basics`.

## Add a tracking code

`shopware-order-state` has no tracking-code parameter. Tracking codes live on the delivery entity, so use `shopware-entity-upsert`.

1. Find the order's delivery `id` and current `trackingCodes` with the order search above.
2. `shopware-entity-upsert` with `entity: "order_delivery"` and `payload` as a JSON **string** holding the delivery `id` and `trackingCodes` as the existing list plus the new code, `dryRun: true`:

```json
{
  "entity": "order_delivery",
  "payload": "{\"id\":\"<deliveryId>\",\"trackingCodes\":[\"1Z999AA10123456784\"]}",
  "dryRun": true
}
```

3. Preview "Order 10042: tracking codes [] → [\"1Z999AA10123456784\"]", ask **Apply this change?**, apply with `dryRun: false` after yes.

## Ambiguity

- No order number given and the conversation does not name exactly one order: ask for it.
- A customer email with several orders: list them and ask which one.
- Never guess which order "it" is.
