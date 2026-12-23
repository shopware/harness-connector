---
name: using-shopware-mcp
description: >
  Provides Shopware MCP data access notes: entity discovery, currencies and
  error routing. Use when any Shopware store operation goes through the
  shopware MCP server: reading or changing orders, products, stock, prices,
  customers or reports. Also when the merchant asks "why can't you see my
  shop", "which Shopware tools do you have", "was hast du für Tools",
  "Shopware Tools anzeigen" or "warum siehst du meinen Shop nicht".
metadata:
  version: "1.0.0"
---

# Using the Shopware MCP

Shopware data and tool notes shared by the other `shopware-` skills.

## Discovery and data access

- `shopware://entities` lists entity names. Use `shopware-entity-schema` for an entity's fields, types and associations before building `criteria` or a `payload`.
- `criteria` carries `includes` for selected fields and `associations` for related records.
- Use `shopware-entity-aggregate` for counts and sums; `shopware-entity-search` returns pages with `_meta.total`.
- `shopware://state-machines` lists valid state transitions; `shopware://sales-channels` lists sales channels.

## Records and currencies

- Orders are referenced by `orderNumber`, products by `productNumber` (the SKU), customers by email.
- Money amounts belong to their record's currency; never treat amounts in different currencies as one total.

## Errors

- Connection refused, 404, 401 or 403 on every call, or the MCP server does not connect: the MCP URL or the keys are wrong. Follow `setting-up-shopware-for-mcp`.
- `missing_privilege` means the integration role lacks the needed rights. A tool missing from the available tool list may be excluded by the integration's MCP allowlist or role.
