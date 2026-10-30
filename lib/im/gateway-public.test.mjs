import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { publicGatewayTokenView, GATEWAY_TOKEN_PREFIX_LENGTH } = await import("./gateway-public.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("the browser view keeps an 8-character prefix and drops the rest of the token", () => {
  const full = "0123456789abcdef0123456789abcdef0123456789abcdef";
  const view = publicGatewayTokenView(full);
  const json = JSON.stringify(view);
  assert.equal(GATEWAY_TOKEN_PREFIX_LENGTH, 8);
  assert.equal(view.gatewayConfigured, true);
  assert.equal(view.gatewayTokenPrefix, "01234567");
  assert.equal(json.includes(full), false);
  assert.equal(json.includes(full.slice(8)), false);
  assert.equal(Object.hasOwn(view, "gatewayToken"), false);
});

test("empty tokens are not configured", () => {
  assert.deepEqual(publicGatewayTokenView(""), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView("   "), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView(null), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView(undefined), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  const short = publicGatewayTokenView("abc");
  assert.equal(short.gatewayConfigured, true);
  assert.equal(short.gatewayTokenPrefix, "abc");
});

test("the project IM route and settings panel do not read the full token", () => {
  const route = readFileSync(join(root, "app/api/im/project/route.ts"), "utf8");
  const panel = readFileSync(join(root, "components/ProjectImPanel.tsx"), "utf8");
  assert.equal(/\bgatewayToken\b/.test(route), false);
  assert.match(route, /publicGatewayTokenView\(ensureImGatewayToken\(\)\)/);
  assert.equal(panel.includes("data.gatewayToken"), false);
  assert.equal(panel.includes("setGatewayToken("), false);
  assert.match(panel, /setGatewayTokenPrefix/);
  assert.match(panel, /gatewayTokenPrefix/);
  // The route always ensures a token before answering, so "保存时生成" was
  // never true; the panel shows the boolean the response already carries.
  assert.match(panel, /setGatewayConfigured/);
  assert.match(panel, /gatewayConfigured/);
  assert.equal(panel.includes("保存时生成"), false);
});
