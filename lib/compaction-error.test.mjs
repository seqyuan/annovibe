import assert from "node:assert/strict";
import test from "node:test";

const { CompactionError, classifyCompactionError, isCompactionError } = await import("./compaction-error.ts");

test("classifyCompactionError maps 'already compacted'", () => {
  const error = classifyCompactionError(new Error("Session was ALREADY COMPACTED, nothing to do"));
  assert.equal(error.reason, "already-compacted");
  assert.equal(error.message, "This session has already been compacted");
  assert.equal(error.code, "COMPACTION_ERROR");
  assert.equal(error.name, "CompactionError");
  assert.ok(error instanceof CompactionError);
  assert.ok(isCompactionError(error));
});

test("classifyCompactionError maps 'too small' / 'nothing to compact' / 'too short'", () => {
  for (const message of [
    "Conversation is too small to summarize",
    "There is nothing to compact",
    "History is Too Short",
  ]) {
    const error = classifyCompactionError(new Error(message));
    assert.equal(error.reason, "too-short", message);
    assert.equal(error.message, "Conversation is too short to compact");
  }
});

test("classifyCompactionError maps 'cancelled' / 'abort'", () => {
  for (const message of ["Compaction cancelled by user", "operation aborted", "Compaction ABORTED"]) {
    const error = classifyCompactionError(new Error(message));
    assert.equal(error.reason, "cancelled", message);
    assert.equal(error.message, "Compaction was cancelled");
  }
});

test("classifyCompactionError keeps 'already compacted' ahead of the other branches", () => {
  // "already compacted" wins over a message that also mentions "too short" and "abort".
  assert.equal(
    classifyCompactionError(new Error("already compacted (too short to abort)")).reason,
    "already-compacted",
  );
  // "too short" wins over "abort" when both are present.
  assert.equal(classifyCompactionError(new Error("too short, aborting")).reason, "too-short");
});

test("classifyCompactionError falls back to 'failed' and keeps the original message", () => {
  const error = classifyCompactionError(new Error("provider returned 500"));
  assert.equal(error.reason, "failed");
  assert.equal(error.message, "provider returned 500");
});

test("classifyCompactionError handles non-Error input", () => {
  const fromString = classifyCompactionError("network down");
  assert.equal(fromString.reason, "failed");
  assert.equal(fromString.message, "network down");

  const fromObject = classifyCompactionError({ message: "ignored" });
  assert.equal(fromObject.reason, "failed");
  assert.equal(fromObject.message, "[object Object]");
});

test("classifyCompactionError uses a fallback message only for an empty message", () => {
  for (const input of [new Error(""), ""]) {
    const error = classifyCompactionError(input);
    assert.equal(error.reason, "failed");
    assert.equal(error.message, "Compaction failed");
  }
  // `String(undefined)` is non-empty, so the raw text wins over the fallback.
  assert.equal(classifyCompactionError(undefined).message, "undefined");
  assert.equal(classifyCompactionError(null).message, "null");
});

test("isCompactionError accepts the code shape without a class instance", () => {
  assert.equal(isCompactionError({ code: "COMPACTION_ERROR" }), true);
  assert.equal(isCompactionError(new CompactionError("failed", "x")), true);
  assert.equal(isCompactionError(new Error("x")), false);
  assert.equal(isCompactionError(null), false);
  assert.equal(isCompactionError(undefined), false);
});
