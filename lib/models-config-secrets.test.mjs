import assert from "node:assert/strict";
import test from "node:test";

const {
  isApiKeyConfigured,
  isSecretConfigured,
  mergeModelsConfigSecrets,
  redactModelsConfigSecrets,
  storedModelSecrets,
  storedProviderSecrets,
} = await import("./models-config-secrets.ts");

/** 取合并结果里的 provider 条目（.mjs 里不能写 TS 断言）。 */
const providerOf = (out, name) => out.providers[name];

// ── apiKey：空值保留磁盘原值 ─────────────────────────────────────────────

test("empty apiKey keeps the stored secret", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { baseUrl: "https://example.com/v1", apiKey: "", models: [{ id: "m" }] } } },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal(providerOf(out, "p").apiKey, "sk-stored");
  // 其余字段仍然由 next 决定
  assert.equal(providerOf(out, "p").baseUrl, "https://example.com/v1");
  assert.deepEqual(providerOf(out, "p").models, [{ id: "m" }]);
});

test("missing apiKey keeps the stored secret", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { baseUrl: "https://example.com/v1" } } },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal(providerOf(out, "p").apiKey, "sk-stored");
});

test("non-string apiKey keeps the stored secret", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: { nested: true } } } },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal(providerOf(out, "p").apiKey, "sk-stored");
});

test("shell-command and env-var references are kept verbatim when next is empty", () => {
  for (const stored of ["!security find-generic-password -w", "$OPENAI_API_KEY", "ENV_VAR_NAME"]) {
    const out = mergeModelsConfigSecrets(
      { providers: { p: { apiKey: "" } } },
      { providers: { p: { apiKey: stored } } },
    );
    assert.equal(providerOf(out, "p").apiKey, stored);
  }
});

test("non-empty apiKey overrides the stored secret (trimmed)", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "  sk-new\n" } } },
    { providers: { p: { apiKey: "!old-command" } } },
  );
  assert.equal(providerOf(out, "p").apiKey, "sk-new");
});

test("empty apiKey without a stored secret writes no apiKey key at all", () => {
  const out = mergeModelsConfigSecrets({ providers: { p: { apiKey: "" } } }, { providers: {} });
  assert.equal("apiKey" in providerOf(out, "p"), false);
});

test("shell-command form can be replaced by a literal key and back", () => {
  const replaced = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "sk-literal" } } },
    { providers: { p: { apiKey: "!pass show openai" } } },
  );
  assert.equal(providerOf(replaced, "p").apiKey, "sk-literal");
  const cleared = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "" } } },
    replaced,
  );
  assert.equal(providerOf(cleared, "p").apiKey, "sk-literal");
});

test("new providers are added with their own apiKey", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { fresh: { apiKey: "sk-fresh", models: [{ id: "a" }] } } },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal(providerOf(out, "fresh").apiKey, "sk-fresh");
  // 磁盘上原有、但 next 里没有的 provider 不会被带回
  assert.equal(providerOf(out, "p"), undefined);
});

test("deleting a provider does not resurrect its stored secret", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { keep: { apiKey: "" } } },
    { providers: { keep: { apiKey: "sk-keep" }, gone: { apiKey: "sk-gone" } } },
  );
  assert.equal(providerOf(out, "gone"), undefined);
  assert.equal(Object.keys(out.providers).join(","), "keep");
  // 整个 providers 被清空时也不留残留
  const empty = mergeModelsConfigSecrets({ providers: {} }, { providers: { gone: { apiKey: "sk-gone" } } });
  assert.deepEqual(empty.providers, {});
});

test("non-object entries and malformed bodies pass through untouched", () => {
  const out = mergeModelsConfigSecrets({ providers: { raw: "oops" }, extra: 1 }, { providers: {} });
  assert.equal(providerOf(out, "raw"), "oops");
  assert.equal(out.extra, 1);
  assert.deepEqual(mergeModelsConfigSecrets(null, { providers: {} }), {});
  assert.deepEqual(mergeModelsConfigSecrets({ providers: 5 }, { providers: {} }), { providers: 5 });
});

test("isSecretConfigured only accepts non-blank strings", () => {
  assert.equal(isSecretConfigured("sk-x"), true);
  assert.equal(isSecretConfigured("!pass show x"), true);
  assert.equal(isSecretConfigured("$ENV_VAR"), true);
  assert.equal(isSecretConfigured(""), false);
  assert.equal(isSecretConfigured("   "), false);
  assert.equal(isSecretConfigured(undefined), false);
  assert.equal(isSecretConfigured(null), false);
  assert.equal(isSecretConfigured(42), false);
  // 旧名字是同一个实现
  assert.equal(isApiKeyConfigured, isSecretConfigured);
});

// ── 读方向：apiKey 脱敏 ─────────────────────────────────────────────────

test("redaction never returns key material but reports configured providers", () => {
  const { config, apiKeyConfigured } = redactModelsConfigSecrets({
    providers: {
      literal: { apiKey: "sk-very-secret", baseUrl: "https://a/v1", models: [{ id: "m" }] },
      shell: { apiKey: "!pass show openai" },
      env: { apiKey: "$OPENAI_API_KEY" },
      none: { baseUrl: "https://b/v1" },
      blank: { apiKey: "" },
    },
  });

  assert.deepEqual(apiKeyConfigured, {
    literal: true,
    shell: true,
    env: true,
    none: false,
    blank: false,
  });
  for (const name of ["literal", "shell", "env", "none", "blank"]) {
    assert.equal(config.providers[name].apiKey, "", `${name} 的 apiKey 必须脱敏成空字符串`);
  }
  // 脱敏不能顺手改掉其它字段
  assert.equal(config.providers.literal.baseUrl, "https://a/v1");
  assert.deepEqual(config.providers.literal.models, [{ id: "m" }]);
  // 命令内容一个字符都不能出现在响应里
  assert.equal(JSON.stringify(config).includes("pass show"), false);
  assert.equal(JSON.stringify(config).includes("sk-very-secret"), false);
});

test("redaction tolerates malformed configs", () => {
  assert.deepEqual(redactModelsConfigSecrets(null), {
    config: { providers: {} },
    apiKeyConfigured: {},
    headersConfigured: {},
    headersConfiguredProvider: {},
  });
  assert.deepEqual(redactModelsConfigSecrets({ providers: null }).apiKeyConfigured, {});
  const { config, apiKeyConfigured } = redactModelsConfigSecrets({ providers: { raw: 1 }, extra: true });
  assert.equal(config.providers.raw, 1);
  assert.equal(config.extra, true);
  assert.deepEqual(apiKeyConfigured, {});
});

// ── headers：三处脱敏 + 往返 ────────────────────────────────────────────

/** provider 级 / models[] / modelOverrides[] 三处都带 header 的样本。 */
function headersSample() {
  return {
    providers: {
      p: {
        baseUrl: "https://a/v1",
        headers: { Authorization: "Bearer sk-live-aaaa", "x-tenant": "team-1" },
        models: [{
          id: "m",
          headers: { "x-api-key": "!op read op://Private/zhipu/key" },
        }],
        modelOverrides: {
          m: { headers: { "x-override": "$OVERRIDE_TOKEN" } },
        },
      },
      bare: { baseUrl: "https://b/v1", headers: {} },
    },
  };
}

test("redaction blanks header values in all three schema locations and keeps the keys", () => {
  const { config, headersConfigured } = redactModelsConfigSecrets(headersSample());
  const provider = config.providers.p;

  assert.deepEqual(Object.keys(provider.headers), ["Authorization", "x-tenant"]);
  assert.deepEqual(provider.headers, { Authorization: "", "x-tenant": "" });
  assert.deepEqual(provider.models[0].headers, { "x-api-key": "" });
  assert.deepEqual(provider.modelOverrides.m.headers, { "x-override": "" });

  assert.deepEqual(headersConfigured, { p: true, bare: false });
  // 一个字符的凭据都不能漏出去（含 !cmd 与 $ENV_VAR 形式）
  const wire = JSON.stringify(config);
  for (const secret of ["sk-live-aaaa", "team-1", "op://Private", "OVERRIDE_TOKEN"]) {
    assert.equal(wire.includes(secret), false, `${secret} 不得出现在响应里`);
  }
});

test("headersConfiguredProvider only counts provider-level headers", () => {
  // provider 级为空、只有 model 级有值：旧字段 true（向后兼容），新字段 false
  // （否则 provider 详情页会把空白行当成“已保存”）。
  const { headersConfigured, headersConfiguredProvider } = redactModelsConfigSecrets({
    providers: {
      modelOnly: { models: [{ id: "m", headers: { "x-api-key": "sk-model" } }] },
      both: { headers: { Authorization: "Bearer a" }, models: [{ id: "m" }] },
      empty: { headers: { "x-blank": "" }, models: [{ id: "m", headers: { "x-blank": "" } }] },
    },
  });
  assert.deepEqual(headersConfigured, { modelOnly: true, both: true, empty: false });
  assert.deepEqual(headersConfiguredProvider, { modelOnly: false, both: true, empty: false });
});

test("header values round-trip through redact → merge without leaking or clearing", () => {
  const disk = headersSample();
  const { config, headersConfigured } = redactModelsConfigSecrets(disk);
  const out = mergeModelsConfigSecrets(config, disk);
  const provider = providerOf(out, "p");

  assert.deepEqual(provider.headers, disk.providers.p.headers);
  assert.deepEqual(provider.models[0].headers, disk.providers.p.models[0].headers);
  assert.deepEqual(provider.modelOverrides.m.headers, disk.providers.p.modelOverrides.m.headers);
  // 磁盘上的空 headers 组不落盘（等价的空形状，不留 `"headers": {}` 噪音）
  assert.equal("headers" in providerOf(out, "bare"), false);
  // headersConfigured 是 UI 专用键，不落盘
  assert.equal("headersConfigured" in out, false);
  assert.deepEqual(headersConfigured, { p: true, bare: false });
});

test("header values are merged per key, not as a whole group", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: {
        p: {
          headers: { Authorization: "Bearer sk-new", "x-tenant": "" },
          models: [{ id: "m", headers: { "x-api-key": "" } }],
        },
      },
    },
    {
      providers: {
        p: {
          headers: { Authorization: "Bearer sk-old", "x-tenant": "team-1", "x-extra": "keep-me" },
          models: [{ id: "m", headers: { "x-api-key": "!op read op://x/y" } }],
        },
      },
    },
  );
  const provider = providerOf(out, "p");
  // 非空覆盖、空值按名字恢复、next 里没写的 header 也恢复
  assert.deepEqual(provider.headers, {
    Authorization: "Bearer sk-new",
    "x-tenant": "team-1",
    "x-extra": "keep-me",
  });
  assert.deepEqual(provider.models[0].headers, { "x-api-key": "!op read op://x/y" });
});

test("header values absent on disk are dropped instead of written as empty strings", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { headers: { "x-new": "" } }, q: { headers: { "x-orphan": "" } } } },
    { providers: { q: { apiKey: "sk-q" } } },
  );
  assert.equal("headers" in providerOf(out, "p"), false);
  assert.equal("headers" in providerOf(out, "q"), false);
});

test("models[] headers are matched by model id, not by position", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { models: [{ id: "b", headers: { "x-key": "" } }, { id: "a" }] } } },
    { providers: { p: { models: [{ id: "a", headers: { "x-key": "keep-a" } }, { id: "b", headers: { "x-key": "keep-b" } }] } } },
  );
  const models = providerOf(out, "p").models;
  assert.deepEqual(models[0].headers, { "x-key": "keep-b" });
  // 位置换了也按 id 配对：磁盘上 a 的 header 跟着 a 走，而不是留在下标 0
  assert.deepEqual(models[1].headers, { "x-key": "keep-a" });
  // 磁盘上本来没有 header 的模型不会凭空长出 headers 键
  const fresh = mergeModelsConfigSecrets(
    { providers: { p: { models: [{ id: "z" }] } } },
    { providers: { p: { models: [{ id: "z" }] } } },
  );
  assert.equal("headers" in providerOf(fresh, "p").models[0], false);
});

// ── headersRemoved 墓碑：省略 ≠ 删除，墓碑才是删除 ────────────────────

test("headersRemoved deletes provider-level headers after the merge", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { baseUrl: "https://a/v1" } },
      headersRemoved: [{ provider: "p", names: ["Authorization"] }],
    },
    {
      providers: {
        p: {
          baseUrl: "https://a/v1",
          headers: { Authorization: "Bearer disk", "x-tenant": "team-1" },
        },
      },
    },
  );
  assert.deepEqual(providerOf(out, "p").headers, { "x-tenant": "team-1" });
  assert.equal("headersRemoved" in out, false);
});

test("headersRemoved deletes model-level headers by model id", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { models: [{ id: "m" }, { id: "n" }] } }, headersRemoved: [
      { provider: "p", modelId: "m", names: ["x-api-key"] },
    ] },
    {
      providers: {
        p: {
          models: [
            { id: "m", headers: { "x-api-key": "sk-m", "x-tenant": "t" } },
            { id: "n", headers: { "x-api-key": "sk-n" } },
          ],
        },
      },
    },
  );
  const models = providerOf(out, "p").models;
  assert.deepEqual(models[0].headers, { "x-tenant": "t" });
  // 没被墓碑点名的模型不受影响
  assert.deepEqual(models[1].headers, { "x-api-key": "sk-n" });
});

test("headersRemoved deletes the whole headers key when nothing is left", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: {}, q: { models: [{ id: "m" }] } }, headersRemoved: [
      { provider: "p", names: ["Authorization"] },
      { provider: "q", modelId: "m", names: ["x-api-key"] },
    ] },
    {
      providers: {
        p: { headers: { Authorization: "Bearer disk" } },
        q: { models: [{ id: "m", headers: { "x-api-key": "sk" } }] },
      },
    },
  );
  // 不留 `"headers": {}` 这种半配置噪音
  assert.equal("headers" in providerOf(out, "p"), false);
  assert.equal("headers" in providerOf(out, "q").models[0], false);
});

// ── 墓碑的 kind：provider / model / modelOverride 三处 headers ──────────

/** 三处 `headers` 都带值的磁盘快照。 */
function tripleScopeDisk() {
  return {
    providers: {
      p: {
        baseUrl: "https://a/v1",
        headers: { Authorization: "Bearer disk", "x-tenant": "team-1" },
        models: [{ id: "m", headers: { "x-api-key": "sk-m", "x-tenant": "t-model" } }],
        modelOverrides: {
          m: { maxTokens: 4096, headers: { "x-tenant": "t-override", "x-keep": "keep" } },
        },
      },
    },
  };
}

/**
 * 真实的 PUT 载荷：编辑器拿到的是 GET 脱敏后的配置（值全是 `""`），再附上墓碑数组。
 * `providers: { p: {} }` 这种手写载荷会连 `models` / `modelOverrides` 一起丢掉（next 里没有的键
 * 不会从磁盘取回），墓碑就无从下手 —— 所以三处都必须出现在 next 里。
 */
function payloadOf(disk, headersRemoved) {
  const { config } = redactModelsConfigSecrets(disk);
  return { ...config, headersRemoved };
}

/** 定位 provider / models[] / modelOverrides[] 三处的 headers。 */
function scopesOf(out) {
  const provider = providerOf(out, "p");
  return {
    provider: provider.headers,
    model: provider.models[0].headers,
    override: provider.modelOverrides.m.headers,
  };
}

test("kind distinguishes the three header scopes for the same header name", () => {
  const disk = tripleScopeDisk();
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", kind: "provider", names: ["x-tenant"] },
      { provider: "p", kind: "model", modelId: "m", names: ["x-tenant"] },
      { provider: "p", kind: "modelOverride", modelId: "m", names: ["x-tenant"] },
    ]),
    disk,
  );
  const after = scopesOf(out);
  assert.deepEqual(after.provider, { Authorization: "Bearer disk" });
  assert.deepEqual(after.model, { "x-api-key": "sk-m" });
  // 同名 x-tenant 在三处都存在：每个墓碑只删自己那一处
  assert.deepEqual(after.override, { "x-keep": "keep" });
});

test("kind modelOverride leaves models[] and provider headers untouched", () => {
  const disk = tripleScopeDisk();
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", kind: "modelOverride", modelId: "m", names: ["X-KEEP", "x-tenant"] },
    ]),
    disk,
  );
  const after = scopesOf(out);
  // override 的 headers 被删空（名字大小写不敏感）→ 键消失，但条目本身（maxTokens）留下
  assert.equal("headers" in providerOf(out, "p").modelOverrides.m, false);
  assert.equal(providerOf(out, "p").modelOverrides.m.maxTokens, 4096);
  // 同 id 的 models[] 条目与 provider 级 headers 一点没动
  assert.deepEqual(after.model, { "x-api-key": "sk-m", "x-tenant": "t-model" });
  assert.deepEqual(after.provider, { Authorization: "Bearer disk", "x-tenant": "team-1" });
});

test("a removal without kind still infers model vs provider (backward compatible)", () => {
  const disk = tripleScopeDisk();
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", names: ["Authorization"] },
      { provider: "p", modelId: "m", names: ["x-api-key"] },
    ]),
    disk,
  );
  const after = scopesOf(out);
  assert.deepEqual(after.provider, { "x-tenant": "team-1" });
  assert.deepEqual(after.model, { "x-tenant": "t-model" });
  // 缺省 kind + modelId 推断成 model 级，不会误删 override
  assert.deepEqual(after.override, { "x-tenant": "t-override", "x-keep": "keep" });
});

test("kind provider ignores a stray modelId; model kinds without an id are dropped", () => {
  const disk = tripleScopeDisk();
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", kind: "provider", modelId: "m", names: ["x-tenant"] },
      { provider: "p", kind: "modelOverride", names: ["x-keep"] },
      { provider: "p", kind: "model", names: ["x-api-key"] },
      { provider: "p", kind: "bogus", modelId: "m", names: ["x-api-key"] },
    ]),
    disk,
  );
  const after = scopesOf(out);
  // provider 级墓碑删的是 provider.headers，不是 models[]
  assert.deepEqual(after.provider, { Authorization: "Bearer disk" });
  // 无 modelId 的 model / modelOverride 墓碑是 no-op；未知 kind 退回「有 modelId = model 级」
  assert.deepEqual(after.model, { "x-tenant": "t-model" });
  assert.deepEqual(after.override, { "x-tenant": "t-override", "x-keep": "keep" });
});

test("modelOverride tombstones tolerate non-object overrides and unknown ids", () => {
  const disk = {
    providers: {
      p: {
        modelOverrides: {
          broken: "oops",
          empty: { maxTokens: 1 },
          m: { headers: { x: "keep" } },
        },
      },
    },
  };
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", kind: "modelOverride", modelId: "nope", names: ["x"] },
      { provider: "p", kind: "modelOverride", modelId: "broken", names: ["x"] },
      { provider: "p", kind: "modelOverride", modelId: "empty", names: ["x"] },
    ]),
    disk,
  );
  const overrides = providerOf(out, "p").modelOverrides;
  assert.equal(overrides.broken, "oops");
  assert.deepEqual(overrides.empty, { maxTokens: 1 });
  assert.deepEqual(overrides.m.headers, { x: "keep" });
});

test("all three tombstone kinds are instructions and never reach the file", () => {
  const disk = tripleScopeDisk();
  const out = mergeModelsConfigSecrets(
    payloadOf(disk, [
      { provider: "p", kind: "provider", names: ["Authorization"] },
      { provider: "p", kind: "model", modelId: "m", names: ["x-api-key"] },
      { provider: "p", kind: "modelOverride", modelId: "m", names: ["x-keep"] },
    ]),
    disk,
  );
  assert.equal("headersRemoved" in out, false);
  const wire = JSON.stringify(out);
  assert.equal(wire.includes("headersRemoved"), false);
  assert.equal(wire.includes('"kind"'), false);
});

test("headersRemoved matches names case-insensitively", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: {} }, headersRemoved: [{ provider: "p", names: [" AUTHORIZATION "] }] },
    { providers: { p: { headers: { Authorization: "Bearer disk", "X-Keep": "v" } } } },
  );
  assert.deepEqual(providerOf(out, "p").headers, { "X-Keep": "v" });
});

test("headersRemoved tolerates unknown names, providers and malformed entries", () => {
  const disk = { providers: { p: { headers: { Authorization: "Bearer disk" } } } };
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: {}, absent: {} },
      headersRemoved: [
        { provider: "p", names: ["x-does-not-exist"] },
        { provider: "p", modelId: "no-such-model", names: ["whatever"] },
        { provider: "absent", names: ["Authorization"] },
        { names: ["Authorization"] },
        { provider: "p", names: [] },
        { provider: "p", names: [42, null] },
        "oops",
        null,
      ],
    },
    disk,
  );
  assert.deepEqual(providerOf(out, "p").headers, { Authorization: "Bearer disk" });
  assert.deepEqual(providerOf(out, "absent"), {});
});

test("an empty or absent headersRemoved keeps the old “omitted means unchanged” rule", () => {
  const disk = { providers: { p: { headers: { "x-extra": "keep-me" } } } };
  for (const removal of [undefined, [], "junk", {}]) {
    const out = mergeModelsConfigSecrets(
      removal === undefined ? { providers: { p: {} } } : { providers: { p: {} }, headersRemoved: removal },
      disk,
    );
    assert.deepEqual(providerOf(out, "p").headers, { "x-extra": "keep-me" }, JSON.stringify(removal));
  }
});

// ── 重命名迁移 + UI 专用键 ──────────────────────────────────────────────

test("renaming a provider migrates apiKey and headers via apiKeyFrom", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { "new-name": { baseUrl: "https://a/v1", apiKey: "", headers: { Authorization: "" } } },
      apiKeyFrom: { "new-name": "old-name" },
    },
    {
      providers: {
        "old-name": {
          baseUrl: "https://a/v1",
          apiKey: "sk-renamed",
          headers: { Authorization: "Bearer sk-renamed" },
        },
      },
    },
  );
  assert.equal("old-name" in out.providers, false);
  assert.equal(providerOf(out, "new-name").apiKey, "sk-renamed");
  assert.deepEqual(providerOf(out, "new-name").headers, { Authorization: "Bearer sk-renamed" });
});

test("apiKeyFrom never wins over an existing same-named provider on disk", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { b: { apiKey: "" } }, apiKeyFrom: { b: "a" } },
    { providers: { a: { apiKey: "sk-a" }, b: { apiKey: "sk-b" } } },
  );
  assert.equal(providerOf(out, "b").apiKey, "sk-b");
});

test("UI-only keys are stripped before persisting", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { apiKey: "" } },
      apiKeyFrom: { p: "q" },
      apiKeyConfigured: { p: true },
      headersConfigured: { p: true },
      headersConfiguredProvider: { p: true },
      headersRemoved: [{ provider: "p", names: ["Authorization"] }],
      configError: "models.json 解析失败…",
      configNotice: "models.json 里有 // 注释…",
      $schema: "./node_modules/@earendil-works/pi-coding-agent/dist/core/models.schema.json",
    },
    { providers: {} },
  );
  assert.equal("apiKeyFrom" in out, false);
  assert.equal("apiKeyConfigured" in out, false);
  assert.equal("headersConfigured" in out, false);
  assert.equal("headersConfiguredProvider" in out, false);
  // 墓碑是一次 PUT 的指令，不是配置字段
  assert.equal("headersRemoved" in out, false);
  // GET 的降级提示不是配置字段，原样 PUT 回来也不能落盘
  assert.equal("configError" in out, false);
  // 注释 / 尾逗号的提醒同理：只是一次 GET 的提示，不是 models.json schema 的字段
  assert.equal("configNotice" in out, false);
  // 其它顶层键（含 $schema）照旧保留
  assert.equal(out.$schema, "./node_modules/@earendil-works/pi-coding-agent/dist/core/models.schema.json");
});

test("UI-only keys are stripped even when providers is malformed", () => {
  const out = mergeModelsConfigSecrets({ providers: 5, apiKeyConfigured: {} }, { providers: {} });
  assert.deepEqual(out, { providers: 5 });
});

// ── 服务端回填（test / discover 路由用） ────────────────────────────────

test("storedProviderSecrets returns disk credentials for one provider only", () => {
  const disk = headersSample();
  const secrets = storedProviderSecrets(disk, "p");
  assert.deepEqual(secrets.headers, disk.providers.p.headers);
  assert.equal(secrets.apiKey, undefined);
  // 不存在的 provider / 畸形数据 → 空对象（调用方据此保持请求体原样）
  assert.deepEqual(storedProviderSecrets(disk, "nope"), {});
  assert.deepEqual(storedProviderSecrets(null, "p"), {});
  assert.deepEqual(storedProviderSecrets({ providers: { p: "oops" } }, "p"), {});
});

test("storedProviderSecrets keeps shell-command forms and drops empty header values", () => {
  const secrets = storedProviderSecrets({
    providers: { p: { apiKey: "  !pass show pi  ", headers: { a: "x", b: "", c: 42 } } },
  }, "p");
  assert.equal(secrets.apiKey, "!pass show pi");
  assert.deepEqual(secrets.headers, { a: "x" });
});

test("storedModelSecrets returns the model entry headers by id", () => {
  const disk = headersSample();
  assert.deepEqual(storedModelSecrets(disk, "p", "m"), {
    headers: { "x-api-key": "!op read op://Private/zhipu/key" },
  });
  // 重复 id 后者胜（与 mergeModelEntries 的 Map 语义一致）
  const duplicated = {
    providers: { p: { models: [{ id: "m", headers: { a: "first" } }, { id: "m", headers: { a: "last" } }] } },
  };
  assert.deepEqual(storedModelSecrets(duplicated, "p", "m"), { headers: { a: "last" } });
});

test("storedModelSecrets returns nothing for unknown ids and empty header values", () => {
  const disk = {
    providers: {
      p: { models: [{ id: "blank", headers: { "x-api-key": "  " } }, { id: "clean" }, "oops"] },
      raw: "not-an-object",
      noModels: { apiKey: "sk" },
    },
  };
  // id 存在但值都是空白 → 等同于没配，不返回空表（否则会把 "" 写进临时 models.json）
  assert.deepEqual(storedModelSecrets(disk, "p", "blank"), {});
  assert.deepEqual(storedModelSecrets(disk, "p", "clean"), {});
  assert.deepEqual(storedModelSecrets(disk, "p", "missing"), {});
  assert.deepEqual(storedModelSecrets(disk, "raw", "m"), {});
  assert.deepEqual(storedModelSecrets(disk, "noModels", "m"), {});
  assert.deepEqual(storedModelSecrets(null, "p", "m"), {});
  assert.deepEqual(storedModelSecrets(disk, "p", "  "), {});
  // modelId 两端空白被 trim，能正常命中
  assert.deepEqual(
    storedModelSecrets({ providers: { p: { models: [{ id: "m", headers: { k: "v" } }] } } }, "p", " m "),
    { headers: { k: "v" } },
  );
});

// ── headers：大小写不敏感（HTTP 语义）────────────────────────────────────

test("a case-only header rename replaces the stored name instead of duplicating it", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { headers: { Authorization: "Bearer new" } } } },
    { providers: { p: { headers: { authorization: "Bearer old" } } } },
  );
  assert.deepEqual(providerOf(out, "p").headers, { Authorization: "Bearer new" });
});

test("an empty case-variant keeps the stored value but adopts the new spelling", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { headers: { "X-Api-Key": "" } } } },
    { providers: { p: { headers: { "x-api-key": "stored" } } } },
  );
  assert.deepEqual(providerOf(out, "p").headers, { "X-Api-Key": "stored" });
});

test("an unrelated header is still restored from disk", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { headers: { Authorization: "Bearer new" } } } },
    { providers: { p: { headers: { authorization: "Bearer old", "x-tenant": "t1" } } } },
  );
  assert.deepEqual(providerOf(out, "p").headers, {
    Authorization: "Bearer new",
    "x-tenant": "t1",
  });
});

// ── modelIdFrom：改 model id 时把 model 级 headers 迁到新 id ────────────────

test("a renamed model id keeps its stored headers through modelIdFrom", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { models: [{ id: "b", headers: { Authorization: "" } }] } },
      modelIdFrom: { p: { b: "a" } },
    },
    { providers: { p: { models: [{ id: "a", headers: { Authorization: "Bearer sk-live" } }] } } },
  );
  // 直连查不到 `b`，按别名取 `a` 的原值 —— 以前这里整个 headers 键会消失（不可恢复）
  assert.deepEqual(providerOf(out, "p").models, [{ id: "b", headers: { Authorization: "Bearer sk-live" } }]);
});

test("without modelIdFrom a renamed id still loses the headers (documented behaviour)", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { models: [{ id: "b", headers: { Authorization: "" } }] } } },
    { providers: { p: { models: [{ id: "a", headers: { Authorization: "Bearer sk-live" } }] } } },
  );
  assert.deepEqual(providerOf(out, "p").models, [{ id: "b" }]);
});

test("modelIdFrom never borrows from another provider, and only follows one hop", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: {
        p: { models: [{ id: "b", headers: { Authorization: "" } }] },
        q: { models: [{ id: "b", headers: { Authorization: "" } }] },
      },
      modelIdFrom: { p: { b: "a" } },
    },
    {
      providers: {
        p: { models: [{ id: "a", headers: { Authorization: "Bearer from-p" } }] },
        q: { models: [{ id: "a", headers: { Authorization: "Bearer from-q" } }] },
      },
    },
  );
  assert.deepEqual(providerOf(out, "p").models, [{ id: "b", headers: { Authorization: "Bearer from-p" } }]);
  // q 没有别名 → 保持现状（丢），绝不会去 p 里搬
  assert.deepEqual(providerOf(out, "q").models, [{ id: "b" }]);
});

test("modelIdFrom chains are not followed (the editor flattens them)", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { models: [{ id: "c", headers: { Authorization: "" } }] } },
      modelIdFrom: { p: { c: "b", b: "a" } },
    },
    { providers: { p: { models: [{ id: "a", headers: { Authorization: "Bearer sk-live" } }] } } },
  );
  // c → b 命中不了 b（磁盘上只有 a），单跳到此为止
  assert.deepEqual(providerOf(out, "p").models, [{ id: "c" }]);
});

test("modelIdFrom and headersRemoved compose: migrate first, then delete", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { models: [{ id: "b", headers: { Authorization: "", "X-Tenant": "" } }] } },
      modelIdFrom: { p: { b: "a" } },
      headersRemoved: [{ provider: "p", kind: "model", modelId: "b", names: ["Authorization"] }],
    },
    {
      providers: {
        p: { models: [{ id: "a", headers: { Authorization: "Bearer sk-live", "X-Tenant": "acme" } }] },
      },
    },
  );
  assert.deepEqual(providerOf(out, "p").models, [{ id: "b", headers: { "X-Tenant": "acme" } }]);
});

test("jugend modelIdFrom input is ignored instead of failing the save", () => {
  const out = mergeModelsConfigSecrets(
    {
      providers: { p: { models: [{ id: "b", headers: { Authorization: "" } }] } },
      modelIdFrom: { p: { b: 42, "": "a", c: "" }, q: "nope", r: { d: "d" } },
    },
    { providers: { p: { models: [{ id: "a", headers: { Authorization: "Bearer sk-live" } }] } } },
  );
  // 全部畸形条目被忽略 → 与不带别名等价
  assert.deepEqual(providerOf(out, "p").models, [{ id: "b" }]);
});

// ── apiKeyRemoved：显式删除内联 apiKey ───────────────────────────────────

test("apiKeyRemoved deletes the key instead of writing an empty string", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "", models: [{ id: "m" }] } }, apiKeyRemoved: ["p"] },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal("apiKey" in providerOf(out, "p"), false);
});

test("without the tombstone an empty apiKey still keeps the stored value", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "", models: [{ id: "m" }] } } },
    { providers: { p: { apiKey: "sk-stored" } } },
  );
  assert.equal(providerOf(out, "p").apiKey, "sk-stored");
});

test("apiKeyFrom migration runs before apiKeyRemoved", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { renamed: { apiKey: "" } }, apiKeyFrom: { renamed: "old" }, apiKeyRemoved: ["renamed"] },
    { providers: { old: { apiKey: "sk-stored" } } },
  );
  // 先按别名取回，再按墓碑删掉 —— 「删」是用户的最后意图
  assert.equal("apiKey" in providerOf(out, "renamed"), false);
});

test("a tombstone for a provider that no longer exists is ignored", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { apiKey: "sk-fresh" } }, apiKeyRemoved: ["gone"] },
    { providers: { gone: { apiKey: "sk-old" } } },
  );
  assert.deepEqual(Object.keys(out.providers), ["p"]);
  assert.equal(providerOf(out, "p").apiKey, "sk-fresh");
});

test("both new UI-only keys are stripped before the write", () => {
  const out = mergeModelsConfigSecrets(
    { providers: { p: { models: [{ id: "m" }] } }, modelIdFrom: { p: { m: "old" } }, apiKeyRemoved: ["x"] },
    { providers: {} },
  );
  assert.equal("modelIdFrom" in out, false);
  assert.equal("apiKeyRemoved" in out, false);
});
