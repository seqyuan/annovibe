import assert from "node:assert/strict";
import test from "node:test";

const {
  getLastSessionForCwd,
  rememberSessionForCwd,
  forgetSessionForCwd,
} = await import("./workspace-memory.ts");

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    data,
  };
}

test("remembers and restores a session per workspace", () => {
  const storage = memoryStorage();
  rememberSessionForCwd("/work/project", "s1", storage);
  assert.equal(getLastSessionForCwd("/work/project", storage), "s1");
  assert.equal(getLastSessionForCwd("/work/other", storage), null);
});

test("normalizes trailing slashes and Windows separators", () => {
  const storage = memoryStorage();
  rememberSessionForCwd("C:\\work\\project\\", "s2", storage);
  assert.equal(getLastSessionForCwd("C:/work/project", storage), "s2");
});

test("forget only removes the matching session id", () => {
  const storage = memoryStorage();
  rememberSessionForCwd("/work/p", "s1", storage);
  forgetSessionForCwd("/work/p", "other", storage);
  assert.equal(getLastSessionForCwd("/work/p", storage), "s1");
  forgetSessionForCwd("/work/p", "s1", storage);
  assert.equal(getLastSessionForCwd("/work/p", storage), null);
});

test("malformed storage is treated as empty", () => {
  const storage = memoryStorage();
  storage.setItem("annovibe:last-open-by-workspace", "{not json");
  assert.equal(getLastSessionForCwd("/work/p", storage), null);
  rememberSessionForCwd("/work/p", "s1", storage);
  assert.equal(getLastSessionForCwd("/work/p", storage), "s1");
});
