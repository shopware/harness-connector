---
name: managing-shopware-orders
description: >
  Finds, lists and changes Shopware orders: the order, payment and delivery
  state machines, state transitions and tracking codes. Use when the user asks
  about Shopware orders: "show open orders", "find order 10042", "orders from
  jane@example.com", "unpaid orders", "mark order as shipped", "cancel order",
  "add tracking number", "reopen order", "offene Bestellungen", "Bestellung
  versenden" or "Bestellung stornieren".
metadata:
  version: "1.0.0"
---

# Managing Shopware orders

Follow `using-shopware-mcp` for Shopware data and tool notes.

## Three separate states

Each order has three state machines: order (`stateMachineState`), payment (`transactions.stateMachineState`) and delivery (`deliveries.stateMachineState`). "Shipped" means the delivery, "paid" means the payment, "cancel the order" means the order machine. `shopware://state-machines` lists the valid transitions from each state.

## Show one order

If `merchant-order-summary` is in the available tool list, call it with the order number.

Otherwise use `shopware-entity-search` on `order` with associations `lineItems`, `transactions` (with `stateMachineState`, `paymentMethod`), `deliveries` (with `stateMachineState`, `shippingMethod`), `orderCustomer`, `billingAddress`, `currency` and `stateMachineState`. An order view includes the order number, date, customer name and email, the three states, line items (label, quantity, total), order total with currency, shipping method and tracking codes.

## List orders

| Asked for | Filter |
|---|---|
| Open orders | `equals` `stateMachineState.technicalName` = `open` |
| Unpaid | `not` `equalsAny` `transactions.stateMachineState.technicalName` in `[paid, paid_partially, refunded, refunded_partially, cancelled, chargeback]` |
| Not shipped | `equals` `deliveries.stateMachineState.technicalName` = `open` |
| Date range | `range` `orderDateTime` with `gte` / `lt` as `YYYY-MM-DD` |
| By customer | `equals` `orderCustomer.email` |

## Change a state

`shopware-order-state` takes `orderNumber` and the action: `orderAction`, `deliveryAction` or `transactionAction`. Check the current state and the valid transition in `shopware://state-machines` first.

Cancelling an order does not refund the payment. Refunds are a separate `transactionAction: refund` (or `refund_partially`).

A payment state change only records what happened: `paid` collects no money and `refund` sends none back. Capturing an authorized payment, refunding and answering a chargeback happen in the payment provider; change the state in Shopware only after the merchant confirms it was done there.

## Add a tracking code

`shopware-order-state` has no tracking-code parameter. Tracking codes live on the delivery entity, so update the delivery with `shopware-entity-upsert`:

1. Find the order's delivery `id` and current `trackingCodes` with the order search above.
2. Upsert on `order_delivery` with the delivery `id` and `trackingCodes` as the existing list plus the new code.
