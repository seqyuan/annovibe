import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { stableStringify, sha256Hex, mtimeMillis, readFileIdentity } = await import("./file-identity.ts");
const { canonicalizeCwd } = await import("./session-paths.ts");

test("stableStringify sorts keys recursively (canonical JSON)", () => {
  assert.equal(
    stableStringify({ b: 2, a: { z: 1, y: 2 } }),
    '{"a":{"y":2,"z":1},"b":2}',
  );
});

test("stableStringify is stable regardless of insertion order", () => {
  const a = stableStringify({ x: 1, y: [2, 3] });
  const b = stableStringify({ y: [2, 3], x: 1 });
  assert.equal(a, b);
});

test("stableStringify preserves '0' vs 'unknown'", () => {
  assert.equal(stableStringify({ ino: "0", dev: "unknown" }), '{"dev":"unknown","ino":"0"}');
});

test("sha256Hex is deterministic and matches a known vector", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("mtimeMillis parses ns/ms/unknown tags", () => {
  assert.equal(
    mtimeMillis({ size: "0", mtime: "ns:1500000000000", ctime: "ms:1", ino: "1", dev: "2" }),
    1500000,
  );
  assert.equal(
    mtimeMillis({ size: "0", mtime: "ms:12345", ctime: "ms:1", ino: "1", dev: "2" }),
    12345,
  );
  assert.equal(
    mtimeMillis({ size: "0", mtime: "unknown", ctime: "ms:1", ino: "1", dev: "2" }),
    0,
  );
});

test("readFileIdentity emits tagged fields and preserves a real size", () => {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-fi-"));
  const file = join(dir, "a.jsonl");
  writeFileSync(file, "hello");
  try {
    const id = readFileIdentity(file);
    assert.match(id.mtime, /^(ns|ms):\d+$/, "mtime is tagged");
    assert.match(id.ctime, /^(ns|ms):\d+$/, "ctime is tagged");
    assert.equal(id.size, "5");
    assert.notEqual(id.ino, "unknown");
    assert.notEqual(id.dev, "unknown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("canonicalizeCwd trims and strips a trailing separator", () => {
  assert.equal(canonicalizeCwd("/a/b/"), "/a/b");
  assert.equal(canonicalizeCwd("  /a/b  "), "/a/b");
  assert.equal(canonicalizeCwd("/"), "/");
});

test("canonicalizeCwd lexically resolves '..' and duplicate slashes", () => {
  assert.equal(canonicalizeCwd("/a//b/../c"), "/a/c");
});
