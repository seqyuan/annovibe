import assert from "node:assert/strict";
import test from "node:test";

const { getSessionNameFromEntries } = await import("./session-name.ts");
// 同一个规则的另一个实现（原始文本行）。两处必须同时绿：一个 fixture，两条断言。
const { extractSessionNameFromTail } = await import("./session-reader.ts");

function info(id, name) {
  return { type: "session_info", id, parentId: null, timestamp: "2026-01-01T00:00:00.000Z", name };
}

function message(id) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content: "hi", timestamp: 1 },
  };
}

test("no session_info entry yields undefined", () => {
  assert.equal(getSessionNameFromEntries([]), undefined);
  assert.equal(getSessionNameFromEntries([message("a")]), undefined);
});

test("the last session_info entry wins", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), message("b"), info("c", "second")]), "second");
});

test("a blank name explicitly clears the title", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", "")]), undefined);
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", "   ")]), undefined);
});

test("names are trimmed", () => {
  assert.equal(getSessionNameFromEntries([info("a", "  spaced  ")]), "spaced");
});

test("non-string names count as cleared", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", undefined)]), undefined);
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", 42)]), undefined);
});

// 跨实现交叉钉住：列表侧读的是原始行（`extractSessionNameFromTail`），会话侧读的是 entries
// （`getSessionNameFromEntries`）。两者语义一旦分叉，就会重现「清掉标题后侧栏又把旧名字捡回来」。
test("the raw-tail reader and the entry reader agree, blank name included", () => {
  // 末尾文本 fixture 前面多一行：tail 窗口的第一行可能是被字节截断的半条 entry，
  // 所以 `extractSessionNameFromTail` 天生跳过第 0 行（`i >= 1`）—— 真实 tail 里
  // 最新那一条永远不会在首行。
  const asTail = (entries) =>
    [JSON.stringify(message("history")), ...entries.map((entry) => JSON.stringify(entry))].join("\n") + "\n";
  const cases = [
    { label: "two names", entries: [info("a", "first"), message("b"), info("c", "second")], expected: "second" },
    { label: "cleared", entries: [info("a", "first"), info("b", "")], expected: undefined },
    { label: "cleared with whitespace", entries: [info("a", "first"), info("b", "   ")], expected: undefined },
    { label: "trimmed", entries: [info("a", "  spaced  ")], expected: "spaced" },
    { label: "no session_info", entries: [message("a")], expected: undefined },
  ];
  for (const { label, entries, expected } of cases) {
    assert.equal(getSessionNameFromEntries(entries), expected, `entries: ${label}`);
    assert.equal(extractSessionNameFromTail(asTail(entries)), expected, `tail: ${label}`);
  }
});
