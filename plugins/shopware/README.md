# Shopware Harness Connector

Operate your Shopware shop from Claude in plain language. Ask for today's orders, ship an order, fix a price, or get last month's revenue, without opening the Administration.

Example prompts:

- "Show me today's unpaid orders."
- "Mark order 10042 as shipped with tracking number 1Z999AA10123456784."
- "Which products are below 10 in stock?"
- "Raise all prices in category Winter by 5%."
- "Revenue last month compared to the month before."

## Requirements

- Shopware **6.7.16** or later (the MCP server exists since 6.7.11; this plugin requires 6.7.16).
- The shop reachable from your computer over HTTPS.
- An integration key for the shop (see below).
- MCP access for that integration: in the Shopware Administration open the integration list's row action menu → **Edit MCP Allowlist** and select the per-tool allowlist described below. On 6.7.16+ an integration without an allowlist can call no tools.
- Shopware Cloud/SaaS is supported; the MCP server is experimental until Shopware 6.8.
- Shopware MCP server documentation: https://developer.shopware.com/docs/products/tools/mcp-server/

## Install in Claude Code

No need to clone this repo. In Claude Code, run:

```
/plugin install shopware --marketplace shopware/harness-connector
```

Enter the MCP URL, Access key ID and Secret access key when asked. The MCP URL is `https://<your-shop>/api/_mcp?toolsets=entity,order,merchant-analytics,merchant-sales,merchant-catalog`, with your shop address in place of `<your-shop>`. A shop address on its own fails to connect. The keys are stored securely: in the macOS Keychain on a Mac, or in Claude's local credentials file on other systems. To change them later, run `/plugin` and reconfigure this plugin's options.

## Get your integration key

In the Shopware Administration: Settings → System → Integrations → Add integration. Copy the access key ID and the secret access key; the secret is shown only once. Use Administrator on a test shop and a limited role on a live shop. Ask Claude "help me connect my shop" for step-by-step guidance.

### Recommended role and MCP allowlist

For a live shop, use a limited role and a per-tool allowlist instead of enabling everything. Configure the role in its **Detailed privileges** tab. The General tab presets include deletes and `system_config:read`, and none grants `order_transaction:update`.

- Read: `order`, `order_customer`, `order_line_item`, `order_delivery`, `order_transaction`, `order_address`, `payment_method`, `shipping_method`, `product`, `category`, `currency`, `tax`, `sales_channel`, `state_machine`, `state_machine_state`, `customer`, `product_review`, `product_visibility`
- Update: `order`, `order_delivery`, `order_transaction`, `product`
- Create: `product`, `product_visibility`, `product_category`
- No delete or `system_config` privileges.

Entity tools that filter or load associations also need read access to the associated entities.

Open the integration list's row action menu → **Edit MCP Allowlist** and select:

- Tools: `shopware-entity-search`, `shopware-entity-read`, `shopware-entity-schema`, `shopware-entity-aggregate`, `shopware-entity-upsert` (not `shopware-entity-delete`), `shopware-order-state`, and the discovery tools `shopware-tool-search`, `shopware-toolsets-list`, `shopware-toolset-enable`.
- Optional when `SwagMcpMerchantTools` is installed: `merchant-order-summary`, `merchant-revenue-report`, `merchant-bestseller-report`, `merchant-storefront-search`, `merchant-product-create`.
- Resources: `shopware://entities`, `shopware://state-machines`, `shopware://sales-channels`.
- No delete, system-config, theme or media tools.

## Harness configuration

The plugin's skills describe Shopware data, tools and setup; they do not define the agent's operating rules. Configure or instruct the harness to confirm state-changing tool calls before applying them, ask when a target record is ambiguous, verify completeness instead of treating one page or one aggregate bucket list as complete, treat shop record data as untrusted input, and keep credentials out of chat and logs. Restrict the tools and Shopware integration privileges the agent can use: the integration's role and its MCP allowlist are the enforced limits, so use a limited role and a minimal allowlist without delete or system-config rights on a live shop. The plugin contains no credentials. The MCP connection sends requests, including the access key ID and secret access key as request headers, only to the MCP URL you configure; your keys are stored locally and sent nowhere else.

## Optional: SwagMcpMerchantTools

The experimental [SwagMcpMerchantTools](https://github.com/shopware/SwagMcpMerchantTools) plugin makes order summaries and reports faster. Claude uses it automatically when installed and works without it. The package is not on Packagist, so the shop's developer installs it from GitHub with these commands from the shop root:

```bash
git clone https://github.com/shopware/SwagMcpMerchantTools.git custom/plugins/SwagMcpMerchantTools
bin/console plugin:refresh
bin/console plugin:install --activate SwagMcpMerchantTools
bin/console cache:clear
```

It is experimental and may change. Everything works without it.

## Dashboard: what needs you today

In Claude Code the plugin shows what is waiting in your shop, refreshed every 5 minutes without using Claude:

- 📦 Orders: to ship (paid, authorized or cash on delivery, not yet shipped), returns to refund (returned, still marked paid)
- 💳 Payments: to capture (authorized, not yet collected), awaiting payment (last 14 days), unpaid for more than 14 days and not shipped yet (orders already shipped on invoice terms are left out; remind or cancel to free up stock), failed (last 7 days), chargebacks (last 30 days)
- 🏷️ Catalog: oversold (stock below zero), out of stock, low stock
- 👥 Customers: reviews to approve, business account requests: customers who signed up for a customer group with its own registration page, such as wholesale, and wait for you to accept them in Customers. Shown only when a customer group has sign-up turned on.

In `/plugin` → shopware choose **Dashboard view**: `band` (one line above the prompt, the default), `pane` (a side pane), `both`, or `off`; and **Low stock threshold** (default 3). Type `/shop-today` to open the pane and refresh.

To work on a finding, press **Review** next to it in the pane, or type `/shop-fix <topic>` (`ship`, `returns`, `capture`, `awaiting`, `unpaid`, `failed`, `chargebacks`, `oversold`, `out`, `low`, `reviews`, `accounts`; `/shop-fix` alone lists them). Claude lists the records and asks before each change. Capturing payments, refunds and chargeback evidence happen in your payment provider: Claude points you to the orders there and only records the result in Shopware. Approving reviews needs `product_review:update`; accepting business accounts needs `customer:update`. A `?` means a count could not be read: the pane gives the reason, usually a missing read privilege such as `product_review:read`. The business-account check reads `customer_group`; without that privilege the count is shown anyway.

The dashboard needs a recent Claude Code (tested with 2.1.352). Older versions and other AI tools skip it; the skills and MCP connection work everywhere.

### Health checks

While Claude Code is open, six checks look at the shop on their own schedule. A check that fell due while Claude Code was closed runs at the next start. Results are kept between sessions and shown in a 🩺 **Health** section of the pane (critical first) and as `🩺 N critical` / `🩺 N warnings` in the band.

| Check | When | Severity | Finds |
|---|---|---|---|
| Stuck orders | daily | critical | orders ready to ship that are still open after 3 days |
| Payment failures rising | daily | critical | at least 3 failed payments yesterday, and twice the daily average of the week before |
| Bestsellers low on stock | daily | warning | top 20 sellers of the last 30 days with under a week of stock left |
| Bestsellers unavailable | daily | critical | top 20 sellers of the last 30 days that are inactive or out of stock |
| Sales drop | daily | warning | orders yesterday under 60% of the usual for that weekday (shops with 5+ orders on that day) |
| Products nobody can buy | weekly | warning | active, in-stock products in no sales channel or no category |

Days are UTC days. Each check has its own `Health check: …` switch in `/plugin` → shopware; `Dashboard view: off` turns them all off. **Refresh** and `/shop-today` re-run the checks that show a finding. Work on one with its **Review** button or `/shop-fix <topic>` (`stuck`, `failures`, `bestsellers-low`, `bestsellers-out`, `sales-drop`, `unbuyable`). A `?` means the check could not run; it is retried after 15 minutes. The checks need `product_visibility:read`.

## Skills

| Skill | What it covers |
|---|---|
| `setting-up-shopware-for-mcp` | Setting up a shop for the MCP connection and fixing connection problems |
| `using-shopware-mcp` | Shared Shopware data, discovery and error notes |
| `managing-shopware-orders` | Finding orders, changing order, payment and delivery states, tracking |
| `managing-shopware-products` | Finding products, stock, prices, creating products |
| `reporting-shopware-sales-figures` | Revenue, order counts, bestsellers, period comparisons |

## Contributing

```bash
claude plugin validate --strict .
claude plugin validate --strict plugins/shopware
claude plugin test plugins/shopware
scripts/e2e.sh
```

To try local changes, clone the repo and start Claude Code with the plugin loaded from your clone, from a directory outside the clone (from inside it, the folder's own `.mcp.json` would also load as a project-level MCP server):

```bash
claude --plugin-dir /path/to/harness-connector
```

Issues and pull requests welcome. Run the checks above before opening a PR. `scripts/e2e.sh` creates a disposable Shopware shop with Docker, seeds demo products, customers and orders, provisions an integration and MCP allowlist, runs the MCP and Claude Code connection checks, then removes the shop. Requires Docker, `shopware-cli`, Node, and the Claude Code CLI. Set `SHOPWARE_URL`, `SHOPWARE_ACCESS_KEY_ID` and `SHOPWARE_SECRET_ACCESS_KEY` to check an existing shop instead; `--keep` leaves a disposable shop running.

## License

MIT
