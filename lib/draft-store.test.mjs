import assert from "node:assert/strict";
import test from "node:test";

const { getDraft, setDraft, clearDraft, rekeyDraft } = await import("./draft-store.ts");

test("round-trips a draft", () => {
  setDraft("draft-test-a", { value: "hello" });
  assert.deepEqual(getDraft("draft-test-a"), { value: "hello" });
  clearDraft("draft-test-a");
  assert.equal(getDraft("draft-test-a"), null);
});

test("empty drafts are deleted", () => {
  setDraft("draft-test-b", { value: "x" });
  setDraft("draft-test-b", { value: "" });
  assert.equal(getDraft("draft-test-b"), null);
});

test("missing keys are ignored", () => {
  assert.equal(getDraft(null), null);
  setDraft(undefined, { value: "x" });
  clearDraft("draft-test-never-set");
});

test("rekey moves a placeholder draft to a real session id", () => {
  setDraft("draft-test-new", { value: "pending" });
  rekeyDraft("draft-test-new", "draft-test-real");
  assert.equal(getDraft("draft-test-new"), null);
  assert.deepEqual(getDraft("draft-test-real"), { value: "pending" });
  clearDraft("draft-test-real");
});

test("rekey never overwrites an existing destination draft", () => {
  setDraft("draft-test-from", { value: "old" });
  setDraft("draft-test-to", { value: "new" });
  rekeyDraft("draft-test-from", "draft-test-to");
  assert.deepEqual(getDraft("draft-test-to"), { value: "new" });
  assert.equal(getDraft("draft-test-from"), null);
  clearDraft("draft-test-to");
});
