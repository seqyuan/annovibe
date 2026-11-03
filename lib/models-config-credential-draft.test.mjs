import assert from "node:assert/strict";
import test from "node:test";

const {
  apiKeyRemovalPayload,
  modelIdAliasPayload,
  parseApiKeyRemovals,
  parseModelIdAliases,
} = await import("./models-config-credential-draft.ts");

test("parseModelIdAliases ignores junk, self-references and empty ids", () => {
  const aliases = parseModelIdAliases({
    p: { b: "a", c: "", d: "d", e: 42 },
    q: "nope",
    r: null,
    s: { f: "e" },
  });
  assert.deepEqual([...aliases.keys()], ["p", "s"]);
  assert.deepEqual([...aliases.get("p")], [["b", "a"]]);
  assert.deepEqual([...aliases.get("s")], [["f", "e"]]);
  assert.equal(parseModelIdAliases(undefined).size, 0);
  assert.equal(parseModelIdAliases(["p"]).size, 0);
});

test("modelIdAliasPayload drops aliases whose provider or new id is gone", () => {
  const aliases = parseModelIdAliases({ p: { b: "a", c: "a" }, gone: { x: "y" } });
  const payload = modelIdAliasPayload(aliases, {
    // c 那一行被删掉了 → 别名不再提交；p 还在
    p: { models: [{ id: "b" }] },
  });
  assert.deepEqual(payload, { p: { b: "a" } });
});

test("parseApiKeyRemovals keeps only non-empty strings", () => {
  assert.deepEqual([...parseApiKeyRemovals(["p", "", 42, "q"])], ["p", "q"]);
  assert.equal(parseApiKeyRemovals("p").size, 0);
  assert.equal(parseApiKeyRemovals(undefined).size, 0);
});

test("apiKeyRemovalPayload drops entries the user re-typed or deleted", () => {
  const payload = apiKeyRemovalPayload(["cleared", "retyped", "gone", "blank"], {
    cleared: { apiKey: "" },
    retyped: { apiKey: "sk-new" },
    blank: {},
  });
  // gone: provider 已删除；retyped: 用户又填了新 key（替换，不是删除）
  assert.deepEqual(payload, ["cleared", "blank"]);
});
