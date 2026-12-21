#!/usr/bin/env python3
"""Strict structural checks for the plugin. Run: python3 scripts/check.py"""
import os
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILLS = ["shopware-mcp-basics", "shopware-setup", "shopware-orders", "shopware-products", "shopware-reporting"]  # each skill task appends its skill name here
DOMAIN_SKILLS = {"shopware-orders", "shopware-products", "shopware-reporting"}
USER_CONFIG_KEYS = {"shopware_url", "shopware_access_key_id", "shopware_secret_access_key"}
SENSITIVE_KEYS = {"shopware_access_key_id", "shopware_secret_access_key"}
errors = []


def check(cond, msg):
    if not cond:
        errors.append(msg)


def read_json(rel):
    try:
        return json.loads((ROOT / rel).read_text())
    except (OSError, ValueError) as e:
        errors.append(f"{rel}: {e}")
        return {}


manifest = read_json(".claude-plugin/plugin.json")
check(manifest.get("name") == "shopware", "plugin.json: name must be shopware")
check(re.fullmatch(r"\d+\.\d+\.\d+", manifest.get("version", "")), "plugin.json: version must be semver")
check(manifest.get("mcpServers") == "./.mcp.json", "plugin.json: mcpServers must be ./.mcp.json")

user_config = manifest.get("userConfig", {})
check(set(user_config) == USER_CONFIG_KEYS, f"plugin.json: userConfig must have exactly {sorted(USER_CONFIG_KEYS)}, found {sorted(user_config)}")
for key, spec in user_config.items():
    check(spec.get("required") is True, f"plugin.json: userConfig.{key} must be required: true")
    want_sensitive = key in SENSITIVE_KEYS
    check(spec.get("sensitive", False) is want_sensitive, f"plugin.json: userConfig.{key} sensitive must be {want_sensitive}")

mcp = read_json(".mcp.json")
check(list(mcp.get("mcpServers", {})) == ["shopware"], ".mcp.json: exactly one server named shopware")
mcp_text = json.dumps(mcp)
mcp_user_config_keys = set(re.findall(r"\$\{user_config\.(\w+)\}", mcp_text))
check(mcp_user_config_keys == USER_CONFIG_KEYS, f".mcp.json: must reference exactly {sorted(USER_CONFIG_KEYS)}, found {sorted(mcp_user_config_keys)}")
plain_vars = re.findall(r"\$\{(?!user_config\.)(\w+)\}", mcp_text)
check(not plain_vars, f".mcp.json: must not reference plain env vars, found {sorted(set(plain_vars))}")

hooks = read_json("hooks/hooks.json")
entries = hooks.get("hooks", {}).get("PreToolUse", [])
command_of = lambda e: " ; ".join(h.get("command", "") for h in e.get("hooks", []))
blockers = [e.get("matcher", "") for e in entries if command_of(e).rstrip().endswith("exit 2") and "guard-upsert.sh" not in command_of(e)]
guards = [e for e in entries if "guard-upsert.sh" in command_of(e)]
prefix = "mcp__plugin_shopware_shopware__"
for tool in ["shopware-entity-delete", "shopware-system-config-read", "shopware-system-config-write", "shopware-theme-config",
             "shopware-media-upload", "swag-admin-users-set-active", "merchant-order-delete", "some-future-tool", "merchant-customer-remove", "merchant-cart-checkout", "merchant-cart-manage", "merchant-order-cancel", "merchant-customer-update", "merchant-order-summary-x"]:
    check(any(re.search(m, prefix + tool) for m in blockers), f"hooks.json: {tool} must be blocked")
for tool in ["shopware-entity-search", "shopware-entity-read", "shopware-entity-schema", "shopware-entity-aggregate",
             "shopware-entity-upsert", "shopware-order-state", "shopware-toolsets-list", "shopware-toolset-enable", "shopware-tool-search",
             "merchant-storefront-search", "merchant-product-create", "merchant-bestseller-report",
             "merchant-revenue-report", "merchant-order-summary", "merchant-customer-lookup", "merchant-checkout-methods"]:
    check(not any(re.search(m, prefix + tool) for m in blockers), f"hooks.json: {tool} must not be blocked")
check(not any(re.search(m, "mcp__shopware__shopware-entity-delete") for m in blockers), "hooks.json: must not govern other servers")
check("\r" not in (ROOT / "hooks/guard-upsert.sh").read_bytes().decode(), "guard-upsert.sh: must have LF line endings")
check(len(guards) == 1 and re.search(guards[0].get("matcher", ""), prefix + "shopware-entity-upsert"), "hooks.json: shopware-entity-upsert must be guarded")
compact = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))  # what Claude Code sends: compact, raw UTF-8


def guard(tool_input, env=None):
    cmd = command_of(guards[0]).replace("${CLAUDE_PLUGIN_ROOT}", str(ROOT))
    stdin = compact({"cwd": "C:\\Users\\x", "tool_name": prefix + "shopware-entity-upsert", "tool_input": tool_input})
    r = subprocess.run(["sh", "-c", cmd], input=stdin, capture_output=True, text=True, encoding="utf-8", cwd=ROOT, env=env)
    return r.returncode, r.stderr


def upsert(entity, payload):
    return {"entity": entity, "payload": payload if isinstance(payload, str) else compact(payload), "dryRun": True}


price = [{"currencyId": "c", "gross": 119.0, "net": 100.0, "linked": True}]
cases = [
    (upsert("product", {"id": "p", "stock": 50}), 0),
    (upsert("product", {"id": "p", "price": price}), 0),
    # Price entry exactly as the test shop (6.7) returned it from shopware-entity-search.
    (upsert("product", {"id": "p", "price": [{"extensions": [], "currencyId": "c", "net": 0.84, "gross": 1, "linked": True,
                                              "listPrice": None, "percentage": None, "regulationPrice": None, "apiAlias": "price"}]}), 0),
    # Shape of a price entry as Shopware returns it (Price struct + Struct extensions), echoed back by the price skill.
    (upsert("product", {"id": "p", "price": [{"currencyId": "c", "net": 84.03, "gross": 100.0, "linked": True,
                                              "listPrice": {"currencyId": "c", "net": 100.84, "gross": 120.0, "linked": True, "listPrice": None, "percentage": None, "regulationPrice": None, "extensions": []},
                                              "percentage": {"net": 16.67, "gross": 16.67}, "regulationPrice": None, "extensions": []}]}), 0),
    (upsert("product", [{"id": "p", "active": False}, {"id": "q", "active": False}]), 0),
    (upsert("product", {"name": "Schuhe für Kinder", "productNumber": "SW1", "stock": 0, "taxId": "t", "price": price, "active": False, "description": "Größe 30–35"}), 0),
    (upsert("product_category", {"productId": "p", "categoryId": "c"}), 0),
    (upsert("product", {"id": "p", "categories": [{"id": "c"}]}), 2),
    (upsert("product", {"id": "p", "visibilities": [{"salesChannelId": "s", "visibility": 30}]}), 2),
    (upsert("product", {"id": "p", "categories": [{"id": "root", "active": False, "description": "<b>x</b>"}]}), 2),
    (upsert("product_category", {"productId": "p", "category": {"id": "c", "active": False}}), 2),
    (upsert("order_delivery", {"id": "d", "trackingCodes": ["1Z: x, y"]}), 0),
    (upsert("product_visibility", {"productId": "p", "salesChannelId": "s", "visibility": 30}), 0),
    (upsert("product", {"id": "p", "entity": "user"}), 2),
    (upsert("product", {"id": "p", "tax": {"id": "t", "taxRate": 0}}), 2),
    (upsert("product", {"id": "p", "tax": {"id": "t"}}), 2),
    (upsert("product", {"id": "p", "visibilities": [{"salesChannel": {"systemConfigs": [{"configurationKey": "k"}]}}]}), 2),
    (upsert("order_delivery", {"id": "d", "order": {"orderCustomer": {"customer": {"email": "a@x"}}}}), 2),
    (upsert("order_delivery", {"id": "d", "stateId": "s"}), 2),
    (upsert("product", {"id": "p", "description": "say \"hi\""}), 2),
    (upsert("product", '{"id":"p","\\u0074ax":{"id":"t"}}'), 2),
    ({"entity": "product", "payload": {"id": "p", "stock": 1}}, 2),
    (upsert("system_config", {"id": "x"}), 2),
    (upsert("user", {"id": "x"}), 2),
    (upsert("Product", {"id": "x"}), 2),
    (upsert("p*", {"id": "x"}), 2),
    ({"payload": "{}"}, 2),
    # A nested decoy must not stand in for a non-string payload or entity.
    ({"entity": "product", "payload": {"payload": "{\"id\":\"p\"}", "tax": {"id": "t"}}}, 2),
    ({"entity": ["user"], "payload": "{\"id\":\"p\"}", "x": {"entity": "product"}}, 2),
    ({"entity": "user\n", "payload": "{\"id\":\"p\"}", "x": {"entity": "product"}}, 2),
]
for tool_input, want in cases:
    got, _ = guard(tool_input) if guards else (None, "")
    check(got == want, f"guard-upsert.sh: {compact(tool_input)} exit {got}, want {want}")
# A legacy multibyte locale must not change what the guard sees (a UTF-8 tail byte plus a backslash read as one character).
for loc in ["zh_CN.GBK", "zh_CN.GB18030", "ja_JP.SJIS", "zh_TW.Big5"]:
    for tool_input, want in [(upsert("product", {"id": "p", "name": "夏", "tax": {"id": "t", "taxRate": 0}}), 2),
                             (upsert("order_delivery", {"id": "d", "trackingCodes": ["夏"], "order": {"orderCustomer": {"id": "c"}}}), 2),
                             (upsert("product", {"id": "p", "description": "Größe 30–35"}), 0)]:
        got, _ = guard(tool_input, {**os.environ, "LC_ALL": loc, "LANG": loc}) if guards else (None, "")
        check(got == want, f"guard-upsert.sh under {loc}: {compact(tool_input)} exit {got}, want {want}")
# Format problems must not read like a final policy block, so Claude resends instead of giving up.
for tool_input in [{"entity": "product", "payload": {"id": "p", "stock": 1}}, upsert("product", '{\n  "id": "p"\n}'),
                   upsert("product", {"name": "x", "categories": [{"id": "c"}]}), upsert("product", {"id": "p", "visibilities": [{"salesChannelId": "s"}]})]:
    _, err = guard(tool_input) if guards else (None, "")
    check(err.startswith("Payload format rejected"), f"guard-upsert.sh: format error must not say Blocked: {err.strip()[:60]}")

for name in SKILLS:
    path = ROOT / "skills" / name / "SKILL.md"
    if not path.exists():
        errors.append(f"{name}: missing SKILL.md")
        continue
    text = path.read_text()
    parts = text.split("---", 2)
    if not text.startswith("---") or len(parts) < 3:
        errors.append(f"{name}: missing frontmatter")
        continue
    front, body = parts[1], parts[2]
    check(re.search(rf"^name: {re.escape(name)}$", front, re.M), f"{name}: frontmatter name must equal directory")
    check("This skill should be used when" in front, f"{name}: description must use trigger phrasing")
    check(len(body.split()) < 2000, f"{name}: body over 2000 words")
    if name in DOMAIN_SKILLS:
        check("shopware-mcp-basics" in body, f"{name}: must reference shopware-mcp-basics")

for f in ROOT.rglob("*"):
    if f.is_file() and ".git" not in f.parts and f.suffix in {".md", ".json"}:
        check(not re.search(r"SWIA[A-Z0-9]{10,}", f.read_text()), f"{f.relative_to(ROOT)}: looks like a real access key")

print("\n".join(errors) or "OK")
sys.exit(1 if errors else 0)
