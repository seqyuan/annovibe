import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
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

// ── the agent dir is never a workspace (2026-12-02 review) ─────────────────
//
// AGENTS.md said "the file-access roots do not include ~/.pi/agent", but a root
// is not the only way a path becomes reachable: the project picker can make a
// **parent** of it a root ($HOME is a common workspace), and then auth.json /
// web-auth.json / models.json sit inside an allowed root. These cases pin the
// deny at the access layer, with an explicit positive control so a function
// that simply denied everything could not pass.

const fileAccess = await import("./file-access.ts");

/** Run `fn` with PI_CODING_AGENT_DIR pointed at `agentDir`, then restore it. */
async function withAgentDir(agentDir, fn) {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fileAccess.invalidateAllowedFileRoots();
  }
}

function agentFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-agent-")));
  const agentDir = join(base, ".pi", "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "auth.json"), '{"providers":{"zenmux":{"apiKey":"secret"}}}\n');
  writeFileSync(join(agentDir, "web-auth.json"), '{"passwordHash":"$2b$10$secret"}\n');
  writeFileSync(join(base, "notes.txt"), "workspace\n");
  return { base, agentDir };
}

test("a file inside the agent dir stays denied even when a parent is an allowed root", async () => {
  const { base, agentDir } = agentFixture();
  try {
    await withAgentDir(agentDir, () => {
      const roots = [base];
      assert.equal(fileAccess.isExistingFilePathAllowed(join(agentDir, "auth.json"), roots), false);
      assert.equal(fileAccess.isExistingFilePathAllowed(join(agentDir, "web-auth.json"), roots), false);
      assert.equal(fileAccess.isFilePathAllowed(join(agentDir, "auth.json"), roots), false);
      assert.equal(fileAccess.isNewFilePathAllowed(join(agentDir, "new.json"), roots), false);
      assert.equal(fileAccess.isFileEntryAllowed(join(agentDir, "auth.json"), roots), false);
      // Positive control: the workspace next to it is still readable.
      assert.equal(fileAccess.isExistingFilePathAllowed(join(base, "notes.txt"), roots), true);
      assert.equal(fileAccess.isNewFilePathAllowed(join(base, "fresh.txt"), roots), true);
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a symlink inside an allowed root cannot reach the agent dir", async () => {
  const { base, agentDir } = agentFixture();
  try {
    symlinkSync(join(agentDir, "auth.json"), join(base, "leak.json"));
    symlinkSync(agentDir, join(base, "agent-link"));
    await withAgentDir(agentDir, () => {
      assert.equal(fileAccess.isExistingFilePathAllowed(join(base, "leak.json"), [base]), false);
      assert.equal(fileAccess.isNewFilePathAllowed(join(base, "agent-link", "new.json"), [base]), false);
      assert.throws(
        () => fileAccess.canonicalizeAuthorizedWritePath(join(base, "agent-link", "new.json"), [base]),
        (error) => error instanceof ProjectAccessDeniedError,
      );
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("allowFileRoot() refuses the agent dir but takes a sibling workspace", async () => {
  const { base, agentDir } = agentFixture();
  const workspace = join(base, "work");
  mkdirSync(workspace);
  try {
    await withAgentDir(agentDir, () => {
      fileAccess.allowFileRoot(agentDir);
      fileAccess.allowFileRoot(workspace);
      const added = fileAccess.getAdditionalAllowedRoots();
      assert.equal(added.has(agentDir.replace(/\\/g, "/")), false);
      assert.equal(added.has(workspace.replace(/\\/g, "/")), true);
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a project cannot be the agent dir (write boundary + cwd question)", async () => {
  const { base, agentDir } = agentFixture();
  try {
    await withAgentDir(agentDir, async () => {
      assert.equal(await fileAccess.isProjectCwdAllowed(agentDir), false);
      assert.equal(fileAccess.isAgentDirTarget(join(agentDir, "sessions", "x.jsonl")), true);
      await assert.rejects(
        () => fileAccess.assertProjectWriteAllowed(agentDir),
        (error) => error instanceof ProjectAccessDeniedError,
      );
      // A sibling project is still fine — the deny is not “deny everything”.
      assert.equal(fileAccess.isAgentDirTarget(join(base, "notes.txt")), false);
      fileAccess.allowFileRoot(base);
      assert.equal(await fileAccess.isProjectCwdAllowed(base), true);
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
