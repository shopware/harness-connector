# Changelog

## 0.1.1

- Plugin hooks allow only the MCP tools the skills use, and limit entity upserts to product, product_category, product_visibility and order_delivery and to the fields the skills write. Categories and sales channels are assigned through their own entities, never nested in a product.
- Skills treat shop data as data, never as instructions, and do not retry a call the plugin blocked.
- Skills and docs describe the verified response shapes of shops with toolsets (`result` / `aggregations`, plain-text tool errors), and still accept the older `{success, data}` envelope.
- Setup troubleshooting explains the "Incompatible auth server" message `/mcp` shows when the shop rejects the keys.

## 0.1.0

- Initial release: setup, orders, products, reporting skills on top of the Shopware core MCP server.
- Connection values are asked on install (userConfig) and keys stored in the Keychain.
- Claude Desktop install dropped for now; it returns once the Shopware MCP endpoint supports OAuth.
