import assert from "node:assert/strict";
import test from "node:test";

const {
  createDiscoveryBudget,
  discoveryAddressBlockReason,
  fetchModelsFromBaseUrl,
  isFollowableDiscoveryRedirect,
  parseModelList,
} = await import("./model-discovery.ts");

test("local and private literal targets stay allowed", () => {
  for (const url of [
    "http://127.0.0.1:11434",
    "http://[::1]:1234",
    "http://192.168.1.5:8000/v1",
    "http://10.0.0.1",
    "http://172.16.0.1",
    "http://100.64.0.1:8000",
    "http://[fd12::1]",
    "https://llm.example.com/v1",
    // Hostnames are never resolved, so private DNS names are fine too.
    "http://host.docker.internal:11434",
  ]) {
    assert.equal(discoveryAddressBlockReason(url), null, url);
  }
});

test("link-local, metadata and non-http targets are blocked", () => {
  for (const url of [
    "http://169.254.169.254/latest/meta-data",
    "http://[fe80::1]",
    "http://[fd00:ec2::254]",
    "http://100.100.100.200",
    "http://0.0.0.0",
    "http://[::]",
    "http://[::ffff:169.254.169.254]",
    "file:///etc/passwd",
    "ftp://example.com",
  ]) {
    const reason = discoveryAddressBlockReason(url);
    assert.equal(typeof reason, "string", url);
    assert.ok(reason.length > 0, url);
  }
  assert.equal(discoveryAddressBlockReason("http://169.254.169.254/"), "link-local address");
  assert.equal(discoveryAddressBlockReason("http://0.0.0.0"), "unspecified address");
  assert.equal(discoveryAddressBlockReason("http://100.100.100.200"), "cloud metadata address");
  assert.equal(discoveryAddressBlockReason("http://[fd00:ec2::254]"), "cloud metadata address");
});

test("redirect follow rules", () => {
  assert.equal(isFollowableDiscoveryRedirect("http://example.com/v1/models", "http://example.com/v1/models/"), true);
  assert.equal(isFollowableDiscoveryRedirect("http://example.com/v1/models", "https://example.com/v1/models"), true);
  assert.equal(isFollowableDiscoveryRedirect("https://example.com/v1/models", "http://example.com/v1/models"), false);
  assert.equal(isFollowableDiscoveryRedirect("http://example.com/v1/models", "http://internal.example.com/v1/models"), false);
  assert.equal(isFollowableDiscoveryRedirect("http://example.com:8080/v1/models", "http://example.com:9090/v1/models"), false);
  assert.equal(isFollowableDiscoveryRedirect("http://example.com/v1/models", "file:///etc/passwd"), false);
  assert.equal(isFollowableDiscoveryRedirect("http://example.com/v1/models", "http://169.254.169.254/latest/meta-data"), false);
});

test("exhausted budget fails without a socket call", async () => {
  const budget = createDiscoveryBudget(0);
  const error = await fetchModelsFromBaseUrl("http://127.0.0.1:9", "", budget).then(
    () => undefined,
    (reason) => reason,
  );
  assert.ok(error instanceof Error);
  assert.match(error.message, /budget exhausted/);
});

test("parseModelList reads the OpenAI data shape", () => {
  const models = parseModelList({ data: [{ id: "x", name: "X" }] });
  assert.equal(models.length, 1);
  assert.equal(models[0].id, "x");
  assert.equal(models[0].name, "X");
});
