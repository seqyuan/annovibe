import assert from "node:assert/strict";
import test from "node:test";
import { lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isExistingPathWithinRoots, isNewPathWithinRoots, isPathWithinRoots } = await import("./path-security.ts");

test("isPathWithinRoots accepts the root and descendants", () => {
  assert.equal(isPathWithinRoots("/data/project", ["/data/project"]), true);
  assert.equal(isPathWithinRoots("/data/project/a/b.txt", ["/data/project"]), true);
});

test("isPathWithinRoots rejects siblings and prefix lookalikes", () => {
  assert.equal(isPathWithinRoots("/data/project-2/a", ["/data/project"]), false);
  assert.equal(isPathWithinRoots("/data/other", ["/data/project"]), false);
  assert.equal(isPathWithinRoots("/etc/passwd", ["/data/project"]), false);
});

test("isPathWithinRoots normalizes Windows drive-letter case", () => {
  assert.equal(isPathWithinRoots("C:\\Repo\\a.txt", ["c:\\repo"]), true);
  assert.equal(isPathWithinRoots("D:\\repo\\a.txt", ["C:\\repo"]), false);
});

test("isExistingPathWithinRoots follows symlinks out of an allowed root", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-path-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(root, "inside.txt"), "ok");
  writeFileSync(join(outside, "secret.txt"), "secret");
  symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));

  try {
    assert.equal(isExistingPathWithinRoots(join(root, "inside.txt"), [root]), true);
    assert.equal(isExistingPathWithinRoots(join(root, "escape.txt"), [root]), false);
    assert.equal(isExistingPathWithinRoots(join(outside, "secret.txt"), [root]), false);
    assert.equal(isExistingPathWithinRoots(join(root, "missing.txt"), [root]), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("isNewPathWithinRoots rejects a dangling symlink at the last segment", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-dangling-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  const link = join(root, "escape.txt");
  symlinkSync(join(outside, "missing.txt"), link);
  try {
    assert.equal(isNewPathWithinRoots(link, [root]), false);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(isNewPathWithinRoots(join(root, "brand-new.txt"), [root]), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a new file through an existing directory symlink that points outside stays rejected", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-dirlink-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  symlinkSync(outside, join(root, "linked"));
  try {
    assert.equal(isExistingPathWithinRoots(join(root, "linked", "secret.txt"), [root]), false);
    assert.equal(isNewPathWithinRoots(join(root, "linked", "new.txt"), [root]), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
