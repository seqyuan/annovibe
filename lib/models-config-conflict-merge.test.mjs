import assert from "node:assert/strict";
import test from "node:test";

const { mergeConfigAfterConflict, shouldShowConflictBanner } = await import("./models-config-conflict-merge.ts");

const emptyIntents = () => ({ apiKeyFrom: null, modelIdFrom: new Map(), headerRemovals: [], apiKeyRemoved: {} });
const cfg = (providers) => ({ providers });
const merge = (base, draft, latest, intents = emptyIntents(), latestApiKeyConfigured = {}) =>
  mergeConfigAfterConflict({ base, draft, latest, intents, latestApiKeyConfigured });

// ── provider 级三方 ──────────────────────────────────────────────────────────
test("draft unchanged takes latest (incl. latest-added provider)", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a" } });
  const latest = cfg({ a: { baseUrl: "http://a-new" }, b: { baseUrl: "http://b" } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.baseUrl, "http://a-new");
  assert.equal(r.merged.providers.b.baseUrl, "http://b");
  assert.equal(r.kept.length, 0);
});

test("draft edited + latest unchanged keeps draft", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a-edit" } });
  const latest = cfg({ a: { baseUrl: "http://a" } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.baseUrl, "http://a-edit");
  assert.equal(r.kept.length, 1);
  assert.equal(r.replaced.length, 0);
});

test("both changed same field -> latest wins, reported replaced", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a-draft" } });
  const latest = cfg({ a: { baseUrl: "http://a-latest" } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.baseUrl, "http://a-latest");
  assert.equal(r.replaced.length, 1);
});

test("two tabs edit different providers -> later saver keeps own change", () => {
  const base = cfg({ a: { baseUrl: "http://a" }, b: { baseUrl: "http://b" } });
  const draft = cfg({ a: { baseUrl: "http://a" }, b: { baseUrl: "http://b-mine" } }); // 我改 b
  const latest = cfg({ a: { baseUrl: "http://a-other" }, b: { baseUrl: "http://b" } }); // 别 tab 改 a
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.baseUrl, "http://a-other");
  assert.equal(r.merged.providers.b.baseUrl, "http://b-mine");
  assert.equal(r.kept.length, 1);
  assert.equal(r.replaced.length, 0);
});

// ── 结构删除 ─────────────────────────────────────────────────────────────────
test("latest deleted a provider draft edited -> not resurrected, reported", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a-edit" } });
  const latest = cfg({});
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a, undefined);
  assert.equal(r.replaced.length, 1);
});

test("draft deleted + latest unchanged -> deletion kept", () => {
  const base = cfg({ a: { baseUrl: "http://a" }, b: { baseUrl: "http://b" } });
  const draft = cfg({ b: { baseUrl: "http://b" } });
  const latest = cfg({ a: { baseUrl: "http://a" }, b: { baseUrl: "http://b" } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a, undefined);
  assert.equal(r.merged.providers.b.baseUrl, "http://b");
});

test("draft deleted + latest edited -> edit wins (resurrect), reported", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({});
  const latest = cfg({ a: { baseUrl: "http://a-other" } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.baseUrl, "http://a-other");
  assert.equal(r.replaced.length, 1);
});

test("draft-added provider absent from latest is kept", () => {
  const base = cfg({});
  const draft = cfg({ new: { baseUrl: "http://new" } });
  const latest = cfg({});
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.new.baseUrl, "http://new");
  assert.equal(r.freshProviderNames.new, true);
});

// ── models[] 按 id ───────────────────────────────────────────────────────────
test("models merge at id granularity: each tab edits a different model", () => {
  const base = cfg({ a: { models: [{ id: "m1", contextWindow: 1 }, { id: "m2", contextWindow: 2 }] } });
  const draft = cfg({ a: { models: [{ id: "m1", contextWindow: 1 }, { id: "m2", contextWindow: 22 }] } }); // 我改 m2
  const latest = cfg({ a: { models: [{ id: "m1", contextWindow: 11 }, { id: "m2", contextWindow: 2 }] } }); // 别 tab 改 m1
  const r = merge(base, draft, latest);
  const models = r.merged.providers.a.models;
  assert.equal(models.find((m) => m.id === "m1").contextWindow, 11);
  assert.equal(models.find((m) => m.id === "m2").contextWindow, 22);
});

test("models order: latest survivors in latest order, draft-added appended", () => {
  const base = cfg({ a: { models: [{ id: "m1" }, { id: "m2" }] } });
  const draft = cfg({ a: { models: [{ id: "m2" }, { id: "m1" }, { id: "m3" }] } });
  const latest = cfg({ a: { models: [{ id: "m1" }, { id: "m2" }] } });
  const r = merge(base, draft, latest);
  assert.deepEqual(r.merged.providers.a.models.map((m) => m.id), ["m1", "m2", "m3"]);
});

test("latest deleted a model draft edited -> not resurrected", () => {
  const base = cfg({ a: { models: [{ id: "m1", contextWindow: 1 }] } });
  const draft = cfg({ a: { models: [{ id: "m1", contextWindow: 9 }] } });
  const latest = cfg({ a: { models: [] } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.models, undefined);
  assert.ok(r.replaced.some((c) => c.label.includes("m1")));
});

// ── 凭据特殊 ─────────────────────────────────────────────────────────────────
test("empty apiKey is not an edit; plaintext apiKey is kept", () => {
  const base = cfg({ a: { apiKey: "" } });
  const draft = cfg({ a: { apiKey: "" } });
  const latest = cfg({ a: { apiKey: "" } });
  assert.equal(merge(base, draft, latest).kept.length, 0);
  const draft2 = cfg({ a: { apiKey: "sk-secret" } });
  const r2 = merge(base, draft2, latest);
  assert.equal(r2.merged.providers.a.apiKey, "sk-secret");
  assert.equal(r2.kept.length, 1);
});

test("header value layer: latest redacted empty never creates a conflict", () => {
  const base = cfg({ a: { headers: { X: "" } } });
  const draft = cfg({ a: { headers: { X: "" } } }); // 未改
  const latest = cfg({ a: { headers: { X: "" } } });
  const r = merge(base, draft, latest);
  assert.deepEqual(r.merged.providers.a.headers, { X: "" });
  assert.equal(r.kept.length, 0);
  assert.equal(r.replaced.length, 0);
});

test("draft plaintext header value kept when latest unchanged", () => {
  const base = cfg({ a: { headers: { X: "" } } });
  const draft = cfg({ a: { headers: { X: "secret" } } });
  const latest = cfg({ a: { headers: { X: "" } } });
  const r = merge(base, draft, latest);
  assert.equal(r.merged.providers.a.headers.X, "secret");
});

test("untouched header keys and providers survive", () => {
  const base = cfg({ a: { headers: { X: "", Y: "" } }, b: { baseUrl: "http://b" } });
  const draft = cfg({ a: { headers: { X: "", Y: "" }, baseUrl: "http://a-edit" }, b: { baseUrl: "http://b" } });
  const latest = cfg({ a: { headers: { X: "", Y: "" } }, b: { baseUrl: "http://b" } });
  const r = merge(base, draft, latest);
  assert.deepEqual(r.merged.providers.a.headers, { X: "", Y: "" });
  assert.equal(r.merged.providers.b.baseUrl, "http://b");
});

test("draft deletes a header key, latest unchanged -> deletion kept (tombstone carries it)", () => {
  const base = cfg({ a: { headers: { X: "", Y: "" } } });
  const draft = cfg({ a: { headers: { Y: "" } } });
  const latest = cfg({ a: { headers: { X: "", Y: "" } } });
  const intents = { ...emptyIntents(), headerRemovals: [{ provider: "a", names: ["X"] }] };
  const r = merge(base, draft, latest, intents);
  assert.deepEqual(r.merged.providers.a.headers, { Y: "" });
  assert.equal(r.intents.headerRemovals.length, 1, "tombstone preserved so the delete actually lands");
});

// ── 意图旁表 ─────────────────────────────────────────────────────────────────
test("apiKeyFrom kept when old name in latest, new name not, new name in merged", () => {
  const base = cfg({ old: { apiKey: "" } });
  const draft = cfg({ new: { apiKey: "" } });
  const latest = cfg({ old: { apiKey: "" } });
  const intents = { ...emptyIntents(), apiKeyFrom: { new: "old" } };
  const r = merge(base, draft, latest, intents);
  assert.deepEqual(r.intents.apiKeyFrom, { new: "old" });
  assert.equal(r.dropped.length, 0);
});

test("apiKeyFrom dropped + reported when old name gone from latest", () => {
  const base = cfg({ old: { apiKey: "" } });
  const draft = cfg({ new: { apiKey: "" } });
  const latest = cfg({}); // old 被别处删了
  const intents = { ...emptyIntents(), apiKeyFrom: { new: "old" } };
  const r = merge(base, draft, latest, intents);
  assert.equal(r.intents.apiKeyFrom, null);
  assert.equal(r.dropped.length, 1);
});

test("modelIdFrom kept when new id in merged and old id still in latest", () => {
  const base = cfg({ a: { models: [{ id: "old" }] } });
  const draft = cfg({ a: { models: [{ id: "new" }] } });
  const latest = cfg({ a: { models: [{ id: "old" }] } });
  const intents = { ...emptyIntents(), modelIdFrom: new Map([["a", new Map([["new", "old"]])]]) };
  const r = merge(base, draft, latest, intents);
  assert.equal(r.intents.modelIdFrom.get("a").get("new"), "old");
  assert.equal(r.dropped.length, 0);
});

test("modelIdFrom dropped + reported when old id gone from latest", () => {
  const base = cfg({ a: { models: [{ id: "old" }] } });
  const draft = cfg({ a: { models: [{ id: "new" }] } });
  const latest = cfg({ a: { models: [] } });
  const intents = { ...emptyIntents(), modelIdFrom: new Map([["a", new Map([["new", "old"]])]]) };
  const r = merge(base, draft, latest, intents);
  assert.equal(r.intents.modelIdFrom.size, 0);
  assert.equal(r.dropped.length, 1);
});

test("apiKeyRemoved kept only when provider in merged and latest still configured", () => {
  const base = cfg({ a: { apiKey: "" } });
  const draft = cfg({ a: {} });
  const latest = cfg({ a: { apiKey: "" } });
  const intents = { ...emptyIntents(), apiKeyRemoved: { a: true } };
  const r = merge(base, draft, latest, intents, { a: true });
  assert.equal(r.intents.apiKeyRemoved.a, true);
  const r2 = merge(base, draft, latest, intents, { a: false });
  assert.equal(r2.intents.apiKeyRemoved.a, undefined, "goal already achieved -> dropped silently");
});

test("headerRemovals dropped silently when the key is already gone from latest", () => {
  const base = cfg({ a: { headers: { X: "" } } });
  const draft = cfg({ a: {} });
  const latest = cfg({ a: {} }); // X 已被别处删
  const intents = { ...emptyIntents(), headerRemovals: [{ provider: "a", names: ["X"] }] };
  const r = merge(base, draft, latest, intents);
  assert.equal(r.intents.headerRemovals.length, 0);
  assert.equal(r.dropped.length, 0, "goal achieved is not a conflict");
});

// ── banner 抑制（复审修正 C）─────────────────────────────────────────────────
test("banner suppressed only when merged === latest AND dropped empty", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a" } });
  const latest = cfg({ a: { baseUrl: "http://a" } });
  const r = merge(base, draft, latest);
  assert.equal(shouldShowConflictBanner(r, latest), false);
});

test("merged === latest but dropped non-empty -> banner still shows", () => {
  const base = cfg({ old: { apiKey: "" } });
  const draft = cfg({ old: { apiKey: "" } }); // draft 没改 config
  const latest = cfg({ old: { apiKey: "" } });
  // 但有一个改名意图无法保留（新名不在 merged）→ dropped。
  const intents = { ...emptyIntents(), apiKeyFrom: { new: "old" } };
  const r = merge(base, draft, latest, intents);
  assert.equal(shouldShowConflictBanner(r, latest), true, "dropped report must never be swallowed");
  assert.ok(r.dropped.length > 0);
});

test("merged differs from latest -> banner shows", () => {
  const base = cfg({ a: { baseUrl: "http://a" } });
  const draft = cfg({ a: { baseUrl: "http://a-edit" } });
  const latest = cfg({ a: { baseUrl: "http://a" } });
  const r = merge(base, draft, latest);
  assert.equal(shouldShowConflictBanner(r, latest), true);
});
