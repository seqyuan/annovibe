import assert from "node:assert/strict";
import test from "node:test";

const { UNTITLED_SESSION_LABEL, sessionDisplayTitle, sessionEditableTitle, sessionFirstMessageTitle } = await import(
  "./session-display.ts"
);

test("the user's own name always wins", () => {
  assert.equal(sessionDisplayTitle({ name: "My analysis", firstMessage: "hello" }), "My analysis");
  assert.equal(sessionDisplayTitle({ name: "  padded  ", firstMessage: "hello" }), "padded");
});

test("otherwise the first user message is the title", () => {
  assert.equal(sessionDisplayTitle({ name: "", firstMessage: "plot the UMAP" }), "plot the UMAP");
});

test("the API placeholder is never shown as a name", () => {
  assert.equal(sessionDisplayTitle({ firstMessage: "(no messages)" }), UNTITLED_SESSION_LABEL);
  assert.equal(sessionDisplayTitle({ name: null, firstMessage: "" }), UNTITLED_SESSION_LABEL);
  assert.equal(sessionDisplayTitle({}), UNTITLED_SESSION_LABEL);
  assert.equal(sessionDisplayTitle(null), "");
  // the regression this guards: the literal string must not leak through
  assert.notEqual(sessionDisplayTitle({ firstMessage: "(no messages)" }), "(no messages)");
});

test("a very long first message is truncated", () => {
  const title = sessionDisplayTitle({ firstMessage: "x".repeat(500) });
  assert.equal(title.length, 80);
});

test("the edit box is not prefilled with the placeholder label", () => {
  assert.equal(sessionEditableTitle({ firstMessage: "(no messages)" }), "");
  assert.equal(sessionEditableTitle({ name: "kept", firstMessage: "(no messages)" }), "kept");
  assert.equal(sessionEditableTitle({ firstMessage: "a prompt" }), "a prompt");
});

test("sessionFirstMessageTitle returns empty for placeholders", () => {
  assert.equal(sessionFirstMessageTitle({ firstMessage: "(no messages)" }), "");
  assert.equal(sessionFirstMessageTitle({ firstMessage: "  hi  " }), "hi");
  assert.equal(sessionFirstMessageTitle(undefined), "");
});
