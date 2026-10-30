import assert from "node:assert/strict";
import test from "node:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  canonicalizeNewPathWithinRoots,
  ProjectAccessDeniedError,
  resolveNewPathCanonical,
} = await import("./path-security.ts");
const { mkdirNoFollow } = await import("./safe-write.ts");

function tree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-canonical-")));
  const real = join(base, "real");
  const outside = join(base, "outside");
  mkdirSync(real);
  mkdirSync(outside);
  return { base, real, outside };
}

test("a symlinked root authorizes and canonicalizes onto the real prefix", () => {
  const { base, real } = tree();
  const link = join(base, "link");
  symlinkSync(real, link);
  try {
    // Pre-fix behaviour: the lexical path authorizes fine, but the strict
    // no-follow mkdir walks into the root symlink and fails with ELOOP.
    assert.throws(
      () => mkdirNoFollow(join(link, "a", "b"), { recursive: true }),
      (error) => error && error.code === "ELOOP",
    );

    const canonical = canonicalizeNewPathWithinRoots(join(link, "a", "b"), [link]);
    assert.equal(canonical, join(real, "a", "b"));

    // The whole point: the strict no-follow mkdir now succeeds, and nothing
    // along the created path is a symlink.
    mkdirNoFollow(canonical, { recursive: true });
    assert.equal(lstatSync(canonical).isDirectory(), true);
    assert.equal(lstatSync(join(real, "a")).isDirectory(), true);
    assert.equal(lstatSync(join(real, "a")).isSymbolicLink(), false);
    assert.equal(lstatSync(canonical).isSymbolicLink(), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an intermediate symlink that points inside the root still authorizes", () => {
  const { base, real } = tree();
  const inner = join(real, "inner");
  mkdirSync(inner);
  symlinkSync(inner, join(real, "in"));
  try {
    const canonical = canonicalizeNewPathWithinRoots(join(real, "in", "a"), [real]);
    assert.equal(canonical, join(inner, "a"));
    mkdirNoFollow(canonical, { recursive: true });
    assert.equal(lstatSync(join(inner, "a")).isDirectory(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an intermediate symlink that points outside the root is denied", () => {
  const { base, real, outside } = tree();
  symlinkSync(outside, join(real, "out"));
  try {
    assert.throws(
      () => canonicalizeNewPathWithinRoots(join(real, "out", "a"), [real]),
      (error) => error instanceof ProjectAccessDeniedError
        && error.code === "PROJECT_ACCESS_DENIED",
    );
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a symlink in the last segment is refused by the authorization layer", () => {
  const { base, real, outside } = tree();
  const link = join(real, "escape.txt");
  symlinkSync(join(outside, "missing.txt"), link);
  try {
    assert.throws(
      () => canonicalizeNewPathWithinRoots(link, [real]),
      (error) => error instanceof ProjectAccessDeniedError,
    );
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a path outside the roots is denied before any filesystem write", () => {
  const { base, real, outside } = tree();
  try {
    assert.throws(
      () => canonicalizeNewPathWithinRoots(join(outside, "a"), [real]),
      (error) => error instanceof ProjectAccessDeniedError,
    );
    assert.deepEqual(readdirSync(outside), []);
    assert.throws(
      () => canonicalizeNewPathWithinRoots(join(base, "..", "annovibe-canonical-escape"), [real]),
      (error) => error instanceof ProjectAccessDeniedError,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("resolveNewPathCanonical keeps missing basenames and realpaths the existing prefix", () => {
  const { base, real } = tree();
  const link = join(base, "link");
  symlinkSync(real, link);
  try {
    // Two missing segments below a symlinked existing prefix.
    assert.equal(resolveNewPathCanonical(join(link, "x", "y")), join(real, "x", "y"));
    // An existing path resolves in full.
    assert.equal(resolveNewPathCanonical(real), real);
    // Trailing separators do not leak into the result.
    assert.equal(resolveNewPathCanonical(`${join(real, "p", "q")}/`), join(real, "p", "q"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
