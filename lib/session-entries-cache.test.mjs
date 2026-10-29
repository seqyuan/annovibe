import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  getSessionEntries,
  clearSessionEntriesCacheForTests,
} = await import("./session-entries-cache.ts");

function writeSession(dir, name, rows) {
  const file = join(dir, name);
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return file;
}

test("getSessionEntries reuses a realpath+mtime cache hit", () => {
  clearSessionEntriesCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-entries-"));
  try {
    const file = writeSession(dir, "s.jsonl", [
      { type: "session", version: 3, id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir },
      { type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "hi", timestamp: 1 } },
    ]);
    const first = getSessionEntries(file);
    assert.equal(first.length, 1);
    const second = getSessionEntries(file);
    assert.equal(second, first);
    const future = new Date(Date.now() + 2000);
    writeFileSync(file, [
      JSON.stringify({ type: "session", version: 3, id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir }),
      JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "hi", timestamp: 1 } }),
      JSON.stringify({ type: "message", id: "m2", parentId: "m1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "yo" }], timestamp: 1, provider: "p", model: "m" } }),
    ].join("\n") + "\n");
    utimesSync(file, future, future);
    const third = getSessionEntries(file);
    assert.notEqual(third, first);
    assert.equal(third.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearSessionEntriesCacheForTests();
  }
});
