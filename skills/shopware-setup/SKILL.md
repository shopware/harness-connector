---
name: shopware-setup
description: >
  This skill should be used when the user asks to "connect Claude to my Shopware
  shop", "set up the Shopware plugin", "create an integration key", "where do I get
  the access key", "my shop is not connecting", "Shopware verbinden" or
  "Zugangsdaten einrichten", or when Shopware MCP calls fail with connection,
  401 or 403 errors.
metadata:
  version: "0.1.1"
---

# Connect a Shopware shop

Guide the merchant step by step. One step at a time, wait for them to confirm each.

## 1. Check the Shopware version

- Needed: Shopware **6.7.16.0 or later**. The MCP server exists since 6.7.11, but this plugin supports only 6.7.16 and later.
- Where to see it: Administration, bottom of the left menu, or Settings → System → Shopware Updates.
- Shopware Cloud/SaaS is supported; the MCP server is experimental until Shopware 6.8.

## 2. Create an integration key

In the Shopware Administration:

1. Settings → System → Integrations.
2. Click **Add integration**. Name it "Claude".
3. Access: for a test shop, tick **Administrator**. For a live shop, pick a role limited to what Claude needs (see below).
4. Save. Copy **Access key ID** (starts with `SWIA`) and **Secret access key** right away. The secret is shown only once. If it is lost, open the integration and click **Generate new keys**.

### Recommended role for a live shop

Create a role under Settings → System → Users & permissions → Roles with read access to orders, order customers, line items, deliveries, transactions, products, categories, currencies, taxes, sales channels, state machines and customers, plus edit access to orders, order deliveries, order transactions and products, and create access to products. No delete or system config rights. Entity tools that filter or load associations also require read access to the associated entities.

## 3. Allow the MCP tools

On 6.7.16 and later, an integration without an MCP allowlist can call no tools. In the Administration open your integration → **Edit MCP Allowlist**.

For a live shop, do not enable all capabilities. Select a per-tool allowlist:

- Tools: `shopware-entity-search`, `shopware-entity-read`, `shopware-entity-schema`, `shopware-entity-aggregate`, `shopware-entity-upsert` (do not select `shopware-entity-delete`), `shopware-order-state`, and the discovery tools `shopware-tool-search`, `shopware-toolsets-list`, `shopware-toolset-enable`.
- Optional when `SwagMcpMerchantTools` is installed: `merchant-order-summary`, `merchant-revenue-report`, `merchant-bestseller-report`, `merchant-storefront-search`, `merchant-product-create`.
- Resources: `shopware://entities`, `shopware://state-machines`, `shopware://sales-channels`.
- Do not select delete, system-config, theme or media tools.

Selecting a tool also selects its dependencies, such as `shopware-entity-schema`. Save the allowlist.

## 4. Enter the connection details

Connect the client with three values:

| Setting | Value |
|---|---|
| Shop URL | Shop address without a trailing slash, e.g. `https://shop.example.com` |
| Access key ID | Access key ID from step 2 |
| Secret access key | Secret access key from step 2 |

Never ask the merchant to paste the secret into the chat. If they do, tell them to generate new keys, because chat history is stored.

### Claude Code

Claude Code asks for the three values when the plugin is enabled. The access key ID and secret access key are masked as you type and stored securely: in the macOS Keychain on a Mac, or in Claude's local credentials file on other systems — not in a plain settings file.

To change them later, run `/plugin` and reconfigure this plugin's options.

## 5. Test the connection

Check the available tool list for `shopware-toolsets-list`, call it and confirm the `entity` and `order` toolsets are enabled. Success is a call that returns without an error (`isError` not set).

If it succeeds, say "Connected." and suggest a first question, for example "Show me today's orders". If it fails, go to Troubleshooting below.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| 401 Unauthorized | Wrong or regenerated keys. Since 6.7.17 a 401 on `/api/_mcp` can also advertise OAuth through `WWW-Authenticate: Bearer resource_metadata="..."`; the plugin authenticates with the integration keys. | Generate new keys, update the client configuration, and reconnect. In Claude Code, run `/plugin` and then `/mcp`. |
| 403 Forbidden | Integration role lacks rights | Edit the role or use Administrator on a test shop |
| 404 on `/api/_mcp` | Shopware older than 6.7.16 (the MCP server exists since 6.7.11), or the endpoint is unavailable | Check the version (step 1) and update to 6.7.16 or later |
| Timeout or connection refused | Wrong URL, shop behind VPN, HTTP basic auth or firewall | Check the URL opens in a browser from this computer |
| A tool is missing | Not selected in the integration's MCP allowlist, or the integration role lacks rights | Check the allowlist (step 3) and the role |
| 429, "MCP endpoint throttled", or repeated tool errors | The shop is rate-limiting MCP requests | Wait a few minutes and try again; ask the shop's developer if it keeps happening |

### Claude Code troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `/mcp` shows "Incompatible auth server: does not support dynamic client registration" | The shop rejected the keys (401) and Claude Code tried OAuth. 6.7.17 supports OAuth only for clients registered in `shopware.api.oauth_clients`; there is no dynamic client registration. | Generate new keys, run `/plugin` to reconfigure the integration keys, then `/mcp` to reconnect. Use OAuth only after the developer registers a client id. |
| `Missing required user configuration value` | The plugin is enabled without all required user configuration values. | Run `/plugin` and fill in Shop URL, Access key ID and Secret access key, or reinstall the plugin. |

Never print the secret access key, even when troubleshooting.

## Developer setup

Create the integration from the shop server instead of the Administration:

```bash
bin/console integration:create "Claude" --admin
```

### Optional: SwagMcpMerchantTools

The experimental Shopware plugin `SwagMcpMerchantTools` adds one-step tools for order summaries, revenue and bestseller reports. The shop's developer installs it:

```bash
composer require swag/mcp-merchant-tools
bin/console plugin:refresh
bin/console plugin:install --activate SwagMcpMerchantTools
bin/console cache:clear
```

It is experimental and may change. Everything works without it. When installed, it contributes the `merchant-analytics`, `merchant-sales` and `merchant-catalog` toolsets; the plugin's MCP URL already selects them.
