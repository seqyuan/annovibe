import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const { MAX_SIGNATURE_FILES, artifactsSignature, buildSubagentRunsCacheKey } = await import(
  "./subagent-memo-key.ts"
);

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-memo-key-"));
after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

let counter = 0;

/**
 * One throwaway layout shaped like `~/.pi/agent/sessions/<cwd>/<parent>/…`:
 * a parent session file, a run root, and the flat `subagent-artifacts/` dir the
 * metas and outputs live in.
 */
function makeLayout() {
  const root = join(ROOT, `layout-${counter++}`);
  const runRoot = join(root, "runs");
  const artifactsDir = join(root, "subagent-artifacts");
  mkdirSync(runRoot, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  const sessionFile = join(root, "parent.jsonl");
  writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id: "p", cwd: "/proj" })}\n`);
  return { root, runRoot, artifactsDir, sessionFile, runDirNames: [] };
}

function keyOf(layout) {
  return buildSubagentRunsCacheKey({
    sessionFile: layout.sessionFile,
    runRoot: layout.runRoot,
    artifactsDir: layout.artifactsDir,
    runDirNames: layout.runDirNames,
  });
}

/** Write an artifact, returning its path. The body value controls the byte size. */
function writeArtifact(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

test("an in-place meta rewrite changes the key", () => {
  const layout = makeLayout();
  const name = "run-1_researcher_0_meta.json";
  const path = writeArtifact(layout.artifactsDir, name, '{"runId":"run-1"}');
  const before = keyOf(layout);

  // Same name, same file, different size. `size` is what makes this reliable:
  // two writes inside the same millisecond can leave `mtimeMs` byte-identical
  // (coarse filesystem timestamps, and this test would flake on them), while a
  // re-written meta almost always changes length. The key carries both.
  writeFileSync(path, '{"runId":"run-1","exitCode":0,"agent":"researcher"}');
  const after = keyOf(layout);

  assert.notEqual(after, before, "a same-name rewrite must invalidate the memo");
  assert.equal(after.includes(`${name}:`), true);

  // The signature alone shows it, which is what the route keys the memo on.
  const signature = artifactsSignature(layout.artifactsDir);
  assert.equal(signature.files, 1);
  assert.equal(signature.truncated, 0);
  assert.match(signature.signature, /^run-1_researcher_0_meta\.json:\d+(\.\d+)?:\d+$/);
});

test("adding a meta changes the key", () => {
  const layout = makeLayout();
  writeArtifact(layout.artifactsDir, "run-1_researcher_0_meta.json", "{}");
  const before = keyOf(layout);

  writeArtifact(layout.artifactsDir, "run-2_researcher_0_meta.json", "{}");
  const after = keyOf(layout);

  assert.notEqual(after, before);
  assert.equal(artifactsSignature(layout.artifactsDir).files, 2);
});

test("deleting a meta changes the key", () => {
  const layout = makeLayout();
  const first = writeArtifact(layout.artifactsDir, "run-1_researcher_0_meta.json", "{}");
  writeArtifact(layout.artifactsDir, "run-1_researcher_0_output.md", "done");
  const before = keyOf(layout);

  unlinkSync(first);
  const after = keyOf(layout);

  assert.notEqual(after, before);
  const signature = artifactsSignature(layout.artifactsDir);
  assert.equal(signature.files, 1);
  assert.equal(signature.signature.includes("_meta.json"), false);
});

test("an output-only size change changes the key", () => {
  const layout = makeLayout();
  const path = writeArtifact(layout.artifactsDir, "run-1_researcher_0_output.md", "short");
  const before = keyOf(layout);

  // `*_output.md` is rewritten in place when a child finishes, exactly like a
  // meta: same name, no directory mtime bump, a different body length.
  writeFileSync(path, "a much longer final answer from the child");
  const after = keyOf(layout);

  assert.notEqual(after, before);
});

test("a missing artifacts directory yields an empty signature and does not throw", () => {
  const layout = makeLayout();
  const missing = join(layout.root, "nope");

  assert.deepEqual(artifactsSignature(missing), { signature: "", files: 0, truncated: 0 });

  const first = buildSubagentRunsCacheKey({
    sessionFile: layout.sessionFile,
    runRoot: layout.runRoot,
    artifactsDir: missing,
    runDirNames: [],
  });
  const second = buildSubagentRunsCacheKey({
    sessionFile: layout.sessionFile,
    runRoot: layout.runRoot,
    artifactsDir: missing,
    runDirNames: [],
  });
  // Stable, not empty: a key that changed every call would make the memo useless.
  assert.equal(first, second);
  assert.equal(first.includes("artifacts:0:0:"), true);
});

test("more than MAX_SIGNATURE_FILES artifacts are counted, not fingerprinted", () => {
  const layout = makeLayout();
  const total = MAX_SIGNATURE_FILES + 1;
  for (let i = 0; i < total; i += 1) {
    // Small bodies: this test is about the cap, not about data volume.
    writeArtifact(layout.artifactsDir, `run-${String(i).padStart(3, "0")}_a_0_meta.json`, "{}");
  }
  // Non-matching files must not count at all.
  writeArtifact(layout.artifactsDir, "notes.txt", "ignore me");

  const signature = artifactsSignature(layout.artifactsDir);
  assert.equal(signature.files, total);
  assert.equal(signature.truncated, 1);
  assert.equal(signature.signature.split(",").length, MAX_SIGNATURE_FILES);
  // The dropped name is the last in sort order (`run-200…`), not a random one.
  assert.equal(signature.signature.includes(`run-${String(total - 1).padStart(3, "0")}_`), false);

  // The counts join the key, so even an overflow file's appearance changes it.
  const before = keyOf(layout);
  writeArtifact(layout.artifactsDir, `run-${String(total).padStart(3, "0")}_a_0_meta.json`, "{}");
  assert.notEqual(keyOf(layout), before);
});
