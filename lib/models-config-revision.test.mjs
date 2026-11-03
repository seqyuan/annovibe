import assert from "node:assert/strict";
import test from "node:test";

const { modelsConfigRevision } = await import("./models-config-revision.ts");

test("the same bytes always produce the same revision", () => {
  const raw = '{\n  "providers": {}\n}\n';
  assert.equal(modelsConfigRevision(raw), modelsConfigRevision(`${raw}`));
  // 32 位小写 hex：短到能放进响应头，又足够区分一次编辑
  assert.match(modelsConfigRevision(raw), /^[0-9a-f]{32}$/);
});

test("one byte of difference changes the revision", () => {
  assert.notEqual(modelsConfigRevision('{"providers":{}}'), modelsConfigRevision('{"providers":{ }}'));
});

test("a missing file (null/undefined) has the empty revision", () => {
  assert.equal(modelsConfigRevision(null), "");
  assert.equal(modelsConfigRevision(undefined), "");
  // 空字符串 = 「文件存在但内容为空」，那是**另一个**状态（解析会失败、PUT 直接拒绝），
  // 所以它照常哈希，不会和「没有文件」混成一个值。
  assert.match(modelsConfigRevision(""), /^[0-9a-f]{32}$/);
});

test("different content shapes never collide on the empty revision", () => {
  assert.notEqual(modelsConfigRevision("{}"), "");
});
