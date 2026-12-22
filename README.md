# Shopware Harness Connector

Repository for the Shopware AI harness connector. The Claude Code plugin lives in [`plugins/shopware/`](plugins/shopware/README.md), which contains its user installation, setup and safety documentation.

## Development

```bash
claude plugin validate --strict .
claude plugin validate --strict plugins/shopware
claude plugin validate --strict --profile directory plugins/shopware
claude plugin test plugins/shopware
scripts/e2e.sh
```

`docs/mcp-contract.md` records MCP behaviour that tool and resource discovery do not expose.

To try local changes, start Claude Code with the plugin loaded from the plugin directory:

```bash
claude --plugin-dir /path/to/harness-connector/plugins/shopware
```

Issues and pull requests welcome. Run the checks above before opening a PR. `scripts/e2e.sh` creates a disposable Shopware shop with Docker, seeds demo products, customers and orders, provisions an integration and MCP allowlist, runs the MCP and Claude Code connection checks, then removes the shop. Requires Docker, `shopware-cli`, Node, and the Claude Code CLI. Set `SHOPWARE_URL`, `SHOPWARE_ACCESS_KEY_ID` and `SHOPWARE_SECRET_ACCESS_KEY` to check an existing shop instead; `--keep` leaves a disposable shop running.

## License

MIT
