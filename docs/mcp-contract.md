# MCP contract notes

Contributor reference for Shopware MCP behaviour that `tools/list`, `resources/list` and `shopware-entity-schema` do not describe. Runtime instructions live in the plugin's skills.

## Minimum version

The plugin requires Shopware 6.7.16 or later. Releases before 6.7.16 lack the deny-by-default allowlist and the `structuredContent`/`isError` result shape, and `?toolsets=` in the MCP URL requires 6.7.15.

## Wire format

Since 6.7.16, the wire format follows the negotiated protocol revision. Clients on 2025-06-18 or later get `structuredContent` beside the text blocks; Claude Code passes `structuredContent` to the model. Failures set `isError: true` and put `missing_privilege`, `invalid_arguments`, `not_found` or `tool_error` in `structuredContent.error.code`. Model metadata sits under `structuredContent._meta`; the result `_meta` carries `shopware/`-prefixed keys such as `shopware/generatedAt`.

Clients on 2024-11-05 or 2025-03-26 get the legacy `{"success": ...}` text envelope without `structuredContent` or `resource_link`.

A successful result above about 100 KB is stored for the calling principal and replaced by a `resource_link` to `shopware://tool-result/{pointer}` (or `_meta.resourceUri` before 2025-06-18). The signed pointer is valid for one hour and readable only by the same principal through `resources/read`. Failures and results of tools with an `outputSchema` are never stored.

## Allowlist and privileges

An unset, empty or malformed `mcp_allowlist` selects nothing; tools, resources and prompts are denied by default. Only an administrator user (`user.admin = 1`) bypasses the allowlist. An integration never bypasses it, even with the `admin` flag.

Resources are allowlisted by URI (`shopware://currencies`), while `resources/list` reports the resource name (`shopware-currencies`). Tools and prompts use their names in both places. Enabling a tool also adds its transitive `#[McpToolDependsOn]` dependencies to the allowlist; removing a tool leaves those dependencies in place.

The discovery meta-tools stay advertised and callable for every principal, but they only surface capability names the effective allowlist permits. A denied call returns JSON-RPC error `-32001` with `Tool "<name>" is not enabled in your MCP allowlist.` Allowlisted calls still need the integration role's ACL privileges. Entity reads, filters and aggregations over an association also need the associated entity's `:read` privilege.

## Tool prefix in Claude Code

Plugin-loaded installs expose tools under the `mcp__plugin_shopware_shopware__` prefix, for example `mcp__plugin_shopware_shopware__shopware-entity-search`. `claude mcp list` reports the server as `plugin:shopware:shopware`.

## Dashboard counts

The plugin's dashboard mod (`plugins/shopware/hooks/`) counts with `shopware-entity-aggregate`: `entity`, `filters` and `aggregations` as JSON strings, `[{"name":"n","type":"count","field":"id"}]`, read from `structuredContent.aggregations.n.count` (the shape `tests/e2e.test.mjs` asserts). A role without the entity's `:read` privilege answers `isError: true` with `structuredContent.error.code` = `missing_privilege`.

"Latest" payment and delivery state are read through `order.primaryOrderTransaction` and `order.primaryOrderDelivery`.

Claude Code versions without hooks modules (checked with 2.1.282) still load the plugin's skills and MCP server and skip the dashboard with a `hooks module not loaded` notice. Checked working on 2.1.352.
