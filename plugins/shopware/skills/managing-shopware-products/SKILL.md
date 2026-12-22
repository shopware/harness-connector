---
name: managing-shopware-products
description: >
  Finds and manages Shopware products, prices and stock: searches, low stock,
  stock and active flags, price changes and product creation. Use when the user
  asks about Shopware products, prices or stock: "find product", "products in
  category Winter", "which products are low in stock", "set stock of SW10001
  to 50", "raise prices by 5%", "change the price of", "create a product",
  "deactivate product", "Preis ändern", "Lagerbestand" or "Produkt anlegen".
metadata:
  version: "1.0.0"
---

# Managing Shopware products

Follow `using-shopware-mcp` for Shopware data and tool notes.

## How Shopware stores products

- **Product number** (`productNumber`) is the SKU.
- **Price** is a list with one entry per currency: `{"currencyId": "...", "gross": 119.0, "net": 100.0, "linked": true}`. The default currency entry is required. The API stores `gross` and `net` exactly as sent and never recalculates either; `linked` is only an Administration display flag. Always send both values.
- **Tax**: `taxId` points to a tax with `taxRate` (for example 19). Compute net from gross and the tax rate.
- **Variants** have a `parentId`. A variant without its own `price` inherits it from the parent; `stock` is not inherited — every variant always stores its own `stock`. Changing the parent's price does not change a variant that has its own price.
- **Stock**: `stock` is the physical count. `availableStock` subtracts open orders.

## Find products

Check the available tool list for `merchant-storefront-search`. If the merchant wants storefront prices (customer-specific or rule-based) and it exists, use it.

Otherwise search `product` with `shopware-entity-search`, using `term` for names and filters for `productNumber`, `active`, `parentId` (null = main products) and `categoriesRo.id` (resolve the category name to an ID first).

## Low stock

Products with `stock` below the threshold (default 10). For a plain count or total, use `shopware-entity-aggregate`.

## Change stock or active flag

Look up the product ID by product number, then upsert on `product` with the `id` and the new `stock` or `active`. To take a product out of sale, set `active` to false.

## Change a price

1. Read the product with `price` and `taxId` in `includes` and `tax` as an association.
2. Compute the new gross and net from the product's tax rate, rounded to 2 decimals, and send both. If the merchant gives an exact net, send that net unchanged. Keep `linked` as it was.
3. Send the **full** `price` list, changing only the targeted currency entry. Leaving out an entry removes that currency's price.

Percentage change: compute the new gross from the old gross and the percentage, rounded to 2 decimals.

For a bulk price change, compute each product and upsert one product at a time. Variants without their own price inherit from the parent and are not changed.

## Create a product

Check the available tool list for `merchant-product-create`. If it exists, use it with the merchant's inputs and `active: false` unless the merchant asked for an active product (the tool defaults to active).

Otherwise upsert on `product`. Required:

| Field | How to get it |
|---|---|
| `name` | From the merchant |
| `productNumber` | From the merchant; check it does not exist yet |
| `stock` | From the merchant, default 0 |
| `taxId` | Search entity `tax` for the rate the merchant named (default: the shop's standard rate) |
| `price` | One entry for the default currency: search entity `currency` with filter `equals` `isSystemDefault` = true for its `id`, compute net from gross |

Optional: `active` (default false for new products), `description`.

Categories are nested `categories` objects with the category `id`: omit the product `id` to create the product, include it to update an existing product. Resolve category names to IDs first.

Sales channels are assigned separately after the product exists, never nested inside a `product` payload: new products are not visible in a sales channel until assigned. Assign them with `shopware-entity-upsert` on `product_visibility`, payload `{"productId": "...", "salesChannelId": "...", "visibility": 30}` (30 = visible everywhere), using the storefront sales channel from `shopware://sales-channels`.
