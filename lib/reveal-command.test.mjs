import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { buildRevealInvocation } = await import("./reveal-command.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("darwin reveals a file with open -R and a single path argument", () => {
  assert.deepEqual(buildRevealInvocation("darwin", "/tmp/a b.rds", false), {
    command: "open",
    args: ["-R", "/tmp/a b.rds"],
  });
});

test("darwin opens a directory without -R", () => {
  assert.deepEqual(buildRevealInvocation("darwin", "/tmp/a b", true), {
    command: "open",
    args: ["/tmp/a b"],
  });
});

test("darwin reveals a symlink by its own path with open -R", () => {
  // The reveal route derives `isDir` from lstat, so links are never directories.
  assert.deepEqual(buildRevealInvocation("darwin", "/tmp/root/gone", false), {
    command: "open",
    args: ["-R", "/tmp/root/gone"],
  });
});

test("shell metacharacters stay inside argv", () => {
  const nasty = "/tmp/a\"b$(rm)${`id`}; rm -rf /";
  const file = buildRevealInvocation("darwin", nasty, false);
  const dir = buildRevealInvocation("darwin", nasty, true);
  assert.equal(file.command, "open");
  assert.deepEqual(file.args, ["-R", nasty]);
  assert.equal(dir.command, "open");
  assert.deepEqual(dir.args, [nasty]);
  assert.notDeepEqual(file.args, [nasty, nasty]);
});

test("win32 passes /select, and the path as separate arguments", () => {
  const target = "C:\\Users\\a b.txt";
  assert.deepEqual(buildRevealInvocation("win32", target, false), {
    command: "explorer",
    args: ["/select,", target],
  });
  assert.deepEqual(buildRevealInvocation("win32", target, true), {
    command: "explorer",
    args: ["/select,", target],
  });
});

test("linux opens the directory, or the parent of a file", () => {
  assert.deepEqual(buildRevealInvocation("linux", "/tmp/a b", true), {
    command: "xdg-open",
    args: ["/tmp/a b"],
  });
  assert.deepEqual(buildRevealInvocation("linux", "/tmp/a b/file.txt", false), {
    command: "xdg-open",
    args: ["/tmp/a b"],
  });
});

test("reveal route executes argv and does not build a shell command", () => {
  const src = readFileSync(join(root, "app/api/file-tree/reveal/route.ts"), "utf8");
  assert.equal(/\bexec\s*\(/.test(src), false);
  assert.equal(/import\s*\{[^}]*\bexec\b/.test(src), false);
  assert.match(src, /execFile/);
  assert.match(src, /buildRevealInvocation/);
  assert.equal(src.includes("xdg-open"), false);
  assert.equal(src.includes("open -R"), false);
  assert.equal(/shell\s*:/.test(src), false);
  assert.match(src, /lstatEntry\(/);
  assert.match(src, /isFileEntryAllowed\(/);
});
