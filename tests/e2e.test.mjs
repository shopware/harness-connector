// End-to-end tests against a real Shopware MCP endpoint and the Claude Code plugin.
// Started by scripts/e2e.sh, which provisions the shop, seeds demo data in disposable mode and exports the connection values.
// Zero dependencies; expects Node 20+ (CI uses Node 22).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before, describe, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const adminToken = process.env.SHOPWARE_ADMIN_TOKEN || "";
const mutate = process.env.E2E_MUTATE === "1";
const merchant = process.env.E2E_MERCHANT_TOOLS === "1";
const demoData = process.env.E2E_DEMO_DATA === "1";
const skipWithoutAllowlist = adminToken ? false : "existing shop mode does not provision the allowlist";
const skipWrite = mutate ? false : "existing shop mode does not write data";
const skipMerchant = merchant ? false : "merchant tools are not enabled (E2E_MERCHANT_TOOLS=1)";
const skipWithoutDemoData = demoData ? false : "demo data is only seeded in the disposable shop";

const context = {};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function resolveEndpoint(pluginDir) {
  const config = readJson(path.join(pluginDir, ".mcp.json"));
  const server = config.mcpServers?.shopware;
  assert.ok(server && typeof server.url === "string", ".mcp.json must define an HTTP server named shopware");
  const shopUrl = (process.env.SHOPWARE_URL || "").replace(/\/+$/, "");
  assert.ok(shopUrl, "missing environment variable SHOPWARE_URL");
  const values = {
    shopware_mcp_url: `${shopUrl}/api/_mcp?toolsets=entity,order,merchant-analytics,merchant-sales,merchant-catalog`,
    shopware_access_key_id: process.env.SHOPWARE_ACCESS_KEY_ID || "",
    shopware_secret_access_key: process.env.SHOPWARE_SECRET_ACCESS_KEY || "",
  };
  for (const [key, value] of Object.entries(values)) {
    assert.ok(value, `missing environment variable for ${key}`);
  }
  const substitute = (text, label) => {
    const value = String(text).replace(/\$\{user_config\.([A-Za-z0-9_]+)\}/g, (_, key) => {
      assert.ok(key in values, `unknown user_config placeholder in ${label}: ${key}`);
      return values[key];
    });
    assert.ok(!/\$\{[^}]+\}/.test(value), `unresolved placeholder in ${label}`);
    return value;
  };
  const url = substitute(server.url, "server.url");
  const headers = {};
  for (const [key, value] of Object.entries(server.headers || {})) {
    headers[key] = substitute(value, `server.headers.${key}`);
  }
  return { url, headers, values, shopUrl };
}

function parseMessage(text) {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Streamable HTTP can answer with server-sent events.
  }
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Ignore non-JSON event payloads.
    }
  }
  if (messages.length) return messages[messages.length - 1];
  assert.fail(`cannot parse MCP response: ${text.slice(0, 500)}`);
}

class McpClient {
  constructor(url, headers) {
    this.url = url;
    this.headers = headers;
    this.session = null;
    this.nextId = 1;
  }

  async send(payload, extraHeaders = {}) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...this.headers,
      ...extraHeaders,
    };
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    const response = await fetch(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.session = session;
    return { status: response.status, headers: response.headers, text: await response.text() };
  }

  async request(method, params = {}) {
    const id = this.nextId++;
    const response = await this.send({ jsonrpc: "2.0", id, method, params });
    assert.equal(response.status, 200, `${method}: HTTP ${response.status}: ${response.text.slice(0, 300)}`);
    const message = parseMessage(response.text);
    assert.equal(message?.id, id, `${method}: response did not match request id ${id}`);
    return message;
  }

  async requestOk(method, params = {}) {
    const message = await this.request(method, params);
    assert.ok(!message.error, `${method} failed: ${JSON.stringify(message.error)}`);
    return message.result;
  }

  async initialize() {
    const result = await this.requestOk("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "harness-connector-e2e", version: "1.0" },
    });
    const notified = await this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.ok([200, 202, 204].includes(notified.status),
      `notifications/initialized returned HTTP ${notified.status}`);
    return result;
  }

  async callTool(name, args) {
    const message = await this.request("tools/call", { name, arguments: args });
    if (message.error) return { rpcError: message.error };
    return message.result;
  }
}

function contentText(result) {
  if (!Array.isArray(result?.content)) return "";
  return result.content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

function toolOk(result, label) {
  assert.ok(!result.rpcError, `${label} rejected: ${JSON.stringify(result.rpcError)}`);
  assert.notEqual(result.isError, true,
    `${label} returned an error: ${contentText(result) || JSON.stringify(result)}`);
  return result;
}

async function adminRequest(base, token, endpoint, init) {
  const response = await fetch(`${base}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  assert.ok(response.ok, `Admin API ${endpoint} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function integrationId(base, token, accessKey) {
  const result = await adminRequest(base, token, "/api/search/integration", {
    method: "POST",
    body: JSON.stringify({
      filter: [{ type: "equals", field: "accessKey", value: accessKey }],
      limit: 1,
    }),
  });
  assert.equal(result.data?.length, 1, `integration ${accessKey} not found`);
  return result.data[0].id;
}

async function saveAllowlist(base, token, id, allowlist) {
  const response = await fetch(`${base}/api/_action/integration/${encodeURIComponent(id)}/mcp-allowlist`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ allowlist }),
  });
  const text = await response.text();
  assert.ok(response.ok, `saving MCP allowlist failed: HTTP ${response.status}: ${text.slice(0, 300)}`);
}

function allowlist(merchant) {
  return {
    tools: [
      "shopware-entity-search",
      "shopware-entity-read",
      "shopware-entity-schema",
      "shopware-entity-aggregate",
      "shopware-entity-upsert",
      "shopware-order-state",
      "shopware-tool-search",
      "shopware-toolsets-list",
      "shopware-toolset-enable",
      ...(merchant
        ? [
            "merchant-order-summary",
            "merchant-revenue-report",
            "merchant-bestseller-report",
            "merchant-storefront-search",
            "merchant-product-create",
          ]
        : []),
    ],
    resources: ["shopware://entities", "shopware://state-machines", "shopware://sales-channels"],
    prompts: [],
  };
}

async function ensureAllowlist() {
  if (!context.adminToken || context.allowlistSaved) return;
  const id = await integrationId(context.shopUrl, context.adminToken, context.values.shopware_access_key_id);
  await saveAllowlist(context.shopUrl, context.adminToken, id, allowlist(merchant));
  context.allowlistSaved = true;
}

async function mcpClient() {
  await ensureAllowlist();
  if (!context.client) {
    const client = new McpClient(context.url, context.headers);
    const initialized = await client.initialize();
    assert.equal(initialized.serverInfo?.name, "Shopware", "unexpected MCP serverInfo");
    context.client = client;
  }
  return context.client;
}

async function searchSalesChannel(client) {
  const searchResult = toolOk(
    await client.callTool("shopware-entity-search", { entity: "sales_channel", limit: 1 }),
    "sales channel search",
  );
  const searchData = searchResult.structuredContent;
  assert.ok(Array.isArray(searchData?.result) && searchData.result.length === 1,
    "sales channel search did not return one record");
  assert.equal(typeof searchData._meta?.total, "number", "sales channel search has no _meta.total");
  const salesChannel = searchData.result[0];
  assert.ok(salesChannel.currencyId && salesChannel.languageId, "sales channel has no currencyId/languageId");
  return salesChannel;
}

async function productPayload(client) {
  const salesChannel = await searchSalesChannel(client);
  const taxResult = toolOk(
    await client.callTool("shopware-entity-search", { entity: "tax", limit: 1 }),
    "tax search",
  );
  const taxId = taxResult.structuredContent?.result?.[0]?.id;
  assert.ok(taxId, "tax search returned no tax");
  return {
    productNumber: "E2E-PRODUCT-1",
    name: "E2E product",
    stock: 5,
    taxId,
    price: [{ currencyId: salesChannel.currencyId, gross: 10, net: 8.4, linked: false }],
    translations: { [salesChannel.languageId]: { name: "E2E product" } },
  };
}

describe("Shopware MCP end-to-end", { concurrency: false }, () => {
  before(() => {
    const pluginDir = process.env.E2E_PLUGIN_DIR;
    assert.ok(pluginDir, "E2E_PLUGIN_DIR must be set by scripts/e2e.sh");
    context.pluginDir = pluginDir;
    context.manifest = readJson(path.join(pluginDir, ".claude-plugin/plugin.json"));
    context.adminToken = adminToken;
    context.client = null;
    context.allowlistSaved = false;
    Object.assign(context, resolveEndpoint(pluginDir));
  });

  test("empty MCP allowlist advertises only discovery tools", { skip: skipWithoutAllowlist }, async () => {
    const client = new McpClient(context.url, context.headers);
    await client.initialize();
    const tools = (await client.requestOk("tools/list")).tools.map((tool) => tool.name);
    assert.ok(tools.includes("shopware-tool-search"), "empty allowlist must advertise discovery tools");
    assert.ok(!tools.includes("shopware-entity-search"), "empty allowlist must not advertise entity tools");
    const denied = await client.callTool("shopware-entity-search", { entity: "sales_channel", limit: 1 });
    assert.equal(denied.rpcError?.code, -32001,
      `empty allowlist must reject entity search: ${JSON.stringify(denied.rpcError)}`);
  });

  test("MCP server advertises discovery tools and configured toolsets", async () => {
    const client = await mcpClient();
    const toolNames = (await client.requestOk("tools/list")).tools.map((tool) => tool.name);
    for (const name of ["shopware-tool-search", "shopware-toolsets-list", "shopware-toolset-enable"]) {
      assert.ok(toolNames.includes(name), `discovery tool ${name} not advertised`);
    }
    const query = new URL(context.url).searchParams;
    if (query.has("toolsets")) {
      assert.ok(toolNames.includes("shopware-entity-search"),
        "toolsets URL must advertise shopware-entity-search");
      assert.ok(toolNames.includes("shopware-order-state"),
        "toolsets URL must advertise shopware-order-state");
    }
  });

  test("MCP server lists and serves its resources", async () => {
    const client = await mcpClient();
    const resourceList = await client.requestOk("resources/list");
    const resourceUris = (resourceList.resources || []).map((resource) => resource.uri);
    for (const uri of ["shopware://entities", "shopware://state-machines", "shopware://sales-channels"]) {
      assert.ok(resourceUris.includes(uri), `resource ${uri} not advertised`);
    }
    const readResource = async (uri) => {
      const result = await client.requestOk("resources/read", { uri });
      const text = result.contents?.[0]?.text;
      assert.equal(typeof text, "string", `resource ${uri} returned no text`);
      return JSON.parse(text);
    };
    const entities = await readResource("shopware://entities");
    for (const entity of ["product", "order", "sales_channel"]) {
      assert.ok(entities.includes(entity), `entities resource missing ${entity}`);
    }
    const stateMachines = await readResource("shopware://state-machines");
    assert.ok(stateMachines.some((machine) => machine.technicalName === "order.state"),
      "state machines resource missing order.state");
    const salesChannels = await readResource("shopware://sales-channels");
    assert.ok(Array.isArray(salesChannels) && salesChannels.length > 0, "sales channels resource is empty");
  });

  test("entity schema returns product fields", async () => {
    const client = await mcpClient();
    const schemaResult = toolOk(
      await client.callTool("shopware-entity-schema", { entity: "product" }),
      "entity schema",
    );
    const schema = JSON.parse(contentText(schemaResult) || JSON.stringify(schemaResult.structuredContent));
    assert.ok(Array.isArray(schema.fields) && schema.fields.some((field) => field.name === "id"),
      "product schema has no id field");
  });

  test("entity search returns a sales channel with metadata", async () => {
    await searchSalesChannel(await mcpClient());
  });

  test("entity aggregate returns an order count", async () => {
    const client = await mcpClient();
    const aggregateResult = toolOk(
      await client.callTool("shopware-entity-aggregate", {
        entity: "order",
        aggregations: JSON.stringify([{ name: "order_count", type: "count", field: "id" }]),
      }),
      "order aggregate",
    );
    const count = aggregateResult.structuredContent?.aggregations?.order_count?.count;
    assert.equal(typeof count, "number", "order aggregate returned no count");
    if (demoData) assert.ok(count > 0, "demo data must contain orders");
  });

  test("entity search returns demo orders with metadata", { skip: skipWithoutDemoData }, async () => {
    const client = await mcpClient();
    const searchResult = toolOk(
      await client.callTool("shopware-entity-search", {
        entity: "order",
        criteria: JSON.stringify({
          limit: 5,
          includes: { order: ["orderNumber", "amountTotal"] },
        }),
      }),
      "order search",
    );
    const searchData = searchResult.structuredContent;
    assert.ok(Array.isArray(searchData?.result) && searchData.result.length > 0,
      "demo orders are missing");
    assert.equal(typeof searchData._meta?.total, "number", "order search has no _meta.total");
    assert.ok(searchData._meta.total >= searchData.result.length,
      "order search total is smaller than the returned result");
    for (const order of searchData.result) {
      assert.ok(order.orderNumber, "demo order has no orderNumber");
      assert.equal(typeof order.amountTotal, "number", "demo order has no numeric amountTotal");
    }
  });

  test("reporting aggregate returns revenue per currency", { skip: skipWithoutDemoData }, async () => {
    const client = await mcpClient();
    const aggregateResult = toolOk(
      await client.callTool("shopware-entity-aggregate", {
        entity: "order",
        aggregations: JSON.stringify([
          {
            name: "per_currency",
            type: "terms",
            field: "currencyId",
            aggregation: { name: "revenue", type: "sum", field: "amountTotal" },
          },
        ]),
      }),
      "revenue aggregate",
    );
    const buckets = aggregateResult.structuredContent?.aggregations?.per_currency?.buckets;
    assert.ok(Array.isArray(buckets) && buckets.length > 0, "revenue aggregate returned no buckets");
    for (const bucket of buckets) {
      assert.ok(bucket.key, "revenue bucket has no currency key");
      assert.equal(typeof bucket.revenue?.sum, "number", "revenue bucket has no sum");
    }
    assert.ok(buckets.some((bucket) => bucket.revenue.sum > 0), "revenue aggregate is all zero");
  });

  test("unknown entity is rejected with invalid_arguments", async () => {
    const client = await mcpClient();
    const missing = await client.callTool("shopware-entity-search", { entity: "does_not_exist" });
    assert.equal(missing.isError, true,
      `unknown entity did not fail: ${JSON.stringify(missing).slice(0, 500)}`);
    assert.equal(missing.structuredContent?.error?.code, "invalid_arguments",
      `unknown entity did not return invalid_arguments: ${JSON.stringify(missing).slice(0, 500)}`);
  });

  test("allowlist rejects entity delete", async () => {
    const client = await mcpClient();
    const deniedDelete = await client.callTool("shopware-entity-delete", { entity: "product", ids: "[]" });
    assert.equal(deniedDelete.rpcError?.code, -32001,
      `delete must be rejected by allowlist: ${JSON.stringify(deniedDelete.rpcError)}`);
  });

  test("order state reports a missing order as not_found", async () => {
    const client = await mcpClient();
    const orderState = await client.callTool("shopware-order-state", {
      orderNumber: "999999999",
      orderAction: "process",
      dryRun: true,
    });
    assert.equal(orderState.isError, true,
      `missing order did not fail: ${JSON.stringify(orderState).slice(0, 500)}`);
    assert.equal(orderState.structuredContent?.error?.code, "not_found",
      `missing order did not return not_found: ${JSON.stringify(orderState).slice(0, 500)}`);
  });

  test("product upsert dry run accepts a product payload", async () => {
    const client = await mcpClient();
    const payload = await productPayload(client);
    toolOk(
      await client.callTool("shopware-entity-upsert", {
        entity: "product",
        payload: JSON.stringify(payload),
        dryRun: true,
      }),
      "product upsert dry run",
    );
  });

  test("product upsert stores and finds the product", { skip: skipWrite }, async () => {
    const client = await mcpClient();
    const payload = await productPayload(client);
    toolOk(
      await client.callTool("shopware-entity-upsert", {
        entity: "product",
        payload: JSON.stringify(payload),
        dryRun: false,
      }),
      "product upsert",
    );
    const stored = toolOk(
      await client.callTool("shopware-entity-search", {
        entity: "product",
        criteria: JSON.stringify({
          filter: [{ type: "equals", field: "productNumber", value: payload.productNumber }],
          limit: 1,
        }),
      }),
      "product lookup",
    );
    assert.equal(stored.structuredContent?.result?.length, 1, "created product not found");
  });

  test("merchant order summary reports a missing order", { skip: skipMerchant }, async () => {
    const client = await mcpClient();
    const merchantResult = await client.callTool("merchant-order-summary", { orderNumber: "999999999" });
    assert.ok(!merchantResult.rpcError, `merchant tool rejected: ${JSON.stringify(merchantResult.rpcError)}`);
    assert.equal(merchantResult.isError, true, "missing order summary must fail");
    const message = contentText(merchantResult).toLowerCase();
    assert.ok(message.includes("not found"),
      `unexpected merchant result: ${message || JSON.stringify(merchantResult)}`);
  });

  test("invalid credentials return 401 with an auth challenge", async () => {
    const bad = {
      ...context.headers,
      "sw-access-key": "SWIAINVALID0001",
      "sw-secret-access-key": "invalid-secret",
    };
    const response = await fetch(context.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...bad,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "harness-connector-e2e", version: "1.0" },
        },
      }),
    });
    await response.text();
    assert.equal(response.status, 401, `invalid credentials: expected 401, got ${response.status}`);
    const authenticate = response.headers.get("www-authenticate") || "";
    assert.match(authenticate, /bearer/i, `invalid credentials: WWW-Authenticate missing Bearer: ${authenticate}`);
    assert.ok(authenticate.includes("resource_metadata"),
      `invalid credentials: WWW-Authenticate missing resource_metadata: ${authenticate}`);
  });

  test("Claude Code lists the plugin MCP server as connected", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shopware-plugin-check-"));
    try {
      const settings = path.join(temp, "settings.json");
      fs.writeFileSync(settings, JSON.stringify({
        pluginConfigs: {
          [context.manifest.name]: { options: context.values },
        },
      }));
      const result = spawnSync(
        "claude",
        ["--plugin-dir", context.pluginDir, "--setting-sources", "project", "--settings", settings, "mcp", "list"],
        {
          cwd: temp,
          env: {
            ...process.env,
            HOME: path.join(temp, "home"),
            CLAUDE_CONFIG_DIR: path.join(temp, "home", ".claude"),
            ANTHROPIC_API_KEY: "",
            CLAUDE_CODE_OAUTH_TOKEN: "",
          },
          encoding: "utf8",
          timeout: 120000,
        },
      );
      const output = `${result.stdout || ""}\n${result.stderr || ""}`.replace(/\u001b\[[0-9;]*m/g, "");
      assert.ok(!result.error, `claude mcp list failed to start: ${result.error?.message || result.error}`);
      assert.equal(result.status, 0, `claude mcp list exited ${result.status}:\n${output.slice(0, 1200)}`);
      assert.match(output, new RegExp(`plugin:${context.manifest.name}:shopware:[^\\n]*Connected`),
        `claude mcp list did not show plugin:${context.manifest.name}:shopware connected:\n${output.slice(0, 1200)}`);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
