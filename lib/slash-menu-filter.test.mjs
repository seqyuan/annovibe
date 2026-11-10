import assert from "node:assert/strict";
import test from "node:test";

const { filterSlashSection, normalizeSlashQuery, rankSlashItem } = await import("./slash-menu-filter.ts");

const gzh = {
  command: "/skill:gzh-design",
  label: "/skill:gzh-design",
  description: "微信公众号文章排版引擎",
  source: "skill",
};
const compact = { command: "/compact", label: "/compact", description: "压缩当前上下文" };
const init = { command: "/init", label: "/init", description: "快捷插入，交给模型处理初始化任务" };
const recompact = { command: "/skill:recompact", label: "/skill:recompact", description: "窗口重排" };

test("an empty, blank or slash-only query returns the same reference (no filtering)", () => {
  const items = [compact, gzh, init];
  assert.equal(normalizeSlashQuery(""), "");
  for (const query of ["", "   ", "///", " / "]) {
    assert.deepEqual(normalizeSlashQuery(query), "");
    assert.equal(filterSlashSection(items, query), items);
  }
});

test("normalizeSlashQuery trims, drops every leading slash and lowercases", () => {
  assert.equal(normalizeSlashQuery("  GZH  "), "gzh");
  assert.equal(normalizeSlashQuery("/GZH"), "gzh");
  assert.equal(normalizeSlashQuery("///skill:Gzh-Design"), "skill:gzh-design");
  assert.equal(normalizeSlashQuery("\tCompact\n"), "compact");
});

test("a partial skill name matches as a name substring", () => {
  assert.equal(rankSlashItem(gzh, normalizeSlashQuery("gzh")), 1);
  assert.deepEqual(filterSlashSection([compact, gzh, init], "gzh"), [gzh]);
});

test("a name prefix outranks a name substring", () => {
  // "/compact" starts with the query, "/skill:recompact" only contains it.
  const filtered = filterSlashSection([recompact, gzh, compact], "comp");
  assert.deepEqual(filtered, [compact, recompact]);
  assert.equal(rankSlashItem(compact, "comp"), 0);
  assert.equal(rankSlashItem(recompact, "comp"), 1);
});

test("a description-only match sorts after every name match", () => {
  const byDescription = { command: "/skill:window", label: "/skill:window", description: "手动触发一次 compact 重排" };
  const filtered = filterSlashSection([byDescription, recompact, compact], "comp");
  assert.deepEqual(filtered, [compact, recompact, byDescription]);
  assert.equal(rankSlashItem(byDescription, "comp"), 2);
});

test("a Chinese description is searchable", () => {
  assert.deepEqual(filterSlashSection([compact, gzh, init], "排版"), [gzh]);
  assert.deepEqual(filterSlashSection([compact, gzh, init], "公众号"), [gzh]);
  assert.equal(rankSlashItem(gzh, normalizeSlashQuery("排版")), 2);
});

test("no match everywhere yields an empty list", () => {
  const filtered = filterSlashSection([compact, gzh, init], "zzz");
  assert.equal(filtered.length, 0);
  assert.deepEqual(filtered, []);
  assert.equal(rankSlashItem(compact, normalizeSlashQuery("zzz")), -1);
});

test("the input array is never mutated (a frozen array still runs)", () => {
  const items = Object.freeze([recompact, Object.freeze({ ...compact }), gzh]);
  const snapshot = items.map((item) => item.command);
  const filtered = filterSlashSection(items, "comp");
  assert.deepEqual(filtered.map((item) => item.command), ["/compact", "/skill:recompact"]);
  assert.equal(items, items); // still the same frozen array
  assert.deepEqual(items.map((item) => item.command), snapshot);
  assert.equal(Object.isFrozen(items), true);
});
