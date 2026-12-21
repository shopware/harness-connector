#!/usr/bin/env bash
# Run one prompt against the test shop with only this plugin loaded.
# Runs outside the repo so the repo's .mcp.json is not also loaded as a project-scope server.
# Usage: scripts/sw.sh "show order 10001"
#
# Connection values come from userConfig (see .claude-plugin/plugin.json), not env vars.
# This script reads them from .env.local and feeds them to Claude Code via a throwaway
# --settings file, so the test shop can be reached the same way an installed plugin would.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
set -a; source "$REPO/.env.local"; set +a

# Effective pluginConfigs id for a plugin loaded with --plugin-dir is the plugin name.
# The bare name is used here because it does not depend on how --plugin-dir happens
# to label the directory.
PLUGIN_ID="shopware"

umask 077
F="$(mktemp -t sw-settings.XXXXXX.json)"
trap 'rm -f "$F"' EXIT

jq -n --arg id "$PLUGIN_ID" \
      --arg url "$SHOPWARE_URL" \
  '{"pluginConfigs": {($id): {"options": {
      "shopware_url": $url,
      "shopware_access_key_id": env.SHOPWARE_ACCESS_KEY_ID,
      "shopware_secret_access_key": env.SHOPWARE_SECRET_ACCESS_KEY
  }}}}' > "$F"
# Only jq needs the keys; keep them out of the environment claude and its MCP servers inherit.
unset SHOPWARE_ACCESS_KEY_ID SHOPWARE_SECRET_ACCESS_KEY

cd "$(mktemp -d)"
claude -p "$1" \
  --plugin-dir "$REPO" \
  --setting-sources project \
  --settings "$F" \
  --allowedTools "mcp__plugin_shopware_shopware"
