import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  readModelsJson,
  writeModelsConfigSync,
  MODELS_CONFIG_CONFLICT_CODE,
} = await import("./models-config-write.ts");
const { modelsConfigRevision } = await import("./models-config-revision.ts");

/** 一次性沙箱：每个用例一个 `models.json`，结束即删（不碰真实的 `~/.pi`）。 */
function sandbox(initial) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-models-write-"));
  const path = join(dir, "models.json");
  if (initial !== undefined) writeFileSync(path, initial, "utf8");
  return {
    path,
    read: () => readFileSync(path, "utf8"),
    json: () => JSON.parse(readFileSync(path, "utf8")),
    revision: () => modelsConfigRevision(readFileSync(path, "utf8")),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const PROVIDERS = (extra = {}) => ({
  providers: {
    alpha: {
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-alpha",
      models: [{ id: "alpha-fast" }],
    },
    ...extra,
  },
});

test("a full write lands sanitized and returns the new revision", () => {
  const box = sandbox();
  try {
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: null });
    assert.equal(result.ok, true);
    assert.equal(result.revision, box.revision());
    assert.equal(box.json().providers.alpha.models[0].id, "alpha-fast");
  } finally {
    box.cleanup();
  }
});

test("the shape gate refuses a body without providers and leaves the bytes alone", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const before = box.read();
    for (const body of [{}, { providers: null }, [], "x"]) {
      const result = writeModelsConfigSync({ path: box.path, body, expectedRevision: null });
      assert.equal(result.ok, false, JSON.stringify(body));
      assert.equal(result.status, 400);
      assert.equal(result.code, "MODELS_CONFIG_SHAPE");
      assert.equal(box.read(), before, "磁盘字节必须一个都不动");
    }
  } finally {
    box.cleanup();
  }
});

test("the field gate refuses an unloadable value, names the path, and keeps the bytes", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const before = box.read();
    const body = PROVIDERS();
    body.providers.alpha.models[0].contextWindow = 0;
    const result = writeModelsConfigSync({ path: box.path, body, expectedRevision: null });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(result.code, "MODELS_CONFIG_INVALID");
    assert.equal(result.issues[0].path, "providers.alpha.models.0.contextWindow");
    assert.equal(box.read(), before);
  } finally {
    box.cleanup();
  }
});

test("a stale revision is a 409 and the bytes stay untouched", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const before = box.read();
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: "deadbeef" });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(result.code, MODELS_CONFIG_CONFLICT_CODE);
    assert.equal(box.read(), before);
  } finally {
    box.cleanup();
  }
});

test("no revision header means an unconditional write (scripts and old clients unchanged)", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: null });
    assert.equal(result.ok, true);
  } finally {
    box.cleanup();
  }
});

/**
 * 这条是「两个标签页同时保存」的模型：它们各自 GET 到同一个 revision，然后先后 PUT。
 * 只要管线是同一次同步调用，第二次就**必须**看到第一次的落盘结果并冲突 —— 而不是
 * 「两票都通过、后写的静默覆盖前者」。往管线里插一个 `await` 就会让这条变绿变红地翻面。
 */
test("two saves from the same base revision: the second one conflicts instead of silently winning", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const base = box.revision();
    const firstBody = PROVIDERS({ beta: { api: "openai-completions", models: [{ id: "b" }] } });
    const first = writeModelsConfigSync({ path: box.path, body: firstBody, expectedRevision: base });
    assert.equal(first.ok, true);
    const afterFirst = box.read();

    const secondBody = PROVIDERS({ gamma: { api: "openai-completions", models: [{ id: "g" }] } });
    const second = writeModelsConfigSync({ path: box.path, body: secondBody, expectedRevision: base });
    assert.equal(second.ok, false);
    assert.equal(second.status, 409);
    // 第一个写者的结果必须还在（没有 `beta` 被回滚、也没有 `gamma` 混进来）
    assert.equal(box.read(), afterFirst);
    assert.equal(box.json().providers.beta.models[0].id, "b");
    assert.equal(box.json().providers.gamma, undefined);
  } finally {
    box.cleanup();
  }
});

test("a blank apiKey in the payload keeps the stored one (write-only round trip)", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const roundTrip = JSON.parse(JSON.stringify(PROVIDERS()));
    roundTrip.providers.alpha.apiKey = "";
    const result = writeModelsConfigSync({ path: box.path, body: roundTrip, expectedRevision: null });
    assert.equal(result.ok, true);
    assert.equal(box.json().providers.alpha.apiKey, "sk-alpha");
  } finally {
    box.cleanup();
  }
});

test("UI-only keys from a GET echo never reach the file", () => {
  const box = sandbox(JSON.stringify(PROVIDERS()));
  try {
    const body = {
      ...PROVIDERS(),
      apiKeyConfigured: { alpha: true },
      headersConfigured: { alpha: false },
      headersConfiguredProvider: { alpha: false },
      configError: "models.json 解析失败…",
      configNotice: "models.json 里有 // 注释…",
      configNoticeTypo: "unknown keys survive",
    };
    const result = writeModelsConfigSync({ path: box.path, body, expectedRevision: null });
    assert.equal(result.ok, true);
    const disk = box.json();
    for (const key of ["apiKeyConfigured", "headersConfigured", "headersConfiguredProvider", "configError", "configNotice"]) {
      assert.equal(key in disk, false, `${key} must not be persisted`);
    }
    // 未知的**配置**键照旧保留（不悄悄删数据）
    assert.equal(disk.configNoticeTypo, "unknown keys survive");
  } finally {
    box.cleanup();
  }
});

test("an unreadable file is refused with its own message, and the bytes stay", () => {
  const box = sandbox('{"providers": {"alpha": {"baseUrl": "https://exam');
  try {
    const before = box.read();
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: null });
    assert.equal(result.ok, false);
    assert.equal(result.status, 500);
    assert.match(result.message, /解析失败/);
    assert.match(result.message, /未写盘/);
    assert.equal(box.read(), before);
  } finally {
    box.cleanup();
  }
});

test("a commented file is read like pi reads it and saved as plain JSON", () => {
  const box = sandbox(`{
    // 手写注释
    "providers": { "alpha": { "models": [{ "id": "m" },] } },
  }`);
  try {
    const snapshot = readModelsJson(box.path);
    assert.equal(snapshot.failure, null);
    assert.deepEqual(snapshot.features, { comments: true, trailingCommas: true });
    assert.equal(snapshot.data.providers.alpha.models[0].id, "m");
    const result = writeModelsConfigSync({ path: box.path, body: snapshot.data, expectedRevision: null });
    assert.equal(result.ok, true);
    const raw = box.read();
    assert.equal(raw.includes("//"), false);
    assert.equal(JSON.parse(raw).providers.alpha.models[0].id, "m");
  } finally {
    box.cleanup();
  }
});

test("a blank file reads as an empty config and one save repairs it", () => {
  const box = sandbox("");
  try {
    const snapshot = readModelsJson(box.path);
    assert.equal(snapshot.failure, null);
    assert.deepEqual(snapshot.data, { providers: {} });
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: null });
    assert.equal(result.ok, true);
    assert.equal(box.json().providers.alpha.models[0].id, "alpha-fast");
  } finally {
    box.cleanup();
  }
});

test("a missing file is created (first save from a fresh agent dir)", () => {
  const box = sandbox();
  try {
    assert.equal(readModelsJson(box.path).failure, null);
    const result = writeModelsConfigSync({ path: box.path, body: PROVIDERS(), expectedRevision: "" });
    // 空 revision 是「文件不存在」的版本号：客户端第一次保存时带的正是它
    assert.equal(result.ok, true);
    assert.equal(box.json().providers.alpha.apiKey, "sk-alpha");
  } finally {
    box.cleanup();
  }
});
