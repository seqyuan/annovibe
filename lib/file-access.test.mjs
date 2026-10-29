import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { ProjectAccessDeniedError, assertProjectPathsAllowed } = await import("./path-security.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("an allowed project cwd can create a file inside it", () => {
  const dir = tempDir("annovibe-proj-");
  try {
    const target = join(dir, "MEMORY.md");
    assert.doesNotThrow(() => assertProjectPathsAllowed(dir, [target], [dir]));
    writeFileSync(target, "kept\n");
    assert.doesNotThrow(() => assertProjectPathsAllowed(dir, [target], [dir]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cwd outside the roots is denied", () => {
  const allowed = tempDir("annovibe-proj-ok-");
  const outside = tempDir("annovibe-proj-no-");
  try {
    assert.throws(
      () => assertProjectPathsAllowed(outside, [], [allowed]),
      (error) => error instanceof ProjectAccessDeniedError
        && error.code === "PROJECT_ACCESS_DENIED"
        && error.message === "Access denied",
    );
  } finally {
    rmSync(allowed, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a new file that escapes through a symlink is denied", () => {
  const allowed = tempDir("annovibe-proj-link-");
  const outside = tempDir("annovibe-proj-out-");
  try {
    const link = join(allowed, "escape");
    symlinkSync(outside, link);
    assert.throws(
      () => assertProjectPathsAllowed(allowed, [join(link, "MEMORY.md")], [allowed]),
      (error) => error instanceof ProjectAccessDeniedError && error.target.endsWith("MEMORY.md"),
    );
  } finally {
    rmSync(allowed, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("an empty cwd is denied", () => {
  const allowed = tempDir("annovibe-proj-empty-");
  try {
    assert.throws(
      () => assertProjectPathsAllowed("", [], [allowed]),
      (error) => error instanceof ProjectAccessDeniedError,
    );
  } finally {
    rmSync(allowed, { recursive: true, force: true });
  }
});

test("project write routes use the shared boundary", () => {
  const fileAccess = readFileSync(join(root, "lib/file-access.ts"), "utf8");
  assert.match(fileAccess, /export async function assertProjectWriteAllowed/);
  assert.match(fileAccess, /export async function isProjectCwdAllowed/);
  assert.equal(fileAccess.split("getAllowedFileRoots()").length > 2, true);
  const assertBody = fileAccess.slice(fileAccess.indexOf("export async function assertProjectWriteAllowed"));
  const nextExport = assertBody.indexOf("\nexport ", 1);
  const fn = nextExport === -1 ? assertBody : assertBody.slice(0, nextExport);
  assert.equal(fn.split("getAllowedFileRoots()").length - 1, 1);
  assert.equal(/\bstartsWith\s*\(/.test(fn), false);

  const routes = [
    "app/api/skills/install/route.ts",
    "app/api/im/project/route.ts",
    "app/api/plot-kernels/route.ts",
    "app/api/memory/promote/route.ts",
    "app/api/apps/route.ts",
  ];
  for (const route of routes) {
    const source = readFileSync(join(root, route), "utf8");
    assert.match(source, /assertProjectWriteAllowed/, route);
    assert.match(source, /ProjectAccessDeniedError/, route);
    assert.match(source, /status: 403/, route);
  }
});

test("nested new directories stay inside an allowed root", () => {
  const dir = tempDir("annovibe-proj-nest-");
  try {
    mkdirSync(join(dir, ".pi"));
    assert.doesNotThrow(() => assertProjectPathsAllowed(dir, [join(dir, ".pi", "warmplot.json")], [dir]));
    assert.doesNotThrow(() => assertProjectPathsAllowed(dir, [join(dir, ".annovibe", "im.json")], [dir]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
