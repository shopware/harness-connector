# Shopware AI Toolkit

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

Enter the Shop URL, Access key ID and Secret access key when asked. The keys are stored securely: in the macOS Keychain on a Mac, or in Claude's local credentials file on other systems. To change them later, run `/plugin` and reconfigure this plugin's options.

## Get your integration key

In the Shopware Administration: Settings → System → Integrations → Add integration. Copy the access key ID and the secret access key; the secret is shown only once. Use Administrator on a test shop and a limited role on a live shop. Ask Claude "help me connect my shop" for step-by-step guidance.

### Recommended role and MCP allowlist

For a live shop, use a limited role and a per-tool allowlist instead of enabling everything. Configure the role in its **Detailed privileges** tab. The General tab presets include deletes and `system_config:read`, and none grants `order_transaction:update`.

- Read: `order`, `order_customer`, `order_line_item`, `order_delivery`, `order_transaction`, `order_address`, `payment_method`, `shipping_method`, `product`, `category`, `currency`, `tax`, `sales_channel`, `state_machine`, `state_machine_state`, `customer`
- Update: `order`, `order_delivery`, `order_transaction`, `product`
- Create: `product`, `product_visibility`, `product_category`
- No delete or `system_config` privileges.

Entity tools that filter or load associations also need read access to the associated entities.

Open the integration list's row action menu → **Edit MCP Allowlist** and select:

- Tools: `shopware-entity-search`, `shopware-entity-read`, `shopware-entity-schema`, `shopware-entity-aggregate`, `shopware-entity-upsert` (not `shopware-entity-delete`), `shopware-order-state`, and the discovery tools `shopware-tool-search`, `shopware-toolsets-list`, `shopware-toolset-enable`.
- Optional when `SwagMcpMerchantTools` is installed: `merchant-order-summary`, `merchant-revenue-report`, `merchant-bestseller-report`, `merchant-storefront-search`, `merchant-product-create`.
- Resources: `shopware://entities`, `shopware://state-machines`, `shopware://sales-channels`.
- No delete, system-config, theme or media tools.

## Safety

- The skills tell Claude to read before it writes, preview every change as a dry run and apply it only after you say yes. These are instructions to Claude, not a hard lock, so keep approving Shopware tool calls rather than allowing them permanently.
- The integration's role and its MCP allowlist set the limits: they decide which tools Claude can see and call, and which data it can read or write. On a live shop use a limited role and a minimal MCP allowlist without delete or system config rights (Claude explains which one when you ask it to help connect your shop).
- The plugin contains no credentials. Your keys stay on your computer.

## Optional: SwagMcpMerchantTools

The experimental [SwagMcpMerchantTools](https://github.com/shopware/SwagMcpMerchantTools) plugin makes order summaries and reports faster. Claude uses it automatically when installed and works without it. The package is not on Packagist, so the shop's developer installs it from GitHub with these commands from the shop root:

```bash
git clone https://github.com/shopware/SwagMcpMerchantTools.git custom/plugins/SwagMcpMerchantTools
bin/console plugin:refresh
bin/console plugin:install --activate SwagMcpMerchantTools
bin/console cache:clear
```

It is experimental and may change. Everything works without it.

## Skills

| Skill | What it covers |
|---|---|
| `shopware-setup` | Connecting a shop and fixing connection problems |
| `shopware-mcp-basics` | Shared rules: tool discovery, previews, confirmation, formatting |
| `shopware-orders` | Finding orders, changing order, payment and delivery states, tracking |
| `shopware-products` | Finding products, stock, prices, creating products |
| `shopware-reporting` | Revenue, order counts, bestsellers, period comparisons |

## Contributing

```bash
claude plugin validate --strict .
scripts/e2e.sh
```

To try local changes, clone the repo and start Claude Code with the plugin loaded from your clone, from a directory outside the clone (from inside it, the folder's own `.mcp.json` would also load as a project-level MCP server):

```bash
claude --plugin-dir /path/to/harness-connector
```

Issues and pull requests welcome. Run the checks above before opening a PR. `scripts/e2e.sh` creates a disposable Shopware shop with Docker, seeds demo products, customers and orders, provisions an integration and MCP allowlist, runs the MCP and Claude Code connection checks, then removes the shop. Requires Docker, `shopware-cli`, Node, and the Claude Code CLI. Set `SHOPWARE_URL`, `SHOPWARE_ACCESS_KEY_ID` and `SHOPWARE_SECRET_ACCESS_KEY` to check an existing shop instead; `--keep` leaves a disposable shop running.

## License

MIT
