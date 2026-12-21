# Shopware AI Toolkit

Operate your Shopware shop from Claude in plain language. Ask for today's orders, ship an order, fix a price, or get last month's revenue, without opening the Administration.

Example prompts:

- "Show me today's unpaid orders."
- "Mark order 10042 as shipped with tracking number 1Z999AA10123456784."
- "Which products are below 10 in stock?"
- "Raise all prices in category Winter by 5%."
- "Revenue last month compared to the month before."

## Requirements

- Shopware **6.7.14** or later (the MCP server is built in). 6.7.0–6.7.13 work if the shop's developer enabled the MCP server with `MCP_SERVER=1`.
- The shop reachable from your computer over HTTPS.
- An integration key for the shop (see below).
- MCP access for that integration: in the Shopware Administration, open your integration → Edit MCP Allowlist → Enable all capabilities.

## Install in Claude Code

No need to clone this repo. In Claude Code, run:

```
/plugin install shopware --marketplace shopware/harness-connector
```

Enter the Shop URL, Access key ID and Secret access key when asked. The keys are stored securely: in the macOS Keychain on a Mac, or in Claude's local credentials file on other systems. To change them later, run `/plugin` and reconfigure this plugin's options.

## Get your integration key

In the Shopware Administration: Settings → System → Integrations → Add integration. Copy the access key ID and the secret access key; the secret is shown only once. Use Administrator on a test shop and a limited role on a live shop. Ask Claude "help me connect my shop" for step-by-step guidance.

## Safety

- The skills tell Claude to read before it writes, preview every change as a dry run and apply it only after you say yes. These are instructions to Claude, not a hard lock, so keep approving Shopware tool calls rather than allowing them permanently.
- The plugin allows only the Shopware tools its skills use. Tools for deleting records, the system config and theme tools, admin-user tools and media upload are blocked.
- Generic entity writes are limited to products, product categories, product visibilities and order deliveries, and to the fields the skills change. Text that needs quotes, tabs or line breaks, such as HTML product descriptions, cannot be written this way. Order, payment and delivery state changes (including refunds) and `merchant-product-create` are allowed and rely on the preview and your yes.
- Reads are not limited by the plugin: any entity the integration's role can read, Claude can read.
- The real limit is the integration's role in Shopware: it decides what Claude can read and write at all. On a live shop use a limited role without delete or system config rights (Claude explains which one when you ask it to help connect your shop).
- The plugin contains no credentials. Your keys stay on your computer.

## Optional: SwagMcpMerchantTools

The experimental [SwagMcpMerchantTools](https://github.com/shopware/SwagMcpMerchantTools) plugin makes order summaries and reports faster. Claude uses it automatically when installed and works without it.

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
