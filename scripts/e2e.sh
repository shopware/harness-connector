#!/usr/bin/env bash
# Run the end-to-end checks against a real Shopware shop.
#
# Default: create and install a disposable Docker Shopware shop, generate demo
# products, customers and orders, provision an integration and MCP allowlist,
# run tests/e2e.test.mjs, then remove the shop.
#
# Set SHOPWARE_URL, SHOPWARE_ACCESS_KEY_ID and SHOPWARE_SECRET_ACCESS_KEY to
# run the read/dry-run checks against an existing shop instead (no changes are
# made to its allowlist or data).
#
# Options:
#   --keep   leave a disposable shop running after the checks and print access
#            details and its directory
#   --help   show this help
#
# Environment:
#   SHOPWARE_VERSION        Shopware version to install (default 6.7.17.1)
#   E2E_MERCHANT_TOOLS     1/0: install and check SwagMcpMerchantTools in a
#                           disposable shop (default 1); for an existing shop,
#                           check merchant tools only when set to 1
#   E2E_DOCKER_SUBNET       optional fixed Docker compose subnet (for example
#                           10.213.0.0/24) when the default Docker network pool
#                           is exhausted
#   E2E_SKIP_VALIDATE      1 to skip claude plugin validate (default 0; CI runs
#                           validation in the separate validate job)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP=0

usage() {
  awk 'NR > 1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --keep) KEEP=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "e2e: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

for cmd in node claude curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "e2e: required command not found: $cmd" >&2
    exit 1
  fi
done

echo "e2e: checking plugin structure"
PLUGIN_DIR="$(node -e '
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[1];
const marketplace = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/marketplace.json"), "utf8"));
const plugins = marketplace.plugins || [];
const plugin = plugins.find((entry) => entry.name === "shopware") || plugins[0];
if (!plugin || typeof plugin.source !== "string") {
  console.error("e2e: marketplace.json has no plugin source");
  process.exit(1);
}
process.stdout.write(path.resolve(root, plugin.source));
' "$REPO")" || exit 1
export E2E_PLUGIN_DIR="$PLUGIN_DIR"

node -e '
const fs = require("node:fs");
const path = require("node:path");
const manifest = JSON.parse(fs.readFileSync(path.join(process.argv[1], ".claude-plugin/plugin.json"), "utf8"));
const fail = (message) => {
  console.error(`e2e: ${message}`);
  process.exit(1);
};
if (manifest.name !== "shopware") fail("plugin.json: name must be shopware");
for (const key of ["shopware_access_key_id", "shopware_secret_access_key"]) {
  const option = manifest.userConfig?.[key];
  if (option?.required !== true) fail(`userConfig.${key} must be required`);
  if (option?.sensitive !== true) fail(`userConfig.${key} must be sensitive`);
}
const server = JSON.parse(fs.readFileSync(path.join(process.argv[1], ".mcp.json"), "utf8")).mcpServers?.shopware;
const reference = typeof server?.url === "string" ? server.url.match(/^\$\{user_config\.([A-Za-z0-9_]+)\}$/) : null;
if (!reference) fail("mcpServers.shopware.url in .mcp.json must be one ${user_config.KEY} reference");
if (!(reference[1] in (manifest.userConfig || {}))) fail(`.mcp.json references undefined userConfig.${reference[1]}`);
' "$PLUGIN_DIR" || exit 1

if matches="$(cd "$REPO" && grep -rInE --include='*.md' --include='*.json' --exclude-dir=.git --exclude-dir=node_modules 'SWIA[A-Z0-9]{10,}' .)"; then
  echo "e2e: real-looking Shopware access key found:" >&2
  printf '%s\n' "$matches" >&2
  exit 1
fi

if [ "${E2E_SKIP_VALIDATE:-0}" != "1" ]; then
  claude plugin validate --strict "$PLUGIN_DIR"
  claude plugin test "$PLUGIN_DIR"
fi

if [ -n "${SHOPWARE_URL:-}" ] || [ -n "${SHOPWARE_ACCESS_KEY_ID:-}" ] || [ -n "${SHOPWARE_SECRET_ACCESS_KEY:-}" ]; then
  for var in SHOPWARE_URL SHOPWARE_ACCESS_KEY_ID SHOPWARE_SECRET_ACCESS_KEY; do
    eval "value=\${$var:-}"
    if [ -z "$value" ]; then
      echo "e2e: $var must be set together with the other SHOPWARE_* variables" >&2
      exit 1
    fi
  done
  export E2E_MUTATE=0
  export E2E_DEMO_DATA=0
  export E2E_MERCHANT_TOOLS="${E2E_MERCHANT_TOOLS:-0}"
  echo "e2e: checking existing shop at $SHOPWARE_URL"
  exec node --test "$REPO/tests/e2e.test.mjs"
fi

for cmd in docker shopware-cli; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "e2e: required command not found: $cmd" >&2
    exit 1
  fi
done
if ! shopware-cli project create --help >/dev/null 2>&1; then
  echo "e2e: shopware-cli project commands are unavailable" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/shopware-e2e.XXXXXX")"
SHOP_DIR="$TMP_ROOT/shop"
LOG="$TMP_ROOT/e2e.log"
SHOPWARE_VERSION="${SHOPWARE_VERSION:-6.7.17.1}"
ADMIN_USER="admin"
ADMIN_PASSWORD="e2e-admin-pass"
ACCESS_KEY="SWIAE2ETESTKEY0001"
SECRET="e2esecretaccesskey0001"
MERCHANT_COMMIT="${E2E_MERCHANT_COMMIT:-8b45b3b6f6dc9bd84a620f7e1bf685c86a404173}"
MERCHANT=0

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [ "$KEEP" = "1" ]; then
    echo "e2e: leaving shop at $SHOP_DIR (logs: $LOG)"
    echo "  URL:         http://127.0.0.1:8000"
    echo "  Admin:       $ADMIN_USER / $ADMIN_PASSWORD"
    echo "  Integration: $ACCESS_KEY / $SECRET"
    echo "  Stop:        (cd $SHOP_DIR && shopware-cli project dev stop --remove-data)"
  else
    if [ -d "$SHOP_DIR" ]; then
      (cd "$SHOP_DIR" && shopware-cli project dev stop --remove-data >/dev/null 2>&1) || true
    fi
    rm -rf "$TMP_ROOT"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

run_logged() {
  local label="$1"
  shift
  echo "e2e: $label"
  if ! "$@" >>"$LOG" 2>&1; then
    echo "e2e: $label failed" >&2
    tail -100 "$LOG" >&2 || true
    exit 1
  fi
}

run_in_shop() {
  local label="$1"
  shift
  echo "e2e: $label"
  if ! (cd "$SHOP_DIR" && "$@") >>"$LOG" 2>&1; then
    echo "e2e: $label failed" >&2
    tail -100 "$LOG" >&2 || true
    exit 1
  fi
}

run_logged "creating Shopware $SHOPWARE_VERSION project" \
  shopware-cli project create "$SHOP_DIR" "$SHOPWARE_VERSION" \
    --docker --with-elasticsearch=false --php-version 8.3 --no-interaction

if [ -n "${E2E_DOCKER_SUBNET:-}" ]; then
  cat > "$SHOP_DIR/compose.override.yaml" <<EOF
networks:
  default:
    ipam:
      config:
        - subnet: ${E2E_DOCKER_SUBNET}
EOF
fi

run_in_shop "installing Shopware" \
  shopware-cli project dev install --admin-username "$ADMIN_USER" --admin-password "$ADMIN_PASSWORD"

for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8000/admin || true)"
  case "$code" in
    200|301|302) break ;;
  esac
  sleep 2
done
if [ "${code:-}" != "200" ] && [ "${code:-}" != "301" ] && [ "${code:-}" != "302" ]; then
  echo "e2e: shop did not answer HTTP on http://127.0.0.1:8000/admin (last status: ${code:-none})" >&2
  tail -100 "$LOG" >&2 || true
  exit 1
fi

run_in_shop "installing shopware/dev-tools for demo data" \
  shopware-cli project composer require shopware/dev-tools

run_in_shop "generating demo products, customers and orders" \
  docker compose exec -T -e APP_ENV=prod web bin/console framework:demodata \
    --reset-defaults --products=20 --customers=5 --orders=10 --media=0 -n

run_in_shop "refreshing indices after demo data" \
  docker compose exec -T -e APP_ENV=prod web bin/console dal:refresh:index -n

if [ "${E2E_MERCHANT_TOOLS:-1}" != "0" ]; then
  run_logged "cloning SwagMcpMerchantTools at $MERCHANT_COMMIT" \
    git clone --quiet https://github.com/shopware/SwagMcpMerchantTools.git \
      "$SHOP_DIR/custom/plugins/SwagMcpMerchantTools"
  run_logged "checking out SwagMcpMerchantTools $MERCHANT_COMMIT" \
    git -C "$SHOP_DIR/custom/plugins/SwagMcpMerchantTools" checkout --quiet "$MERCHANT_COMMIT"
  run_in_shop "registering SwagMcpMerchantTools" shopware-cli project console plugin:refresh
  run_in_shop "activating SwagMcpMerchantTools" \
    shopware-cli project console plugin:install --activate SwagMcpMerchantTools
  run_in_shop "clearing Shopware cache" shopware-cli project console cache:clear
  MERCHANT=1
fi

run_in_shop "creating integration" \
  shopware-cli project console integration:create "MCP E2E" --admin \
    --access-key "$ACCESS_KEY" --secret-access-key "$SECRET"

ADMIN_TOKEN="$(cd "$SHOP_DIR" && shopware-cli project admin-api --output-token)"
ADMIN_TOKEN="$(printf '%s' "$ADMIN_TOKEN" | tr -d '\r\n')"
if [ -z "$ADMIN_TOKEN" ]; then
  echo "e2e: could not read an Admin API token" >&2
  exit 1
fi

export SHOPWARE_URL="http://127.0.0.1:8000"
export SHOPWARE_ACCESS_KEY_ID="$ACCESS_KEY"
export SHOPWARE_SECRET_ACCESS_KEY="$SECRET"
export SHOPWARE_ADMIN_TOKEN="$ADMIN_TOKEN"
export E2E_MUTATE=1
export E2E_DEMO_DATA=1
export E2E_MERCHANT_TOOLS="$MERCHANT"

echo "e2e: running MCP and Claude Code checks"
node --test "$REPO/tests/e2e.test.mjs"
