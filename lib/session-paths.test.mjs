import assert from "node:assert/strict";
import test from "node:test";

const { canonicalizeCwd, stripTrailingSeparators } = await import("./session-paths.ts");

test("stripTrailingSeparators keeps filesystem roots", () => {
  assert.equal(stripTrailingSeparators("/", "/"), "/");
  assert.equal(stripTrailingSeparators("/a/", "/"), "/a");
  assert.equal(stripTrailingSeparators("/a/b/", "/"), "/a/b");
  assert.equal(stripTrailingSeparators("C:\\", "C:\\"), "C:\\");
  assert.equal(stripTrailingSeparators("C:\\a\\", "C:\\"), "C:\\a");
  assert.equal(stripTrailingSeparators("\\\\server\\share\\", "\\\\server\\share\\"), "\\\\server\\share\\");
  assert.equal(stripTrailingSeparators("\\\\server\\share\\dir\\", "\\\\server\\share\\"), "\\\\server\\share\\dir");
});

test("canonicalizeCwd keeps the POSIX root and drops other trailing separators", () => {
  assert.equal(canonicalizeCwd(""), "");
  assert.equal(canonicalizeCwd("   "), "");
  assert.equal(canonicalizeCwd("/"), "/");
  const home = canonicalizeCwd("/tmp/annovibe-cwd");
  assert.equal(home.endsWith("/"), false);
  assert.equal(canonicalizeCwd("/tmp/annovibe-cwd/"), home);
  assert.equal(canonicalizeCwd("  /tmp/annovibe-cwd/  "), home);
});
