# Changelog

## Unreleased

### Added

- "What needs me today" dashboard in Claude Code with twelve counts in four groups: orders (to ship, returns to refund), payments (to capture, awaiting, unpaid over 14 days, failed, chargebacks), catalog (oversold, out of stock, low stock) and customers (reviews to approve, business account requests). Shown as a band above the prompt and/or a side pane (`Dashboard view` and `Low stock threshold` settings, `/shop-today`). Needs `product_review:read` for review counts.
- **Review** buttons in the dashboard pane and `/shop-fix <topic>` hand a finding to Claude as a prepared request; Claude lists the records and asks before each change.
- Six health checks that run while Claude Code is open (stuck orders, payment failures rising, bestsellers low on stock or unavailable, sales drop, products nobody can buy), each with its own on/off setting, shown in the dashboard with **Review** and `/shop-fix` topics. Needs `product_visibility:read`.

## 1.0.0

### Added

- Shopware MCP connection through the `shopware` plugin in the `shopware-harness-connector` marketplace, with skills for setup, orders, products and sales reporting.
- Per-tool MCP allowlist setup, limited integration role and troubleshooting for Shopware 6.7.16 and later.
- Optional `SwagMcpMerchantTools` support for faster order summaries and reports.
- Harness configuration guidance in the plugin README covering write confirmation, ambiguity handling, completeness checks, untrusted shop data and credential handling.

### Changed

- Plugin and marketplace metadata for the plugin directory, including Shopware display name, author, icon, legal and support URLs.
- Skills now cover Shopware data rules, API quirks and setup facts. Agent operating policy moved to the README.
- Skills renamed to `using-shopware-mcp`, `setting-up-shopware-for-mcp`, `managing-shopware-orders`, `managing-shopware-products` and `reporting-shopware-sales-figures`.
- Minimum supported Shopware version is 6.7.16. Older-shop protocol fallbacks removed.
- Skill wording is client-neutral.

### Removed

- Plugin hooks and the upsert guard. The integration role and MCP allowlist enforce the limits.
