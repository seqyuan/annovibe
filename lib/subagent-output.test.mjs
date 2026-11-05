import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const {
  OUTPUT_TAIL_MAX_BYTES,
  matchOutputArtifactName,
  outputArtifactCandidates,
  readOutputTail,
} = await import("./subagent-output.ts");

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-output-"));
after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

let counter = 0;

/** Write a file under the throwaway root; every call gets a fresh path. */
function writeFile(name, content) {
  const file = join(ROOT, `${counter++}-${name}`);
  writeFileSync(file, content);
  return file;
}

test("a file smaller than the window is returned in full and not truncated", () => {
  const body = "# Report\n\nAll checks passed.\n";
  const file = writeFile("small_output.md", body);
  const tail = readOutputTail(file, 4096);
  assert.deepEqual(tail, {
    text: body,
    truncated: false,
    bytes: Buffer.byteLength(body),
  });
});

test("a file larger than the window keeps the tail and reports the whole size", () => {
  const head = "A".repeat(5000);
  const tailText = "THE END\n";
  const file = writeFile("large_output.md", `${head}${tailText}`);
  const size = Buffer.byteLength(head) + Buffer.byteLength(tailText);

  const tail = readOutputTail(file, 100);
  assert.ok(tail);
  assert.equal(tail.truncated, true);
  // `bytes` is the whole-file size, so a UI can say "last 100 B of 5007 B".
  assert.equal(tail.bytes, size);
  assert.equal(tail.text.length, 100);
  assert.equal(tail.text, `${"A".repeat(92)}${tailText}`);
});

test("a window that starts inside a multi-byte character does not emit U+FFFD", () => {
  // 3-byte characters: every window start is asserted below to land mid-character.
  const body = "早".repeat(100);
  const file = writeFile("utf8_output.md", body);
  const bytes = Buffer.byteLength(body);
  assert.equal(bytes, 300);

  for (const budget of [10, 100, 157, 299]) {
    const tail = readOutputTail(file, budget);
    assert.ok(tail);
    assert.equal(tail.truncated, true);
    assert.ok(!tail.text.includes("\uFFFD"), `budget=${budget} produced U+FFFD`);
    // Every surviving character is intact, and the window starts on a boundary.
    assert.match(tail.text, /^早+$/);
    assert.ok(tail.text.length >= Math.floor((budget - 2) / 3));
  }
});

test("a file that does not exist is null, not a throw", () => {
  assert.equal(readOutputTail(join(ROOT, "definitely-missing_output.md"), 4096), null);
});

test("an empty file is an empty tail with zero bytes", () => {
  const file = writeFile("empty_output.md", "");
  assert.deepEqual(readOutputTail(file, 4096), { text: "", truncated: false, bytes: 0 });
});

test("a non-absolute path throws (programmer error, not a degrade)", () => {
  assert.throws(() => readOutputTail("relative/_output.md", 4096), /absolute path/);
});

test("the window is clamped to the module ceiling and never reads more", () => {
  const body = "x".repeat(OUTPUT_TAIL_MAX_BYTES + 1000);
  const file = writeFile("huge_output.md", body);
  const tail = readOutputTail(file, Number.MAX_SAFE_INTEGER);
  assert.ok(tail);
  assert.equal(tail.text.length, OUTPUT_TAIL_MAX_BYTES);
  assert.equal(tail.bytes, body.length);
  assert.equal(tail.truncated, true);
});

test("artifact names are built only from server-side meta fields", () => {
  assert.deepEqual(
    outputArtifactCandidates({ runId: "abc-123", agent: "reviewer", childIndex: 2 }),
    ["abc-123_reviewer_2_output.md"],
  );
  // Child 0 may be written with or without the index suffix; the indexed form wins.
  assert.deepEqual(
    outputArtifactCandidates({ runId: "abc-123", agent: "reviewer", childIndex: 0 }),
    ["abc-123_reviewer_0_output.md", "abc-123_reviewer_output.md"],
  );
  // A separator can never be part of a name fragment, whatever a meta claims.
  assert.deepEqual(
    outputArtifactCandidates({ runId: "abc-123", agent: "../etc", childIndex: 0 }),
    [],
  );
});

test("matching is equality against the listing, never a path join", () => {
  const listing = ["abc-123_reviewer_output.md", "abc-123_reviewer_1_output.md", "notes.md"];
  assert.equal(
    matchOutputArtifactName(listing, { runId: "abc-123", agent: "reviewer", childIndex: 0 }),
    "abc-123_reviewer_output.md",
  );
  assert.equal(
    matchOutputArtifactName(listing, { runId: "abc-123", agent: "reviewer", childIndex: 1 }),
    "abc-123_reviewer_1_output.md",
  );
  // A run whose name merely shares a prefix must not match.
  assert.equal(
    matchOutputArtifactName(listing, { runId: "abc", agent: "123_reviewer", childIndex: 0 }),
    null,
  );
});
