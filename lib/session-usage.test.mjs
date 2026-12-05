import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { sumSessionUsage, readSessionUsage, usageTotalsNonZero, clearSessionUsageCache } = await import("./session-usage.ts");

function usage(input, output, cacheRead = 0, cacheWrite = 0) {
  return { input, output, cacheRead, cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

const assistant = (u) => ({ type: "message", id: `m${Math.random()}`, message: { role: "assistant", content: [], usage: u } });
const user = () => ({ type: "message", id: `u${Math.random()}`, message: { role: "user", content: "hi" } });
const compaction = (u) => ({ type: "compaction", id: `c${Math.random()}`, summary: "s", firstKeptEntryId: "x", tokensBefore: 100, usage: u });
const branchSummary = (u) => ({ type: "branch_summary", id: `b${Math.random()}`, fromId: "x", summary: "s", usage: u });
const usageEntry = (u) => ({ type: "usage", id: `g${Math.random()}`, kind: "cache_warm", provider: "p", model: "m", usage: u });

test("assistant 消息用量计入 total", () => {
  const r = sumSessionUsage([assistant(usage(10, 20)), user()]);
  assert.deepEqual(r.total, { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(r.summary, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("compaction / branch_summary 用量计入 total 与 summary；usage entry 只计 total", () => {
  const r = sumSessionUsage([
    assistant(usage(1, 2)),
    compaction(usage(100, 200)),
    branchSummary(usage(30, 40)),
    usageEntry(usage(5, 6)),
  ]);
  assert.deepEqual(r.total, { input: 136, output: 248, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(r.summary, { input: 130, output: 240, cacheRead: 0, cacheWrite: 0 });
});

test("无 usage 的 entry 不贡献；空列表为零", () => {
  const r = sumSessionUsage([user(), { type: "compaction", id: "c", summary: "s", firstKeptEntryId: "x", tokensBefore: 1 }]);
  assert.deepEqual(r.total, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(usageTotalsNonZero(r.total), false);
  assert.deepEqual(sumSessionUsage([]).total, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("全量求和不随窗口变化：子集 ≤ 全集（单调）", () => {
  const all = [assistant(usage(10, 10)), compaction(usage(50, 50)), assistant(usage(20, 20))];
  const full = sumSessionUsage(all).total;
  const window = sumSessionUsage(all.slice(1)).total; // 模拟分页只看到后两条
  assert.ok(full.input >= window.input);
  assert.equal(full.input, 80);
  assert.equal(window.input, 70);
});

test("readSessionUsage：扫描文件、prefilter 跳过无 usage 行、缓存命中", () => {
  clearSessionUsageCache();
  const dir = mkdtempSync(join(tmpdir(), "session-usage-"));
  const file = join(dir, "s.jsonl");
  try {
    const lines = [
      JSON.stringify({ type: "session", id: "h", cwd: "/x" }),
      JSON.stringify(user()),
      JSON.stringify(assistant(usage(7, 8))),
      // 一条巨大的工具结果行，含 "usage" 字样但不是用量 entry —— 应被解析但不贡献。
      JSON.stringify({ type: "message", id: "t", message: { role: "toolResult", toolCallId: "tc", content: [{ type: "text", text: "x".repeat(5000) + " usage" }] } }),
      JSON.stringify(compaction(usage(100, 200))),
    ];
    writeFileSync(file, lines.join("\n") + "\n");
    const r = readSessionUsage(file);
    assert.deepEqual(r.total, { input: 107, output: 208, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(r.summary, { input: 100, output: 200, cacheRead: 0, cacheWrite: 0 });

    // 追加一条 assistant：缓存按 (mtime,size) 失效，重扫后总数增加（单调不减）。
    appendFileSync(file, JSON.stringify(assistant(usage(1, 1))) + "\n");
    const r2 = readSessionUsage(file);
    assert.equal(r2.total.input, 108);
    assert.equal(r2.total.output, 209);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearSessionUsageCache();
  }
});

test("readSessionUsage：文件不存在返回零", () => {
  clearSessionUsageCache();
  const r = readSessionUsage(join(tmpdir(), "definitely-missing-session-usage.jsonl"));
  assert.deepEqual(r.total, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});