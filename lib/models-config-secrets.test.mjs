import assert from "node:assert/strict";
import test from "node:test";

const {
  isApiKeyConfigured,
  isSecretConfigured,
  mergeModelsConfigSecrets,
  redactModelsConfigSecrets,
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
      configError: "models.json 解析失败…",
      $schema: "./node_modules/@earendil-works/pi-coding-agent/dist/core/models.schema.json",
    },
    { providers: {} },
  );
  assert.equal("apiKeyFrom" in out, false);
  assert.equal("apiKeyConfigured" in out, false);
  assert.equal("headersConfigured" in out, false);
  // GET 的降级提示不是配置字段，原样 PUT 回来也不能落盘
  assert.equal("configError" in out, false);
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
