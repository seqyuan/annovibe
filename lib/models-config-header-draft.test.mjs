import assert from "node:assert/strict";
import test from "node:test";

const {
  addHeaderRemoval,
  blankedHeaders,
  blankSecretsForBaseline,
  headerRemovalPayload,
  stripEmptyHeaderValues,
} = await import("./models-config-header-draft.ts");

const providerOf = (out, name) => out.providers[name];

// ── blankedHeaders：空值保留 / 非空覆盖 ─────────────────────────────────

test("blankedHeaders keeps baseline names with empty values", () => {
  assert.deepEqual(
    blankedHeaders({ Authorization: "" }, { Authorization: "", "X-Tenant": "" }),
    { Authorization: "", "X-Tenant": "" },
  );
});

test("blankedHeaders keeps a newly filled header as empty (value already on disk)", () => {
  assert.deepEqual(
    blankedHeaders({ "X-New": "tok" }, undefined),
    { "X-New": "" },
  );
});

test("blankedHeaders drops a name-only row that has no value and no disk value", () => {
  // 只填名字没填值 → mergeHeaders 不落盘 → 留在编辑器里会立刻 dirty。
  assert.equal(blankedHeaders({ "X-Empty": "" }, undefined), undefined);
});

test("blankedHeaders ignores blank names and returns undefined when nothing is left", () => {
  assert.equal(blankedHeaders({ "  ": "tok", "": "" }, undefined), undefined);
  assert.equal(blankedHeaders(undefined, undefined), undefined);
});

// ── 墓碑：删除后不复活 ─────────────────────────────────────────────────

test("a removed baseline header is not resurrected from the baseline", () => {
  assert.deepEqual(
    blankedHeaders(
      { "X-Tenant": "" },
      { Authorization: "", "X-Tenant": "" },
      ["Authorization"],
    ),
    { "X-Tenant": "" },
  );
});

test("tombstones are case-insensitive, and a header typed back in stays", () => {
  // 大小写不同也算同一个名字（磁盘上是 Authorization，墓碑记成 authorization）。
  assert.deepEqual(
    blankedHeaders({ "X-Keep": "typed" }, { Authorization: "" }, ["authorization"]),
    { "X-Keep": "" },
  );
  // 用户删掉后又手打回同名行 → 墓碑失效，行不该消失（值非空时按「已写盘」保留）。
  assert.deepEqual(
    blankedHeaders({ Authorization: "Bearer new" }, { Authorization: "" }, ["Authorization"]),
    { Authorization: "" },
  );
});

// ── blankSecretsForBaseline ────────────────────────────────────────────

test("blankSecretsForBaseline blanks apiKey and keeps provider/model header keys", () => {
  const out = blankSecretsForBaseline(
    {
      providers: {
        p: {
          apiKey: "sk-plain",
          headers: { Authorization: "" },
          models: [{ id: "a", headers: { "x-api-key": "" } }],
        },
      },
    },
    {
      providers: {
        p: { headers: { Authorization: "", "X-Tenant": "" }, models: [{ id: "a", headers: { "x-api-key": "" } }] },
      },
    },
  );
  assert.equal(providerOf(out, "p").apiKey, "");
  assert.deepEqual(providerOf(out, "p").headers, { Authorization: "", "X-Tenant": "" });
  assert.deepEqual(providerOf(out, "p").models[0].headers, { "x-api-key": "" });
});

test("blankSecretsForBaseline does not resurrect a removed header (provider or model level)", () => {
  const out = blankSecretsForBaseline(
    { providers: { p: { headers: {}, models: [{ id: "a" }] } } },
    {
      providers: {
        p: { headers: { Authorization: "", "X-Tenant": "" }, models: [{ id: "a", headers: { "x-api-key": "" } }] },
      },
    },
    {},
    [
      { provider: "p", names: ["Authorization"] },
      { provider: "p", modelId: "a", names: ["x-api-key"] },
    ],
  );
  assert.deepEqual(providerOf(out, "p").headers, { "X-Tenant": "" });
  assert.equal("headers" in providerOf(out, "p").models[0], false);
});

test("blankSecretsForBaseline follows the rename alias for the baseline headers", () => {
  const out = blankSecretsForBaseline(
    { providers: { "new-name": { headers: { Authorization: "Bearer fresh" } } } },
    { providers: { "old-name": { headers: { Authorization: "", "X-Tenant": "" } } } },
    { "new-name": "old-name" },
  );
  assert.deepEqual(providerOf(out, "new-name").headers, { Authorization: "", "X-Tenant": "" });
});

test("blankSecretsForBaseline pairs models by the last duplicate id (same as the server)", () => {
  const out = blankSecretsForBaseline(
    { providers: { p: { models: [{ id: "dup" }] } } },
    {
      providers: {
        p: {
          models: [
            { id: "dup", headers: { "x-first": "" } },
            { id: "dup", headers: { "x-last": "" } },
          ],
        },
      },
    },
  );
  // 服务端 mergeModelEntries 是 Map.set 遍历（后者胜），编辑器必须一致。
  assert.deepEqual(providerOf(out, "p").models[0].headers, { "x-last": "" });
});

test("blankSecretsForBaseline leaves non-object providers and empty configs alone", () => {
  const broken = { providers: { p: "oops" } };
  assert.deepEqual(blankSecretsForBaseline(broken, { providers: {} }), broken);
  assert.deepEqual(blankSecretsForBaseline({ providers: {} }, { providers: {} }), { providers: {} });
});

// ── stripEmptyHeaderValues ────────────────────────────────────────────

test("stripEmptyHeaderValues drops blank values but never a newly typed one", () => {
  assert.deepEqual(
    stripEmptyHeaderValues({ headers: { Authorization: "", "  ": "  ", "X-New": " tok " } }),
    { headers: { "X-New": " tok " } },
  );
  assert.deepEqual(
    stripEmptyHeaderValues({ headers: { Authorization: "Bearer new" } }),
    { headers: { Authorization: "Bearer new" } },
  );
  const withoutHeaders = { apiKey: "x" };
  assert.equal(stripEmptyHeaderValues(withoutHeaders), withoutHeaders);
  assert.deepEqual(stripEmptyHeaderValues({ headers: { a: "" } }), {});
});

test("stripEmptyHeaderValues drops an already-empty headers object too", () => {
  // `"headers": {}` 与缺省完全等价：留着只会让 test / discover 载荷多一份噪音。
  assert.deepEqual(stripEmptyHeaderValues({ headers: {} }), {});
  assert.deepEqual(stripEmptyHeaderValues({ apiKey: "sk", headers: {} }), { apiKey: "sk" });
  // 全保留时返回同一个引用（调用方的细节比较不会因一次 no-op 变脏）
  const intact = { headers: { a: "1" } };
  assert.equal(stripEmptyHeaderValues(intact), intact);
});

// ── 墓碑累积与提交载荷 ─────────────────────────────────────────────────

test("addHeaderRemoval merges names per scope and dedupes case-insensitively", () => {
  let removed = addHeaderRemoval([], "p", undefined, "Authorization");
  removed = addHeaderRemoval(removed, "p", undefined, "authorization");
  removed = addHeaderRemoval(removed, "p", undefined, "x-api-key");
  removed = addHeaderRemoval(removed, "p", "m1", "Authorization");
  removed = addHeaderRemoval(removed, "p", undefined, "   ");
  assert.deepEqual(removed, [
    { provider: "p", names: ["Authorization", "x-api-key"] },
    { provider: "p", modelId: "m1", names: ["Authorization"] },
  ]);
});

test("headerRemovalPayload drops names typed back in and dead providers", () => {
  const removals = [
    { provider: "p", names: ["Authorization", "X-Tenant"] },
    { provider: "p", modelId: "m1", names: ["x-api-key"] },
    { provider: "gone", names: ["Authorization"] },
  ];
  const payload = headerRemovalPayload(
    {
      providers: {
        // X-Tenant 又出现在配置里 → 不删；X-Tenant 大小写不同也算存在。
        p: { headers: { "x-tenant": "" }, models: [{ id: "m1" }] },
      },
    },
    removals,
  );
  assert.deepEqual(payload, [
    { provider: "p", names: ["Authorization"] },
    { provider: "p", modelId: "m1", names: ["x-api-key"] },
  ]);
});
