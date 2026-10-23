import assert from "node:assert/strict";
import test from "node:test";

const { extractTurnWrittenFiles } = await import("./turn-written-files.ts");

function call(id, toolName, input) {
  return { type: "toolCall", toolCallId: id, toolName, input };
}

function result(id, isError = false) {
  return { role: "toolResult", toolCallId: id, content: [{ type: "text", text: "ok" }], isError };
}

test("collects successful write/edit calls and resolves relative paths", () => {
  const content = [
    call("c1", "write", { file_path: "out/a.txt" }),
    call("c2", "edit", { path: "/abs/b.txt" }),
  ];
  const results = new Map([["c1", result("c1")], ["c2", result("c2")]]);
  assert.deepEqual(extractTurnWrittenFiles(content, results, "/work"), [
    { filePath: "/work/out/a.txt", relativePath: "out/a.txt" },
    { filePath: "/abs/b.txt", relativePath: "/abs/b.txt" },
  ]);
});

test("ignores failed calls, missing results, and read-only tools", () => {
  const content = [
    call("c1", "write", { file_path: "failed.txt" }),
    call("c2", "write", { file_path: "missing.txt" }),
    call("c3", "read", { file_path: "read.txt" }),
  ];
  const results = new Map([["c1", result("c1", true)], ["c3", result("c3")]]);
  assert.deepEqual(extractTurnWrittenFiles(content, results, "/work"), []);
});

test("dedupes the same file written twice", () => {
  const content = [
    call("c1", "write", { file_path: "out/a.txt" }),
    call("c2", "edit", { file_path: "out/a.txt" }),
  ];
  const results = new Map([["c1", result("c1")], ["c2", result("c2")]]);
  assert.equal(extractTurnWrittenFiles(content, results, "/work").length, 1);
});

test("handles missing content and tool results", () => {
  assert.deepEqual(extractTurnWrittenFiles(undefined, undefined, "/work"), []);
  assert.deepEqual(extractTurnWrittenFiles([call("c1", "write", { file_path: "a" })], undefined, "/work"), []);
});
