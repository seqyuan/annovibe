import assert from "node:assert/strict";
import test from "node:test";

const {
  classifyPromptAdmission,
  isSilentAdmissionCancel,
  PromptAdmissionError,
  isPromptAdmissionError,
} = await import("./prompt-admission.ts");

const base = { runId: 7, activeRunId: 7, abortedRunId: 0, alive: true };

test("an untouched reservation proceeds", () => {
  assert.equal(classifyPromptAdmission(base), "proceed");
  // An older abort must not cancel a newer run.
  assert.equal(classifyPromptAdmission({ ...base, abortedRunId: 6 }), "proceed");
});

test("abort during the admission window cancels the reserved run", () => {
  assert.equal(classifyPromptAdmission({ ...base, abortedRunId: 7 }), "aborted");
});

test("a destroyed wrapper cancels the run even if abort also landed", () => {
  assert.equal(classifyPromptAdmission({ ...base, alive: false }), "destroyed");
  assert.equal(classifyPromptAdmission({ ...base, alive: false, abortedRunId: 7 }), "destroyed");
});

test("a released reservation is superseded, not silently accepted", () => {
  assert.equal(classifyPromptAdmission({ ...base, activeRunId: null }), "superseded");
  assert.equal(classifyPromptAdmission({ ...base, activeRunId: 8 }), "superseded");
  // Abort is the reason when both happened: finishPromptRun clears the id on
  // the abort path too, and "superseded" would hide why.
  assert.equal(classifyPromptAdmission({ ...base, activeRunId: null, abortedRunId: 7 }), "aborted");
});

test("only user-requested cancellations are silent", () => {
  assert.equal(isSilentAdmissionCancel("aborted"), true);
  assert.equal(isSilentAdmissionCancel("destroyed"), true);
  assert.equal(isSilentAdmissionCancel("superseded"), false);
  assert.equal(isSilentAdmissionCancel("proceed"), false);
});

test("the error carries a closed verdict and a path-free message", () => {
  for (const verdict of ["aborted", "superseded", "destroyed"]) {
    const error = new PromptAdmissionError(verdict);
    assert.equal(error.verdict, verdict);
    assert.equal(error.code, "PROMPT_ADMISSION_CANCELLED");
    assert.equal(isPromptAdmissionError(error), true);
    assert.ok(error.message.length > 0);
    assert.ok(!error.message.includes("/"));
  }
  assert.equal(isPromptAdmissionError(new Error("nope")), false);
  assert.equal(isPromptAdmissionError(null), false);
  // Cross-realm / structured-cloned shape still classifies.
  assert.equal(isPromptAdmissionError({ code: "PROMPT_ADMISSION_CANCELLED" }), true);
});