---
name: shopware-products
description: >
  This skill should be used when the user asks about Shopware products, prices or
  stock: "find product", "products in category Winter", "which products are low
  in stock", "set stock of SW10001 to 50", "raise prices by 5%", "change the price
  of", "create a product", "deactivate product", "Preis ändern", "Lagerbestand"
  or "Produkt anlegen".
metadata:
  version: "0.1.1"
---

# Products, prices and stock

Follow `shopware-mcp-basics` for session setup, confirmation and error handling. Every create or update goes through its confirm-before-write protocol.

## How Shopware stores products

- **Product number** (`productNumber`) is the SKU the merchant uses. Prefer it for lookups.
- **Price** is a list with one entry per currency: `{"currencyId": "...", "gross": 119.0, "net": 100.0, "linked": true}`. `linked` is only a display flag for the Administration: the API stores `gross` and `net` exactly as sent and never recalculates either. Always send both values. The default currency entry is required.
- **Tax**: `taxId` points to a tax with `taxRate` (e.g. 19). Net = gross / (1 + taxRate / 100).
- **Variants** have a `parentId`. A variant without its own `price` inherits it from the parent (Shopware's `price` field is marked `Inherited`); `stock` is not inherited — every variant always has and stores its own `stock` (Shopware's `stock` field carries no `Inherited` flag). Changing the parent's price does not change a variant that has its own price. Mention the price-inheritance behavior whenever a changed product has variants.
- **Stock**: `stock` is the physical count. `availableStock` subtracts open orders. Report both when asked about stock.

## Find products

Check the available tool list for `merchant-storefront-search`. If the merchant wants storefront prices (customer-specific or rule-based) and it exists, use it.

Otherwise `shopware-entity-search` on `product`, with `includes` inside the `criteria` JSON string (there is no separate `includes` parameter):

| Asked for | Use |
|---|---|
| By SKU | filter `equals` `productNumber` |
| By name | `term` with the name |
| In a category | find the category ID by name on entity `category`, then filter `equals` `categoriesRo.id` |
| Active only | filter `equals` `active` = true |
| Main products only | filter `equals` `parentId` = null |

```json
{
  "entity": "product",
  "term": "Shirt",
  "criteria": "{\"includes\":{\"product\":[\"id\",\"productNumber\",\"name\",\"stock\",\"availableStock\",\"active\",\"price\",\"parentId\"]}}"
}
```

Show a table: number, name, stock, gross price with currency, active.

If a name matches several products, list them and ask which one.

## Low stock

```json
{
  "entity": "product",
  "criteria": "{\"filter\":[{\"type\":\"range\",\"field\":\"stock\",\"parameters\":{\"lt\":10}},{\"type\":\"equals\",\"field\":\"active\",\"value\":true}],\"sort\":[{\"field\":\"stock\",\"order\":\"ASC\"}]}"
}
```

Use the threshold the merchant gave; default 10 and say so. For a plain count or total (no rows needed), use `shopware-entity-aggregate` per `shopware-mcp-basics` instead of paging through search results.

## Change stock or active flag

1. Look up the product ID by product number.
2. `shopware-entity-upsert` on `product` with `id` and the new `stock` or `active`, `dryRun: true`. Example, setting stock:

```json
{
  "entity": "product",
  "payload": "{\"id\":\"<productId>\",\"stock\":50}",
  "dryRun": true
}
```

3. Preview "SW10001 Winter Jacket: stock 12 → 50", ask **Apply this change?**, apply with `dryRun: false` after yes.

"Delete a product" is never done. Offer to set `active` to false instead.

## Change a price

1. Read the product with `price` and `taxId` in `includes` and `tax` as an association, both inside the `criteria` JSON string:

```json
{
  "entity": "product",
  "criteria": "{\"filter\":[{\"type\":\"equals\",\"field\":\"productNumber\",\"value\":\"SW10001\"}],\"includes\":{\"product\":[\"id\",\"productNumber\",\"name\",\"price\",\"taxId\"]},\"associations\":{\"tax\":{}}}"
}
```

2. Compute the new gross. Compute net as gross / (1 + taxRate / 100), rounded to 2 decimals, and send both. Keep `linked` as it was. If the merchant gives an exact net (for example to restore an old price), send that net unchanged. Never tell the merchant the shop will recalculate net.
3. Send the **full** `price` list back, changing only the targeted currency entry. Leaving out an entry removes that currency's price.
4. Preview per product: number, name, old gross → new gross, old net → new net, currency. Ask **Apply this change?**, apply after yes.

Percentage change: new gross = old gross × (1 + percent / 100), rounded to 2 decimals. State the rounding.

Bulk price change (a category, a filter): search, compute every row, show the preview table following the bulk rules in `shopware-mcp-basics`, then apply one product at a time.

Products without their own price (variants inheriting from the parent) are listed separately in the preview: "inherits from parent, not changed".

## Create a product

Check the available tool list for `merchant-product-create`. If it exists, use it with the merchant's inputs, `active: false` unless the merchant asked for an active product (the tool defaults to active; say that the product is created inactive), and `dryRun: true` if it supports it.

Otherwise `shopware-entity-upsert` on `product`. Required:

| Field | How to get it |
|---|---|
| `name` | From the merchant |
| `productNumber` | From the merchant; check it does not exist yet |
| `stock` | From the merchant, default 0 and say so |
| `taxId` | Search entity `tax` for the rate the merchant named (default: the shop's standard rate, ask if unclear) |
| `price` | One entry for the default currency: search entity `currency` with filter `equals` `isSystemDefault` = true for its `id`, compute net from gross |

Optional: `active` (default false for new products, say so), `description`.

Preview all fields, ask **Apply this change?**, apply after yes. The upsert result lists the new product's `id`.

Categories can be included in the product payload as nested `categories` objects with the category `id`. In the create call omit the product `id` so the product is created (e.g. `{"name": "...", "productNumber": "...", "categories": [{"id": "<categoryId>"}]}`); in a later upsert of an existing product include it (e.g. `{"id": "<productId>", "categories": [{"id": "<categoryId>"}]}`). Resolve category names to IDs first.

Sales channels stay a separate confirmed change after the product exists. Never nest them inside a `product` payload:

- Sales channel: new products are not visible in a sales channel until assigned. Offer to assign the storefront sales channel from `shopware://sales-channels` with `shopware-entity-upsert` on `product_visibility`, payload `{"productId": "...", "salesChannelId": "...", "visibility": 30}` (30 = visible everywhere).
