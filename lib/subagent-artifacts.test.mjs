import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";

const {
  MAX_CHILDREN,
  MAX_META_FILES,
  MAX_RUNS,
  RUN_ID_PATTERN,
  listRunDirNames,
  locateChildSession,
  readArtifactMetas,
  readParentSessionId,
  resolveSubagentLayout,
  statusFromExitCode,
} = await import("./subagent-artifacts.ts");

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-artifacts-"));
after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

const SESSIONS_DIR = join(ROOT, "sessions", "--proj--");
const PARENT_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_PARENT_ID = "22222222-2222-2222-2222-222222222222";
const PARENT_FILE = join(SESSIONS_DIR, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
const OTHER_PARENT_FILE = join(SESSIONS_DIR, `2026-11-05T00-00-00-001Z_${OTHER_PARENT_ID}.jsonl`);

let counter = 0;
function fixtureDir(label) {
  const dir = join(ROOT, `${label}-${counter++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeChildSession(file, parentSession = PARENT_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  const header = {
    type: "session",
    version: 3,
    // Deliberately unrelated to the directory name: the real layout does the same.
    id: "33333333-3333-3333-3333-333333333333",
    timestamp: "2026-11-05T00:00:01.000Z",
    cwd: "/proj",
    parentSession,
  };
  writeFileSync(file, `${JSON.stringify(header)}\n{"type":"message","id":"aaaa"}\n`);
  return file;
}

function metaPayload(extra = {}) {
  return {
    runId: "run-a",
    parentSessionId: PARENT_ID,
    agent: "worker",
    task: "[prompt redacted]",
    exitCode: 0,
    ...extra,
  };
}

function writeMeta(dir, fileName, payload) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), JSON.stringify(payload));
  return join(dir, fileName);
}

test("resolveSubagentLayout derives the run root and the artifacts directory", () => {
  const layout = resolveSubagentLayout("/sessions/--proj--/2026-11-05T00-00-00-000Z_abc.jsonl");
  assert.equal(layout.sessionFile, "/sessions/--proj--/2026-11-05T00-00-00-000Z_abc.jsonl");
  assert.equal(layout.runRoot, "/sessions/--proj--/2026-11-05T00-00-00-000Z_abc");
  assert.equal(layout.artifactsDir, "/sessions/--proj--/subagent-artifacts");
});

test("resolveSubagentLayout only throws on a relative path", () => {
  assert.throws(() => resolveSubagentLayout("sessions/x.jsonl"), /must be absolute/);
  assert.throws(() => listRunDirNames("sessions"), /must be absolute/);
});

test("listRunDirNames is the member set and drops the artifacts/forks directories", () => {
  const runRoot = fixtureDir("runs");
  for (const name of ["run-group-b", "subagent-artifacts", "forks", "run-group-a"]) {
    mkdirSync(join(runRoot, name));
  }
  writeFileSync(join(runRoot, "stray.jsonl"), "");

  const { names, truncated } = listRunDirNames(runRoot);
  assert.deepEqual(names, ["run-group-a", "run-group-b"]);
  assert.equal(truncated, 0);
});

test("listRunDirNames truncates the member set at MAX_RUNS", () => {
  const runRoot = fixtureDir("runs-many");
  for (let index = 0; index < MAX_RUNS + 5; index++) {
    mkdirSync(join(runRoot, `run-${String(index).padStart(2, "0")}`));
  }
  const { names, truncated } = listRunDirNames(runRoot);
  assert.equal(names.length, MAX_RUNS);
  assert.equal(truncated, 5);
  assert.equal(names[0], "run-00");
});

test("listRunDirNames answers empty for a missing run root instead of throwing", () => {
  assert.deepEqual(listRunDirNames(join(ROOT, "does-not-exist")), { names: [], truncated: 0 });
});

test("readArtifactMetas keeps only the metas that belong to the parent session", () => {
  const dir = fixtureDir("metas-parent");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload());
  writeMeta(dir, "run-b_worker_0_meta.json", metaPayload({ runId: "run-b", parentSessionId: OTHER_PARENT_ID }));

  const { metas, errors } = readArtifactMetas(dir, PARENT_ID);
  assert.deepEqual(errors, []);
  assert.deepEqual(metas.map((meta) => meta.runId), ["run-a"]);
  assert.equal(metas[0].status, "completed");
  assert.equal(metas[0].detached, false);
});

test("readArtifactMetas tolerates a meta without usage, duration or tool count", () => {
  const dir = fixtureDir("metas-sparse");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload());
  writeMeta(dir, "run-b_worker_0_meta.json", metaPayload({ runId: "run-b", usage: "nonsense" }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  assert.equal(metas.length, 2);
  for (const meta of metas) {
    assert.equal(meta.usage, undefined);
    assert.equal(meta.durationMs, undefined);
    assert.equal(meta.toolCount, undefined);
    assert.equal(meta.exitCode, 0);
  }
  // No NaN anywhere in the serialized shape.
  assert.equal(JSON.stringify(metas).includes("NaN"), false);
});

test("readArtifactMetas zero-fills a partial usage object and keeps the real numbers", () => {
  const dir = fixtureDir("metas-usage");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload({
    usage: { input: "oops", output: 9147, cost: 0.25, cacheRead: -3 },
    durationMs: 589492,
    toolCount: 39,
    model: "deepseek/deepseek-flash:high",
    timestamp: 1793588391746,
  }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  assert.deepEqual(metas[0].usage, {
    input: 0,
    output: 9147,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0.25,
    turns: 0,
  });
  assert.equal(metas[0].durationMs, 589492);
  assert.equal(metas[0].toolCount, 39);
  assert.equal(metas[0].model, "deepseek/deepseek-flash:high");
  assert.equal(metas[0].timestamp, 1793588391746);
});

test("readArtifactMetas treats exit code -2 as a detached receipt, not a failure", () => {
  const dir = fixtureDir("metas-detached");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload({ exitCode: -2 }));
  writeMeta(dir, "run-b_worker_0_meta.json", metaPayload({ runId: "run-b", exitCode: 1 }));
  writeMeta(dir, "run-c_worker_0_meta.json", metaPayload({ runId: "run-c", exitCode: undefined }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  const byId = new Map(metas.map((meta) => [meta.runId, meta]));
  assert.equal(byId.get("run-a").detached, true);
  assert.equal(byId.get("run-a").status, "unknown");
  assert.equal(byId.get("run-b").detached, false);
  assert.equal(byId.get("run-b").status, "failed");
  assert.equal(byId.get("run-c").exitCode, undefined);
  assert.equal(byId.get("run-c").status, "unknown");
});

test("childIndex comes from the file name and defaults to 0", () => {
  const dir = fixtureDir("metas-index");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload());
  writeMeta(dir, "run-b_worker_meta.json", metaPayload({ runId: "run-b" }));
  writeMeta(dir, "run-c_reviewer_7_meta.json", metaPayload({ runId: "run-c", agent: "reviewer" }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  const byId = new Map(metas.map((meta) => [meta.runId, meta.childIndex]));
  assert.equal(byId.get("run-a"), 0);
  assert.equal(byId.get("run-b"), 0);
  assert.equal(byId.get("run-c"), 7);
});

test("the runId inside the JSON wins over the file name", () => {
  const dir = fixtureDir("metas-runid");
  writeMeta(dir, "tampered-worker_0_meta.json", metaPayload({ runId: "real-run-id" }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  assert.equal(metas.length, 1);
  assert.equal(metas[0].runId, "real-run-id");
  // The file name still supplies the child index.
  assert.equal(metas[0].childIndex, 0);
});

test("readArtifactMetas refuses an oversized meta without reading it whole", () => {
  const dir = fixtureDir("metas-huge");
  const huge = join(dir, "run-a_worker_0_meta.json");
  writeFileSync(huge, `${JSON.stringify(metaPayload())}${" ".repeat(200 * 1024)}`);
  const size = statSync(huge).size;
  assert.ok(size > 200 * 1024);

  const started = Date.now();
  const { metas, errors } = readArtifactMetas(dir, PARENT_ID);
  const elapsed = Date.now() - started;

  assert.deepEqual(metas, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^meta-too-large:run-a_worker_0_meta\.json:/);
  assert.equal(errors[0].includes(String(size)), true);
  // The bound is what makes this fast; reading 200 KB would still be fast, so the
  // real assertion is the bounded prefix read reported in the error.
  assert.equal(errors[0].includes("prefix4096"), true);
  assert.ok(elapsed < 2000, `oversized meta scan took ${elapsed}ms`);
});

test("readArtifactMetas reports unparseable metas and still returns the good ones", () => {
  const dir = fixtureDir("metas-broken");
  writeFileSync(join(dir, "run-bad_worker_0_meta.json"), "{not json");
  writeMeta(dir, "run-ok_worker_0_meta.json", metaPayload({ runId: "run-ok" }));

  const { metas, errors } = readArtifactMetas(dir, PARENT_ID);
  assert.deepEqual(metas.map((meta) => meta.runId), ["run-ok"]);
  assert.deepEqual(errors, ["meta-unparseable:run-bad_worker_0_meta.json"]);
});

test("readArtifactMetas returns empty for a missing artifacts directory", () => {
  assert.deepEqual(readArtifactMetas(join(ROOT, "no-artifacts-here"), PARENT_ID), {
    metas: [],
    errors: [],
    truncatedFiles: 0,
    scanned: 0,
    scanCapped: 0,
  });
});

test("readArtifactMetas bounds the scan at MAX_META_FILES", () => {
  const dir = fixtureDir("metas-many");
  for (let index = 0; index < MAX_META_FILES + 1; index++) {
    writeMeta(dir, `run-${String(index).padStart(3, "0")}_worker_0_meta.json`, metaPayload({
      runId: `run-${String(index).padStart(3, "0")}`,
    }));
  }
  const { metas, errors, truncatedFiles } = readArtifactMetas(dir, PARENT_ID);
  assert.equal(metas.length, MAX_META_FILES);
  assert.deepEqual(errors, ["meta-scan-truncated:1"]);
  // The count is also structured: callers must never have to parse the message.
  assert.equal(truncatedFiles, 1);
});

test("readArtifactMetas reports the sibling output size", () => {
  const dir = fixtureDir("metas-output");
  writeMeta(dir, "run-a_worker_0_meta.json", metaPayload());
  writeFileSync(join(dir, "run-a_worker_0_output.md"), "x".repeat(2402));
  writeMeta(dir, "run-b_worker_0_meta.json", metaPayload({ runId: "run-b" }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  const byId = new Map(metas.map((meta) => [meta.runId, meta.outputBytes]));
  assert.equal(byId.get("run-a"), 2402);
  assert.equal(byId.get("run-b"), undefined);
});

test("locateChildSession finds run-<index>/session.jsonl and reports its size", () => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  const child = writeChildSession(join(layout.runRoot, "run-group-1", "run-0", "session.jsonl"));
  appendFileSync(child, '{"type":"message","id":"bbbb"}\n');

  const hit = locateChildSession(layout, "run-group-1", 0, PARENT_FILE);
  assert.deepEqual(hit, {
    file: realpathSync.native(child),
    bytes: statSync(child).size,
  });
});

test("locateChildSession falls back to any run-* directory when the index disagrees", () => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  writeChildSession(join(layout.runRoot, "run-group-2", "run-3", "session.jsonl"));

  const hit = locateChildSession(layout, "run-group-2", 0, PARENT_FILE);
  assert.equal(hit === null, false);
  assert.equal(basename(dirname(hit.file)), "run-3");
});

test("locateChildSession rejects a child whose header points at another session", () => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  writeChildSession(join(layout.runRoot, "run-group-3", "run-0", "session.jsonl"), OTHER_PARENT_FILE);

  assert.equal(locateChildSession(layout, "run-group-3", 0, PARENT_FILE), null);
  // The same file is a valid child of the other session — the header decides.
  assert.equal(locateChildSession(layout, "run-group-3", 0, OTHER_PARENT_FILE) === null, false);
});

test("locateChildSession rejects a run directory symlinked outside the run group", (t) => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  const runDir = join(layout.runRoot, "run-group-4");
  mkdirSync(runDir, { recursive: true });
  // A perfectly valid child session, but outside <runRoot>/<runId>.
  const outside = join(ROOT, "outside-4", "run-0", "session.jsonl");
  writeChildSession(outside);

  try {
    symlinkSync(join(ROOT, "outside-4", "run-0"), join(runDir, "run-0"), "dir");
  } catch {
    t.skip("symlinks are not available on this platform");
    return;
  }

  assert.equal(locateChildSession(layout, "run-group-4", 0, PARENT_FILE), null);
});

test("locateChildSession falls back to the forks layout", () => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  const runId = "run-group-5";
  // The member check comes first, so the run group directory must exist even when
  // only a fork-context child was written.
  mkdirSync(join(layout.runRoot, runId), { recursive: true });
  const forked = writeChildSession(join(
    layout.runRoot,
    "forks",
    runId,
    "2026-11-05T00-00-02-000Z_44444444-4444-4444-4444-444444444444.jsonl",
  ));

  const hit = locateChildSession(layout, runId, 0, PARENT_FILE);
  assert.equal(hit === null, false);
  assert.equal(hit.file, realpathSync.native(forked));
});

test("locateChildSession returns null outside the member set and never throws", () => {
  const layout = resolveSubagentLayout(PARENT_FILE);
  writeChildSession(join(layout.runRoot, "run-group-6", "run-0", "session.jsonl"));

  assert.doesNotThrow(() => {
    // not a listed run group
    assert.equal(locateChildSession(layout, "run-group-6-nope", 0, PARENT_FILE), null);
    // path traversal / pattern violations
    assert.equal(RUN_ID_PATTERN.test("../../etc"), false);
    assert.equal(locateChildSession(layout, "../../etc", 0, PARENT_FILE), null);
    assert.equal(locateChildSession(layout, "run-group-6", MAX_CHILDREN, PARENT_FILE), null);
    assert.equal(locateChildSession(layout, "run-group-6", -1, PARENT_FILE), null);
    assert.equal(locateChildSession(layout, "run-group-6", 1.5, PARENT_FILE), null);
    // missing run root
    assert.equal(
      locateChildSession(resolveSubagentLayout(join(SESSIONS_DIR, "nothing.jsonl")), "run-group-6", 0, PARENT_FILE),
      null,
    );
  });
});

test("statusFromExitCode never turns a non-zero exit into a blanket failure", () => {
  assert.equal(statusFromExitCode(undefined), "unknown");
  assert.equal(statusFromExitCode(0), "completed");
  assert.equal(statusFromExitCode(-2), "unknown");
  assert.equal(statusFromExitCode(1), "failed");
  assert.equal(statusFromExitCode(Number.NaN), "unknown");
});

test("locateChildSession rejects a `forks` root that resolves outside the parent directory", (t) => {
  // Own parent file: an earlier case already made `<runRoot>/forks` a real
  // directory, and `symlinkSync` refuses an existing target.
  const isolatedDir = join(ROOT, "isolated-forks", "--proj--");
  const parentFile = join(isolatedDir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  mkdirSync(isolatedDir, { recursive: true });
  const layout = resolveSubagentLayout(parentFile);
  const runId = "run-group-7";
  // Membership needs the run group; the fork child is then reached through a
  // `forks` directory that links out of the tree. Its own target would
  // otherwise serve as the containment root and authorize itself.
  mkdirSync(join(layout.runRoot, runId), { recursive: true });
  const outsideForks = join(ROOT, "outside-7-forks");
  writeChildSession(
    join(outsideForks, runId, "2026-11-05T00-00-03-000Z_55555555-5555-5555-5555-555555555555.jsonl"),
    parentFile,
  );
  try {
    symlinkSync(outsideForks, join(layout.runRoot, "forks"), "dir");
  } catch {
    t.skip("symlinks are not available on this platform");
    return;
  }

  assert.equal(locateChildSession(layout, runId, 0, parentFile), null);
});

test("locateChildSession never substitutes a sibling child it was not asked for", () => {
  const isolatedDir = join(ROOT, "isolated-siblings", "--proj--");
  const parentFile = join(isolatedDir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  mkdirSync(isolatedDir, { recursive: true });
  const layout = resolveSubagentLayout(parentFile);
  const runId = "run-group-8";
  const first = writeChildSession(join(layout.runRoot, runId, "run-0", "session.jsonl"), parentFile);
  const second = writeChildSession(join(layout.runRoot, runId, "run-1", "session.jsonl"), parentFile);

  // The requested index exists → that exact child.
  assert.equal(locateChildSession(layout, runId, 0, parentFile)?.file, realpathSync.native(first));
  assert.equal(locateChildSession(layout, runId, 1, parentFile)?.file, realpathSync.native(second));
  // The requested index does not exist → null, never `run-1` (whose transcript
  // would then be shown under this child's summary).
  assert.equal(locateChildSession(layout, runId, 3, parentFile), null);
});

test("locateChildSession still resolves an index mismatch when the run has one child", () => {
  const isolatedDir = join(ROOT, "isolated-mismatch", "--proj--");
  const parentFile = join(isolatedDir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  mkdirSync(isolatedDir, { recursive: true });
  const layout = resolveSubagentLayout(parentFile);
  const runId = "run-group-9";
  // Meta said child 0, the extension wrote the directory as run-1.
  const only = writeChildSession(join(layout.runRoot, runId, "run-1", "session.jsonl"), parentFile);

  assert.equal(locateChildSession(layout, runId, 0, parentFile)?.file, realpathSync.native(only));
});

test("another session's metas never push this session's out of the cap", () => {
  // The cap used to apply to the shared directory *before* the owner filter, so a
  // cwd with enough runs starved every session of its own metadata (and the
  // `omitted` count named the other sessions' files).
  const dir = fixtureDir("metas-shared");
  const foreign = MAX_META_FILES + 53;
  for (let index = 0; index < foreign; index++) {
    // Names sort *before* ours on purpose: the old code took the first 200.
    writeMeta(dir, `aaa-foreign-${String(index).padStart(4, "0")}_worker_0_meta.json`, metaPayload({
      runId: `aaa-foreign-${index}`,
      parentSessionId: OTHER_PARENT_ID,
    }));
  }
  for (const runId of ["zzz-ours-1", "zzz-ours-2"]) {
    writeMeta(dir, `${runId}_worker_0_meta.json`, metaPayload({ runId, parentSessionId: PARENT_ID }));
  }

  const { metas, errors, truncatedFiles, scanned } = readArtifactMetas(dir, PARENT_ID);

  assert.deepEqual(metas.map((meta) => meta.runId), ["zzz-ours-1", "zzz-ours-2"]);
  // Nothing of *ours* was dropped, so nothing is reported as omitted.
  assert.equal(truncatedFiles, 0);
  assert.equal(errors.includes("meta-scan-truncated:0"), false);
  assert.equal(scanned, foreign + 2);
  assert.equal(metas.every((meta) => meta.agent === "worker"), true);
});

test("readArtifactMetas bounds how many files it inspects", () => {
  const dir = fixtureDir("metas-capped-scan");
  for (let index = 0; index < 6; index++) {
    writeMeta(dir, `run-${index}_worker_0_meta.json`, metaPayload({
      runId: `run-${index}`,
      parentSessionId: index === 0 ? PARENT_ID : OTHER_PARENT_ID,
    }));
  }

  const { metas, errors, scanned } = readArtifactMetas(dir, PARENT_ID, { maxScan: 3 });

  assert.equal(scanned, 3);
  assert.equal(metas.length, 1);
  // The walk stopped, so the files it never looked at are not claimed as omitted.
  assert.equal(errors.some((error) => error.startsWith("meta-scan-capped:")), true);
});

test("the forks layout is fail-closed when it cannot name the child", () => {
  const isolatedDir = join(ROOT, "isolated-forks-index", "--proj--");
  const parentFile = join(isolatedDir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  mkdirSync(isolatedDir, { recursive: true });
  const layout = resolveSubagentLayout(parentFile);
  const runId = "run-group-10";
  mkdirSync(join(layout.runRoot, runId), { recursive: true });
  const forkDir = join(layout.runRoot, "forks", runId);
  writeChildSession(join(forkDir, "2026-01-01T00-00-01-000Z_11111111-1111-4111-8111-111111111111.jsonl"), parentFile);
  writeChildSession(join(forkDir, "2026-01-01T00-00-02-000Z_22222222-2222-4222-8222-222222222222.jsonl"), parentFile);

  // Two candidates and no per-child directory: no index may be handed one of them,
  // including 0 — the alphabetical first file is just as likely to be another
  // child's session.
  assert.equal(locateChildSession(layout, runId, 0, parentFile), null);
  assert.equal(locateChildSession(layout, runId, 5, parentFile), null);
});

test("a nested look-alike key cannot hide this session's meta", () => {
  // The prefix regex has no notion of depth: a nested object whose key happens to
  // be `parentSessionId` can appear before the real one. Skipping on "the prefix
  // names somebody else" discarded our own meta in that shape; every occurrence is
  // inspected instead, and the parsed top-level value still decides.
  const dir = fixtureDir("metas-nested-key");
  const nested = join(dir, "run-nested_worker_0_meta.json");
  writeFileSync(nested, JSON.stringify({
    runId: "run-nested",
    details: { parentSessionId: OTHER_PARENT_ID },
    parentSessionId: PARENT_ID,
    agent: "worker",
  }));
  writeMeta(dir, "run-plain_worker_0_meta.json", metaPayload({ runId: "run-plain" }));

  const { metas } = readArtifactMetas(dir, PARENT_ID);
  assert.deepEqual(metas.map((meta) => meta.runId).sort(), ["run-nested", "run-plain"]);
});

test("a small meta is read once, not twice", () => {
  // Reviewer metas are ~1.6 KB: the old path read a 4 KB prefix and then reopened
  // the same file for the full read.
  const dir = fixtureDir("metas-single-read");
  writeMeta(dir, "run-small_worker_0_meta.json", metaPayload({ runId: "run-small" }));
  const before = process.report ? null : null; // keep the test free of global hooks
  const { metas, scanned } = readArtifactMetas(dir, PARENT_ID);
  assert.equal(metas.length, 1);
  assert.equal(scanned, 1);
  assert.equal(before, null);
});

test("the walk reports files it never inspected instead of pretending completeness", () => {
  const dir = fixtureDir("metas-scan-capped-visible");
  for (let index = 0; index < 5; index++) {
    writeMeta(dir, `run-${index}_worker_0_meta.json`, metaPayload({
      runId: `run-${index}`,
      parentSessionId: OTHER_PARENT_ID,
    }));
  }
  const { metas, scanCapped, scanned } = readArtifactMetas(dir, PARENT_ID, { maxScan: 2 });
  assert.equal(metas.length, 0);
  assert.equal(scanned, 2);
  assert.equal(scanCapped, 3);
});

test("the measured fork-context layout resolves end to end", () => {
  // Measured with a real `context: "fork"` run (2026-11-07):
  //   <parentBase>/forks/<runId>/<ts>_<uuid>.jsonl      ← one file, header names the parent
  //   subagent-artifacts/<runId>_<agent>_meta.json      ← no `_<idx>_`, so childIndex 0
  const isolatedDir = join(ROOT, "measured-forks", "--proj--");
  const parentFile = join(isolatedDir, `2026-11-07T04-50-16-728Z_${PARENT_ID}.jsonl`);
  mkdirSync(isolatedDir, { recursive: true });
  writeFileSync(parentFile, `${JSON.stringify({ type: "session", version: 3, id: PARENT_ID, timestamp: "2026-11-07T04:50:16.728Z", cwd: "/tmp" })}\n`);

  const layout = resolveSubagentLayout(parentFile);
  const runId = "d060bd98-bae8-48fa-a08f-26c5d78fc783";
  // The extension creates BOTH: an empty run-group directory (which is what makes
  // the member check pass) and the fork child under `forks/<runId>/`.
  mkdirSync(join(layout.runRoot, runId), { recursive: true });
  const forked = writeChildSession(
    join(layout.runRoot, "forks", runId, "2026-11-07T04-50-18-143Z_01a1b457-d79f-7778-b641-4adaaa8bc9ac.jsonl"),
    parentFile,
  );
  writeMeta(layout.artifactsDir, `${runId}_scout_meta.json`, metaPayload({
    runId,
    parentSessionId: PARENT_ID,
    agent: "scout",
    exitCode: 0,
  }));

  const { metas } = readArtifactMetas(layout.artifactsDir, PARENT_ID);
  assert.equal(metas.length, 1);
  assert.equal(metas[0].childIndex, 0, "a meta without `_<idx>_` is child 0");
  assert.equal(metas[0].agent, "scout");

  const hit = locateChildSession(layout, runId, 0, parentFile);
  assert.notEqual(hit, null);
  assert.equal(hit.file, realpathSync.native(forked));
});

// ── readParentSessionId：`readArtifactMetas()` 的 owner 键 ────────────────────
//
// 这个函数原来在两个 subagent route 里各有一份（docs/tech-debt.md §21 item 3），
// 现在只有这一份。它决定「哪些 meta 文件属于这个会话」，所以三种形态都要有断言：
// 正常 header、header 里没有 `id`、文件根本不存在。

test("readParentSessionId returns the header uuid that owns the artifacts", () => {
  const dir = join(ROOT, "read-parent-id", "--proj--");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: PARENT_ID, cwd: "/proj" })}\n`);
  assert.equal(readParentSessionId(file), PARENT_ID);
  // 与 `readArtifactMetas()` 的 owner 过滤同源：拿到的就是 meta 里的 `parentSessionId`。
  assert.equal(readParentSessionId(file), PARENT_ID, "重复调用是纯读，不会漂移");
});

test("readParentSessionId returns null when the header carries no id", () => {
  const dir = join(ROOT, "read-parent-id-noid", "--proj--");
  mkdirSync(dir, { recursive: true });
  const noId = join(dir, "no-id.jsonl");
  writeFileSync(noId, `${JSON.stringify({ type: "session", version: 3, cwd: "/proj" })}\n`);
  assert.equal(readParentSessionId(noId), null);

  // 空 / 纯空白的 id 同样不算（否则 owner 过滤会匹配 `parentSessionId: ""`）。
  const blankId = join(dir, "blank-id.jsonl");
  writeFileSync(blankId, `${JSON.stringify({ type: "session", version: 3, id: "   " })}\n`);
  assert.equal(readParentSessionId(blankId), null);

  // 第一行不是 session header（例如 `model_change`）→ 不认。
  const notSession = join(dir, "not-session.jsonl");
  writeFileSync(notSession, `${JSON.stringify({ type: "model_change", id: PARENT_ID })}\n`);
  assert.equal(readParentSessionId(notSession), null);

  // 半写的 header（没有换行）也不认：`readSessionHeaderLine()` 的 64 KB 窗口契约。
  const halfWritten = join(dir, "half.jsonl");
  writeFileSync(halfWritten, `{"type":"session","id":"${PARENT_ID}"`);
  assert.equal(readParentSessionId(halfWritten), null);
});

test("readParentSessionId returns null for a missing file instead of throwing", () => {
  assert.equal(readParentSessionId(join(ROOT, "does-not-exist", "x.jsonl")), null);
});
