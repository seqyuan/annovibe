import assert from "node:assert/strict";
import test from "node:test";
import { lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  isExistingPathWithinRoots,
  isNewPathWithinRoots,
  isPathEntryWithinRoots,
  isPathWithinRoots,
  resolveNewPathCanonical,
} = await import("./path-security.ts");
const { realpathForSecurity } = await import("./realpath.ts");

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

test("isPathEntryWithinRoots authorizes the entry itself, never the link target", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-entry-path-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  writeFileSync(join(root, "inside.txt"), "ok");
  const escape = join(root, "escape.txt");
  const insideLink = join(root, "inside-link.txt");
  symlinkSync(join(outside, "secret.txt"), escape);
  symlinkSync(join(root, "inside.txt"), insideLink);

  try {
    // A link whose target lives outside is still an entry *inside* the root:
    // unlinking it cannot touch the target.
    assert.equal(isPathEntryWithinRoots(escape, [root]), true);
    // The target path itself is not authorized.
    assert.equal(isPathEntryWithinRoots(join(outside, "secret.txt"), [root]), false);
    // The old behaviour is preserved for plain paths and the root itself.
    assert.equal(isPathEntryWithinRoots(join(root, "inside.txt"), [root]), true);
    assert.equal(isPathEntryWithinRoots(root, [root]), true);
    // Lexically inside but resolved outside is not an entry of this root.
    assert.equal(isPathEntryWithinRoots(join(root, "..", "outside", "secret.txt"), [root]), false);
    // A link pointing inside the root stays allowed.
    assert.equal(isPathEntryWithinRoots(insideLink, [root]), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("isPathEntryWithinRoots accepts a dangling link only when its parent is in the root", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-entry-dangling-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  const dangling = join(root, "gone.txt");
  symlinkSync(join(outside, "missing.txt"), dangling);
  symlinkSync(join(outside, "missing.txt"), join(outside, "gone.txt"));

  try {
    assert.equal(isPathEntryWithinRoots(dangling, [root]), true);
    assert.equal(isPathEntryWithinRoots(join(outside, "gone.txt"), [root]), false);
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

/**
 * `root/link/../secret.txt` is the case where the JavaScript `fs.realpathSync`
 * and the kernel disagree: the JS implementation folds `..` lexically first
 * (`root/secret.txt`), while `open`/`lstat`/`unlink`/`rename` resolve `link`
 * before stepping out of it (`outside/secret.txt`).
 *
 * The raw target is built with string concatenation on purpose — `path.join`
 * and `path.resolve` collapse `..` and would hide the whole bug.
 */
test("kernel-semantics realpath: link/.. targets outside the root are denied", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-kernel-realpath-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  // `link` -> `outside/sub`, so `root/link/..` really is `outside`.
  mkdirSync(join(outside, "sub"));
  symlinkSync(join(outside, "sub"), join(root, "link"));
  const rawExisting = root + "/link/../secret.txt";
  const rawNew = root + "/link/../new.txt";

  try {
    // A: only the outside file exists — the JS realpath throws ENOENT on the
    // lexically folded `root/secret.txt`, which used to let the entry branch
    // authorize the delete.
    writeFileSync(join(outside, "secret.txt"), "outside-secret");
    assert.equal(realpathForSecurity(rawExisting), join(outside, "secret.txt"));
    assert.equal(isExistingPathWithinRoots(rawExisting, [root]), false);
    assert.equal(isPathEntryWithinRoots(rawExisting, [root]), false);
    assert.equal(isNewPathWithinRoots(rawNew, [root]), false);

    // C: the canonical form must follow the link, never the lexical fold.
    // `rename` authorizes `newPath` and then renames onto the raw string, so a
    // lexical canonical here means an actual write outside the root.
    assert.equal(resolveNewPathCanonical(rawNew), join(outside, "new.txt"));
    assert.notEqual(resolveNewPathCanonical(rawNew), join(root, "new.txt"));

    // B: both files exist — the JS realpath used to report `root/secret.txt`.
    writeFileSync(join(root, "secret.txt"), "root-secret");
    assert.equal(isExistingPathWithinRoots(rawExisting, [root]), false);
    assert.equal(isPathEntryWithinRoots(rawExisting, [root]), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("kernel-semantics realpath: link/.. through a link that stays inside is allowed", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-kernel-inside-")));
  const root = join(base, "root");
  mkdirSync(join(root, "inner"), { recursive: true });
  symlinkSync(join(root, "inner"), join(root, "linkIn"));
  // Raw concatenation, see the test above.
  const rawNew = root + "/linkIn/../new.txt";
  try {
    assert.equal(realpathForSecurity(root + "/linkIn/.."), root);
    assert.equal(resolveNewPathCanonical(rawNew), join(root, "new.txt"));
    assert.equal(isNewPathWithinRoots(rawNew, [root]), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
