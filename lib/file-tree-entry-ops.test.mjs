import assert from "node:assert/strict";
import test from "node:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { lstatEntry, removeEntry } = await import("./file-tree-entry-ops.ts");
const { isPathEntryWithinRoots } = await import("./path-security.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function tree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-entry-ops-")));
  const inRoot = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(inRoot);
  mkdirSync(outside);
  return { base, inRoot, outside };
}

test("removing a link to an outside file keeps the target bytes", () => {
  const { base, inRoot, outside } = tree();
  const target = join(outside, "secret.txt");
  writeFileSync(target, "secret");
  const link = join(inRoot, "escape.txt");
  symlinkSync(target, link);
  try {
    removeEntry(link);
    assert.equal(existsSync(link), false);
    assert.equal(readFileSync(target, "utf8"), "secret");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("removing a link to an outside directory keeps that directory intact", () => {
  const { base, inRoot, outside } = tree();
  writeFileSync(join(outside, "keep.txt"), "keep");
  const link = join(inRoot, "outdir");
  symlinkSync(outside, link);
  try {
    // Guards against a future "realpath then rmSync(recursive)" regression.
    removeEntry(link);
    assert.equal(existsSync(link), false);
    assert.deepEqual(readdirSync(outside), ["keep.txt"]);
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "keep");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a dangling link is visible to lstatEntry and can be removed", () => {
  const { base, inRoot } = tree();
  const link = join(inRoot, "gone");
  symlinkSync(join(base, "does-not-exist"), link);
  try {
    const st = lstatEntry(link);
    assert.notEqual(st, null);
    assert.equal(st?.isSymbolicLink(), true);
    assert.doesNotThrow(() => removeEntry(link));
    assert.equal(existsSync(link), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("plain files and directories are removed as before", () => {
  const { base, inRoot } = tree();
  const file = join(inRoot, "note.txt");
  writeFileSync(file, "note");
  const nested = join(inRoot, "nested", "leaf");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "deep.txt"), "deep");
  try {
    removeEntry(file);
    assert.equal(existsSync(file), false);
    removeEntry(join(inRoot, "nested"));
    assert.equal(existsSync(join(inRoot, "nested")), false);
    assert.deepEqual(readdirSync(inRoot), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("removeEntry is idempotent for a missing path and lstatEntry returns null", () => {
  const { base, inRoot } = tree();
  const missing = join(inRoot, "not-there");
  try {
    assert.equal(lstatEntry(missing), null);
    assert.doesNotThrow(() => removeEntry(missing));
    assert.equal(existsSync(missing), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("lstatEntry reports a link to a directory as a non-directory", () => {
  const { base, inRoot, outside } = tree();
  const link = join(inRoot, "dirlink");
  symlinkSync(outside, link);
  try {
    const st = lstatEntry(link);
    assert.notEqual(st, null);
    // The reveal route uses exactly this to decide "reveal the link itself".
    assert.equal(st?.isDirectory(), false);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the delete and reveal routes use lstat-based entry ops", () => {
  const deleteRoute = readFileSync(join(root, "app/api/file-tree/delete/route.ts"), "utf8");
  const revealRoute = readFileSync(join(root, "app/api/file-tree/reveal/route.ts"), "utf8");
  for (const route of [deleteRoute, revealRoute]) {
    assert.equal(route.includes("existsSync"), false);
    assert.equal(route.includes("statSync"), false);
    assert.match(route, /lstatEntry\(/);
    assert.match(route, /isFileEntryAllowed\(/);
  }
  assert.match(deleteRoute, /removeEntry\(/);
});

/**
 * `root/link/../secret.txt` (built by raw concatenation — `join`/`resolve`
 * would fold `..` and hide the escape) resolves to a file outside the root on
 * the kernel, while the JavaScript `fs.realpathSync` reports `root/secret.txt`.
 * The delete route authorizes before it calls `removeEntry`, so the lock is the
 * authorization predicate; `removeEntry` itself stays authorization-free on
 * purpose (one writer, one concern).
 */
/**
 * `rename(2)` only ever moves the directory entry, so both paths are
 * authorized as entries (`isFileEntryAllowed`) and the conflict probe is an
 * `lstat`. Any `existsSync`/`statSync` here would follow the destination link,
 * and `isNewFilePathAllowed`/`isExistingFilePathAllowed` would authorize the
 * link target instead of the entry being moved.
 */
test("the rename route authorizes entries and refuses to overwrite", () => {
  const src = readFileSync(join(root, "app/api/file-tree/rename/route.ts"), "utf8");
  for (const forbidden of ["existsSync", "statSync", "isExistingFilePathAllowed", "isNewFilePathAllowed"]) {
    assert.equal(src.includes(forbidden), false, `rename route must not use ${forbidden}`);
  }
  assert.match(src, /isFileEntryAllowed\(oldPath/);
  assert.match(src, /isFileEntryAllowed\(newPath/);
  assert.match(src, /lstatEntry\(oldPath\)/);
  assert.match(src, /lstatEntry\(newPath\)/);
  // Authorization precedes both probes, and the source probe precedes the
  // destination conflict probe.
  const authorized = src.indexOf("isFileEntryAllowed(oldPath");
  const oldProbe = src.indexOf("lstatEntry(oldPath)");
  const newProbe = src.indexOf("lstatEntry(newPath)");
  const renamed = src.indexOf("renameSync(");
  assert.ok(authorized >= 0 && authorized < oldProbe, "authorize before lstat(oldPath)");
  assert.ok(oldProbe < newProbe, "lstat(oldPath) before lstat(newPath)");
  assert.ok(newProbe < renamed, "conflict probe before renameSync");
  // The raw string is renamed: no realpath / canonicalize step in between.
  assert.match(src, /renameSync\(oldPath, newPath\)/);
});

/**
 * A dangling destination link must be a 409 (occupied entry), not a 403. The
 * entry-is-inside the root predicate says yes and `lstatEntry` sees the link,
 * which is exactly the pair the route consults.
 */
test("a dangling destination link is a conflict, not a denied path", () => {
  const { base, inRoot, outside } = tree();
  const dangle = join(inRoot, "dangle");
  symlinkSync(join(outside, "missing"), dangle);
  try {
    assert.equal(isPathEntryWithinRoots(dangle, [inRoot]), true);
    assert.notEqual(lstatEntry(dangle), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

/**
 * Kernel canary for the entry-only promise: renaming a link moves the link
 * (never the target, never its bytes) and dangling links rename fine.
 */
test("rename(2) moves a link entry and never its target", () => {
  const { base, inRoot, outside } = tree();
  const target = join(outside, "secret.txt");
  writeFileSync(target, "secret");
  const link = join(inRoot, "escape.txt");
  const moved = join(inRoot, "moved.txt");
  symlinkSync(target, link);
  const dangle = join(inRoot, "gone");
  const dangleMoved = join(inRoot, "gone-moved");
  symlinkSync(join(base, "does-not-exist"), dangle);
  try {
    renameSync(link, moved);
    assert.equal(lstatSync(moved).isSymbolicLink(), true);
    assert.equal(existsSync(link), false);
    assert.equal(readFileSync(target, "utf8"), "secret");

    assert.equal(existsSync(dangle), false);
    assert.doesNotThrow(() => renameSync(dangle, dangleMoved));
    assert.equal(lstatSync(dangleMoved).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

/**
 * Same escape as the delete canary, for the rename destination: `link` points
 * at `outside/sub`, so the kernel lands the raw string `<root>/link/../x/...`
 * in `outside/x` while `path.resolve` would claim `<root>/x`.
 */
test("a raw link/.. rename destination is refused before renameSync", () => {
  const { base, inRoot, outside } = tree();
  mkdirSync(join(outside, "sub"));
  symlinkSync(join(outside, "sub"), join(inRoot, "link"));
  const source = join(inRoot, "note.txt");
  writeFileSync(source, "note");
  const dest = inRoot + "/link/../x/new.txt";
  try {
    assert.equal(isPathEntryWithinRoots(dest, [inRoot]), false);
    // Mirrors the route: authorize, then move only when allowed.
    if (isPathEntryWithinRoots(dest, [inRoot])) renameSync(source, dest);
    assert.equal(existsSync(join(outside, "x")), false);
    assert.equal(existsSync(source), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a raw link/.. target outside the root is refused before removeEntry", () => {
  const { base, inRoot, outside } = tree();
  mkdirSync(join(outside, "sub"));
  symlinkSync(join(outside, "sub"), join(inRoot, "link"));
  const outsideSecret = join(outside, "secret.txt");
  writeFileSync(outsideSecret, "secret");
  const target = inRoot + "/link/../secret.txt";
  try {
    assert.equal(isPathEntryWithinRoots(target, [inRoot]), false);
    // Mirrors the route: authorize, then remove only when allowed.
    if (isPathEntryWithinRoots(target, [inRoot])) removeEntry(target);
    assert.equal(existsSync(outsideSecret), true);
    assert.equal(readFileSync(outsideSecret, "utf8"), "secret");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
