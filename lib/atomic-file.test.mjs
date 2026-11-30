import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const {
  writeFileAtomicSync,
  writeFileAtomicResolvingLinksSync,
  isDanglingLinkWriteError,
  DANGLING_LINK_CODE,
  DANGLING_LINK_MESSAGE,
} = await import("./atomic-file.ts");

function tempDir() {
  return mkdtempSync(join(tmpdir(), "atomic-file-"));
}

test("write through a symlink updates the target and keeps the link", () => {
  const dir = tempDir();
  const target = join(dir, "SOUL.md");
  const link = join(dir, "link.md");
  writeFileSync(target, "old\n");
  symlinkSync(target, link);

  writeFileAtomicResolvingLinksSync(link, "new\n");

  assert.equal(readFileSync(target, "utf8"), "new\n");
  assert.equal(readFileSync(link, "utf8"), "new\n");
  assert.ok(lstatSync(link).isSymbolicLink(), "the link must survive the write");
  assert.deepEqual(readdirSync(dir).sort(), ["SOUL.md", "link.md"], "no temp debris");
});

test("a multi-hop link chain resolves to the final target", () => {
  const dir = tempDir();
  const target = join(dir, "real.md");
  const hop = join(dir, "hop.md");
  const link = join(dir, "link.md");
  writeFileSync(target, "old\n");
  symlinkSync(target, hop);
  symlinkSync(hop, link);

  writeFileAtomicResolvingLinksSync(link, "new\n");

  assert.equal(readFileSync(target, "utf8"), "new\n");
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.ok(lstatSync(hop).isSymbolicLink());
});

test("a dangling link is refused: no target created, link untouched, stable code", () => {
  const dir = tempDir();
  const link = join(dir, "link.md");
  symlinkSync(join(dir, "missing.md"), link);

  assert.throws(
    () => writeFileAtomicResolvingLinksSync(link, "new\n"),
    (error) => {
      assert.equal(error.code, DANGLING_LINK_CODE);
      assert.ok(isDanglingLinkWriteError(error));
      return true;
    },
  );

  assert.ok(lstatSync(link).isSymbolicLink(), "the link must not be replaced");
  assert.deepEqual(readdirSync(dir), ["link.md"], "nothing else may appear");
});

test("a link into a non-directory (ENOTDIR) is also a dangling-link refusal", () => {
  const dir = tempDir();
  const file = join(dir, "file");
  writeFileSync(file, "x");
  const link = join(dir, "link");
  symlinkSync(join(file, "child"), link);

  assert.throws(
    () => writeFileAtomicResolvingLinksSync(link, "new\n"),
    (error) => error.code === DANGLING_LINK_CODE,
  );
  assert.ok(lstatSync(link).isSymbolicLink());
});

test("a self-referencing link (ELOOP) is NOT reported as dangling", () => {
  // ELOOP is a different problem with a different fix; calling it DANGLING_LINK
  // would hand the user advice that cannot repair it.
  const dir = tempDir();
  const link = join(dir, "loop");
  symlinkSync(link, link);

  assert.throws(
    () => writeFileAtomicResolvingLinksSync(link, "new\n"),
    (error) => {
      assert.equal(error.code, "ELOOP");
      assert.ok(!isDanglingLinkWriteError(error));
      return true;
    },
  );
});

test("isDanglingLinkWriteError only accepts the stable code", () => {
  assert.ok(isDanglingLinkWriteError({ code: DANGLING_LINK_CODE }));
  assert.ok(!isDanglingLinkWriteError(null));
  assert.ok(!isDanglingLinkWriteError(undefined));
  assert.ok(!isDanglingLinkWriteError({}));
  assert.ok(!isDanglingLinkWriteError(new Error("plain")));
  assert.ok(!isDanglingLinkWriteError({ code: "ENOENT" }));
  assert.ok(!isDanglingLinkWriteError(DANGLING_LINK_CODE));
  assert.ok(typeof DANGLING_LINK_MESSAGE === "string" && DANGLING_LINK_MESSAGE.length > 0);
});

test("a missing path is created as a regular file", () => {
  const dir = tempDir();
  const file = join(dir, "new.md");
  writeFileAtomicResolvingLinksSync(file, "hello\n");
  assert.equal(readFileSync(file, "utf8"), "hello\n");
  assert.ok(lstatSync(file).isFile());
});

test("a regular file is replaced in place", () => {
  const dir = tempDir();
  const file = join(dir, "plain.md");
  writeFileSync(file, "old\n");
  writeFileAtomicResolvingLinksSync(file, "new\n");
  assert.equal(readFileSync(file, "utf8"), "new\n");
  assert.ok(lstatSync(file).isFile());
  assert.deepEqual(readdirSync(dir), ["plain.md"]);
});

test("an explicit mode survives any process umask (chmod, not writeFileSync mode)", () => {
  const previous = process.umask();
  const dir = tempDir();
  try {
    for (const umask of [0o022, 0o002, 0o077]) {
      process.umask(umask);
      const file = join(dir, `mode-${umask.toString(8)}.md`);
      writeFileAtomicResolvingLinksSync(file, "x\n", 0o600);
      assert.equal(
        statSync(file).mode & 0o777,
        0o600,
        `umask ${umask.toString(8)} must not mask the requested mode`,
      );
    }
  } finally {
    process.umask(previous);
  }
});

test("writing through a link without a mode preserves the target's mode", () => {
  const previous = process.umask();
  const dir = tempDir();
  try {
    process.umask(0o022);
    const target = join(dir, "target.md");
    const link = join(dir, "link.md");
    writeFileSync(target, "old\n");
    chmodSync(target, 0o664);
    symlinkSync(target, link);

    writeFileAtomicResolvingLinksSync(link, "new\n");

    assert.equal(statSync(target).mode & 0o777, 0o664);
  } finally {
    process.umask(previous);
  }
});

test("contrast: the plain atomic write replaces the link itself (why the resolving variant exists)", () => {
  const dir = tempDir();
  const target = join(dir, "target.md");
  const link = join(dir, "link.md");
  writeFileSync(target, "old\n");
  symlinkSync(target, link);

  writeFileAtomicSync(link, "new\n");

  assert.ok(lstatSync(link).isFile(), "rename lands on the link path");
  assert.equal(readFileSync(target, "utf8"), "old\n", "the linked copy is left stale");
});