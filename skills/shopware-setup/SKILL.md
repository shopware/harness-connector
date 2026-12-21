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

- Needed: Shopware **6.7.14.0 or later**. The MCP server is built in and on by default.
- 6.7.0 to 6.7.13: the shop's developer must add `MCP_SERVER=1` to the shop's `.env` and install `symfony/mcp-bundle`. Recommend updating instead.
- Below 6.7: not supported.
- Where to see it: Administration, bottom of the left menu, or Settings → System → Shopware Updates.

## 2. Create an integration key

In the Shopware Administration:

1. Settings → System → Integrations.
2. Click **Add integration**. Name it "Claude".
3. Access: for a test shop, tick **Administrator**. For a live shop, pick a role limited to what Claude needs (see below).
4. Save. Copy **Access key ID** (starts with `SWIA`) and **Secret access key** right away. The secret is shown only once. If it is lost, open the integration and click **Generate new keys**.

For developers, the same from the shop's server:

```bash
bin/console integration:create "Claude" --admin
```

### Recommended role for a live shop

Create a role under Settings → System → Users & permissions → Roles with read access to orders, products, customers, categories, currencies, taxes, sales channels and state machines, plus edit access to orders, order deliveries, order transactions and products, and create access to products. No delete rights.

## 3. Enter the connection details

Claude Code asks for three values when the plugin is enabled:

| Setting | Value |
|---|---|
| Shop URL | Shop address without a trailing slash, e.g. `https://shop.example.com` |
| Access key ID | Access key ID from step 2 |
| Secret access key | Secret access key from step 2 |

The access key ID and secret access key are masked as you type and stored securely: in the macOS Keychain on a Mac, or in Claude's local credentials file on other systems — not in a plain settings file.

To change them later, run `/plugin` and reconfigure this plugin's options.

Never ask the merchant to paste the secret into the chat. If they do, tell them to generate new keys, because chat history is stored.

## 4. Test the connection

Check the available tool list for `shopware-toolsets-list`. If it is there, call it. If it is not there (most shops today), make one small read instead: `shopware-entity-search` on entity `sales_channel` with `limit: 1`. Either way, success is simply a call that returns with no error.

If it succeeds, say "Connected." and suggest a first question, for example "Show me today's orders". If it fails, go to Troubleshooting below.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| 401 Unauthorized | Wrong or regenerated keys | Generate new keys, then reconfigure the plugin (`/plugin`) with the new values |
| `/mcp` shows "Incompatible auth server: does not support dynamic client registration" | The shop rejected the keys (401); Claude Code then tries OAuth, which the shop does not support | Generate new keys in the Administration, reconfigure the plugin (`/plugin`) with the new values, then run `/mcp` to reconnect |
| 403 Forbidden | Integration role lacks rights | Edit the role or use Administrator on a test shop |
| 404 on `/api/_mcp` | Shopware older than 6.7.14, or MCP disabled | Check version (step 1) |
| Timeout or connection refused | Wrong URL, shop behind VPN, HTTP basic auth or firewall | Check the URL opens in a browser from this computer |
| A tool is missing | Excluded in `shopware.mcp.allowed_tools` or not allowed for this integration | Ask the shop's developer to check both |
| 429, "MCP endpoint throttled", or repeated tool errors | The shop is rate-limiting MCP requests | Wait a few minutes and try again; ask the shop's developer if it keeps happening |

Never print the secret access key, even when troubleshooting.

## Optional: faster reports and order summaries

The experimental Shopware plugin `SwagMcpMerchantTools` adds one-step tools for order summaries, revenue and bestseller reports. The shop's developer installs it:

```bash
composer require swag/mcp-merchant-tools
bin/console plugin:refresh
bin/console plugin:install --activate SwagMcpMerchantTools
bin/console cache:clear
```

It is experimental and may change. Everything works without it.
