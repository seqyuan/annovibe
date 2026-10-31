import assert from "node:assert/strict";
import test from "node:test";

const {
  addHeaderRemoval,
  blankedHeaders,
  blankSecretsForBaseline,
  headerRemovalPayload,
  headerScopeOf,
  stripEmptyHeaderValues,
} = await import("./models-config-header-draft.ts");

const providerOf = (out, name) => out.providers[name];

// ── headerScopeOf：三态与缺省推断 ──────────────────────────────────────

test("headerScopeOf resolves the explicit kind for all three scopes", () => {
  assert.equal(headerScopeOf({ provider: "p", kind: "provider", names: ["a"] }), "provider");
  assert.equal(headerScopeOf({ provider: "p", kind: "model", modelId: "m", names: ["a"] }), "model");
  assert.equal(
    headerScopeOf({ provider: "p", kind: "modelOverride", modelId: "m", names: ["a"] }),
    "modelOverride",
  );
});

test("headerScopeOf infers provider vs model for tombstones without kind", () => {
  // 0.8.164 的两级墓碑：没有 kind 时必须沿用旧推断，否则老客户端/老墓碑会整条失效。
  assert.equal(headerScopeOf({ provider: "p", names: ["a"] }), "provider");
  assert.equal(headerScopeOf({ provider: "p", modelId: "m", names: ["a"] }), "model");
  // 空 / 未知 kind 退回推断（服务端 removalKind() 同口径，宁可沿旧语义也不丢墓碑）。
  assert.equal(headerScopeOf({ provider: "p", kind: "", modelId: "m", names: ["a"] }), "model");
  assert.equal(headerScopeOf({ provider: "p", kind: "bogus", names: ["a"] }), "provider");
});

test("headerScopeOf keeps an explicit provider kind even with a modelId", () => {
  assert.equal(headerScopeOf({ provider: "p", kind: "provider", modelId: "m", names: ["a"] }), "provider");
});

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

test("blankSecretsForBaseline blanks modelOverride headers and keeps the other fields", () => {
  const out = blankSecretsForBaseline(
    {
      providers: {
        p: {
          modelOverrides: {
            m: { api: "openai", contextWindow: 2000, headers: { Authorization: "Bearer new", "X-New": "tok" } },
          },
        },
      },
    },
    {
      providers: {
        p: {
          modelOverrides: {
            m: { api: "resp", headers: { Authorization: "", "X-Tenant": "" } },
            ghost: { headers: { "X-Ghost": "" } },
          },
        },
      },
    },
    {},
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["X-Tenant"] }],
  );
  const overrides = providerOf(out, "p").modelOverrides;
  // 基线有的键 + 本次填了值的键都留成 ""；墓碑里的键（X-Tenant）不复活。
  assert.deepEqual(overrides.m.headers, { Authorization: "", "X-New": "" });
  // 其它字段原样保留（用本次编辑的值，不回退到基线）。
  assert.equal(overrides.m.api, "openai");
  assert.equal(overrides.m.contextWindow, 2000);
  // 配置里已经不存在的 override 不会被基线补回来。
  assert.equal("ghost" in overrides, false);
});

test("blankSecretsForBaseline deletes an emptied override headers key but keeps the entry", () => {
  const out = blankSecretsForBaseline(
    {
      providers: {
        p: {
          modelOverrides: {
            // 名字行已被用户删掉（墓碑生效），只剩一条只填名字没填值的行。
            m: { reasoning: false, headers: { "X-Empty": "" } },
            broken: "oops",
          },
        },
      },
    },
    { providers: { p: { modelOverrides: { m: { headers: { Authorization: "" } } } } } },
    {},
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization"] }],
  );
  const overrides = providerOf(out, "p").modelOverrides;
  // 值清空 → 删 headers 键；条目本身（以及它的其它字段）留下。
  assert.deepEqual(overrides.m, { reasoning: false });
  // 非对象条目原样透传，不悄悄删数据。
  assert.equal(overrides.broken, "oops");
});

test("blankSecretsForBaseline only applies override tombstones to modelOverrides", () => {
  const out = blankSecretsForBaseline(
    // 用户只删了 override 里的那行；models[] 里的同名 header 仍在。
    { providers: { p: { models: [{ id: "m", headers: {} }], modelOverrides: { m: {} } } } },
    {
      providers: {
        p: {
          models: [{ id: "m", headers: { Authorization: "" } }],
          modelOverrides: { m: { headers: { Authorization: "" } } },
        },
      },
    },
    {},
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization"] }],
  );
  // 同名 id、同名的 header：override 级墓碑只删 override 里的那份。
  assert.deepEqual(providerOf(out, "p").models[0].headers, { Authorization: "" });
  assert.equal("headers" in providerOf(out, "p").modelOverrides.m, false);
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
    { provider: "p", kind: "provider", names: ["Authorization", "x-api-key"] },
    { provider: "p", kind: "model", modelId: "m1", names: ["Authorization"] },
  ]);
});

test("addHeaderRemoval keeps model and modelOverride tombstones for the same id apart", () => {
  // 同一个 modelId 可以同时存在于 models[] 与 modelOverrides：只按 id 合并会串台。
  let removed = addHeaderRemoval([], "p", "m", "Authorization", "model");
  removed = addHeaderRemoval(removed, "p", "m", "Authorization", "modelOverride");
  removed = addHeaderRemoval(removed, "p", "m", "X-Tenant", "modelOverride");
  removed = addHeaderRemoval(removed, "p", "m", "x-tenant", "modelOverride");
  assert.deepEqual(removed, [
    { provider: "p", kind: "model", modelId: "m", names: ["Authorization"] },
    { provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization", "X-Tenant"] },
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

test("headerRemovalPayload keeps an override tombstone only while the override exists", () => {
  const removals = [
    { provider: "p", kind: "modelOverride", modelId: "m", names: ["x-tenant"] },
    { provider: "p", kind: "modelOverride", modelId: "gone", names: ["x-tenant"] },
  ];
  // gone 这个 override 被整条删掉了（models.json 里不再有该 key）→ 墓碑无处可删，整条丢弃。
  assert.deepEqual(
    headerRemovalPayload(
      { providers: { p: { modelOverrides: { m: { api: "openai", headers: {} } } } } },
      removals,
    ),
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["x-tenant"] }],
  );
});

test("headerRemovalPayload drops a tombstone whose models[] entry is gone", () => {
  assert.deepEqual(
    headerRemovalPayload(
      { providers: { p: { models: [{ id: "kept" }] } } },
      [{ provider: "p", modelId: "deleted", names: ["x-api-key"] }],
    ),
    [],
  );
});

test("headerRemovalPayload reads the headers of the tombstone's own scope", () => {
  const removals = [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization", "X-Tenant"] }];
  // override 里已经手打回 Authorization → 只删 X-Tenant。
  assert.deepEqual(
    headerRemovalPayload(
      { providers: { p: { modelOverrides: { m: { headers: { authorization: "Bearer new" } } } } } },
      removals,
    ),
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["X-Tenant"] }],
  );
  // 同一个 id：models[] 的 headers 不能顶替 override 的判断（反之亦然）。
  assert.deepEqual(
    headerRemovalPayload(
      {
        providers: {
          p: {
            models: [{ id: "m", headers: { "X-Tenant": "tok" } }],
            modelOverrides: { m: {} },
          },
        },
      },
      [
        { provider: "p", modelId: "m", names: ["X-Tenant"] },
        { provider: "p", kind: "modelOverride", modelId: "m", names: ["X-Tenant"] },
      ],
    ),
    [{ provider: "p", kind: "modelOverride", modelId: "m", names: ["X-Tenant"] }],
  );
});

test("legacy tombstones without kind keep the 0.8.164 provider / model behaviour", () => {
  // 不带 kind 的墓碑：规范化后仍是 provider / model 两级，名字按各自范围累积。
  let removed = addHeaderRemoval([], "p", undefined, "Authorization");
  removed = addHeaderRemoval(removed, "p", "m1", "x-api-key");
  assert.deepEqual(removed.map((removal) => headerScopeOf(removal)), ["provider", "model"]);
  // 载荷形状不变：provider / model 两级不带显式 kind（服务端按 modelId 推断）。
  assert.deepEqual(
    headerRemovalPayload(
      { providers: { p: { headers: {}, models: [{ id: "m1", headers: {} }] } } },
      removed,
    ),
    [
      { provider: "p", names: ["Authorization"] },
      { provider: "p", modelId: "m1", names: ["x-api-key"] },
    ],
  );
  // 「手打回来」仍按各自范围判断：provider 级回来了，model 级不受影响。
  assert.deepEqual(
    headerRemovalPayload(
      { providers: { p: { headers: { authorization: "typed" }, models: [{ id: "m1" }] } } },
      removed,
    ),
    [{ provider: "p", modelId: "m1", names: ["x-api-key"] }],
  );
});

// ── 跨模块往返：编辑器载荷 → 服务端合并 ─────────────────────────────────────
// The client draft helpers and the server merge live in two modules that never
// import each other, so "write-only round-trip" used to be proven only by a
// throwaway Playwright probe. Pin it here: feed `headerRemovalPayload()` straight
// into `mergeModelsConfigSecrets()` and assert what lands on disk.

const { mergeModelsConfigSecrets } = await import("./models-config-secrets.ts");

const DISK_OVERRIDES = {
  providers: {
    p: {
      modelOverrides: {
        m: {
          api: "openai-responses",
          maxTokens: 8192,
          headers: { "X-Tenant": "t1", Authorization: "Bearer disk" },
        },
      },
    },
  },
};

/** GET /api/models-config 的形态：header 值被脱敏成 ""。 */
function editorConfig(overrides) {
  return { providers: { p: { modelOverrides: { m: overrides } } } };
}

function saveToDisk(editor, removals) {
  const headersRemoved = headerRemovalPayload(editor, removals);
  const payload = headersRemoved.length > 0 ? { ...editor, headersRemoved } : editor;
  return mergeModelsConfigSecrets(payload, DISK_OVERRIDES);
}

test("override round-trip: untouched headers keep the on-disk value", () => {
  const editor = editorConfig({
    api: "openai-responses",
    maxTokens: 8192,
    headers: { "X-Tenant": "", Authorization: "" },
  });
  const disk = saveToDisk(editor, []);
  assert.deepEqual(disk.providers.p.modelOverrides.m.headers, {
    "X-Tenant": "t1",
    Authorization: "Bearer disk",
  });
  assert.equal(disk.providers.p.modelOverrides.m.maxTokens, 8192);
});

test("override round-trip: a typed value overwrites the stored one", () => {
  const editor = editorConfig({ headers: { "X-Tenant": "t2" } });
  const disk = saveToDisk(editor, []);
  assert.equal(disk.providers.p.modelOverrides.m.headers["X-Tenant"], "t2");
  assert.equal(disk.providers.p.modelOverrides.m.headers.Authorization, "Bearer disk");
});

test("override round-trip: a tombstone deletes one header and keeps the rest", () => {
  // Deleting a row in `HeaderRowsEditor` removes the key from the editor state, so the
  // tombstone is the only trace of it (a key that is still there counts as "typed back").
  // GET returns every override field, so the editor payload carries api/maxTokens too.
  const editor = editorConfig({ api: "openai-responses", maxTokens: 8192, headers: { "X-Tenant": "" } });
  const disk = saveToDisk(editor, [
    { provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization"] },
  ]);
  assert.deepEqual(disk.providers.p.modelOverrides.m.headers, { "X-Tenant": "t1" });
  assert.equal(disk.providers.p.modelOverrides.m.api, "openai-responses");
  assert.equal(disk.providers.p.modelOverrides.m.maxTokens, 8192);
});

test("override round-trip: deleting the whole override removes it (no resurrection)", () => {
  const editor = { providers: { p: { modelOverrides: undefined } } };
  const disk = saveToDisk(editor, [
    // A stale tombstone pointing at the deleted override is dropped by the payload.
    { provider: "p", kind: "modelOverride", modelId: "m", names: ["Authorization"] },
  ]);
  assert.equal(disk.providers.p.modelOverrides?.m, undefined);
});
