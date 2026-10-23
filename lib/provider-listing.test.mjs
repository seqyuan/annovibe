import assert from "node:assert/strict";
import test from "node:test";

const { buildApiKeyProviderList, buildOAuthProviderList } = await import("./provider-listing.ts");

function provider(overrides = {}) {
  return {
    id: "anthropic",
    name: "Anthropic",
    hasApiKeyLogin: true,
    hasOAuth: true,
    status: { configured: false },
    modelCount: 3,
    ...overrides,
  };
}

test("dual-auth providers are listed in both capability lists", () => {
  const inputs = [provider()];
  const apiKey = buildApiKeyProviderList(inputs);
  const oauth = buildOAuthProviderList(inputs);

  assert.equal(apiKey.length, 1);
  assert.equal(apiKey[0].id, "anthropic");
  assert.equal(apiKey[0].supportsOAuth, true);
  assert.equal(oauth.length, 1);
  assert.equal(oauth[0].id, "anthropic");
  assert.equal(oauth[0].supportsApiKey, true);
});

test("an OAuth credential is not reported as an API key configuration", () => {
  const [entry] = buildApiKeyProviderList([
    provider({ status: { configured: true, source: "stored" }, credentialType: "oauth" }),
  ]);
  assert.equal(entry.configured, false);

  const [oauth] = buildOAuthProviderList([
    provider({ status: { configured: true, source: "stored" }, credentialType: "oauth" }),
  ]);
  assert.equal(oauth.loggedIn, true);
});

test("API-key configured providers stay visible in the API-key list", () => {
  const [entry] = buildApiKeyProviderList([
    provider({ status: { configured: true, source: "stored" }, credentialType: "api_key" }),
  ]);
  assert.equal(entry.configured, true);
  assert.equal(entry.source, "stored");
});

test("custom models.json providers are excluded", () => {
  const inputs = [provider({ id: "my-gateway", status: { configured: true, source: "models_json_key" } })];
  assert.deepEqual(buildApiKeyProviderList(inputs), []);
});

test("providers without API-key login are excluded from the API-key list", () => {
  const inputs = [provider({ id: "openai-codex", hasApiKeyLogin: false })];
  assert.deepEqual(buildApiKeyProviderList(inputs), []);
});

test("duplicate provider rows are deduped", () => {
  const inputs = [provider(), provider()];
  assert.equal(buildApiKeyProviderList(inputs).length, 1);
  assert.equal(buildOAuthProviderList(inputs).length, 1);
});
