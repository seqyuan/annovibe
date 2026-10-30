import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * The cache key must match the file `SessionManager.open()` opens. The SDK
 * resolves its path lexically (`resolvePath`), so this module keeps the lexical
 * `fs.realpathSync`; `realpathForSecurity` (kernel `..` semantics) would key on a
 * different file whenever a `..` follows a symlink. See the comment above the
 * import in `lib/session-entries-cache.ts`.
 */
test("the entries cache keys on the JS realpath because SessionManager.open resolves lexically", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const src = readFileSync(join(root, "lib/session-entries-cache.ts"), "utf8");
  assert.match(src, /realpathSync\(filePath\)/);
  // Strip comments first: the rationale comment above the import names the
  // helper it argues against.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(code.includes("realpathForSecurity"), false);
  assert.equal(code.includes("realpathSync.native"), false);
});
