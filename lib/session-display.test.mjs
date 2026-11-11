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

// ── createdBy: "automation" (work package M) ────────────────────────────────
// The `⏱` name prefix is the only *other* marker, and `SessionItem`'s rename box
// can delete it. `createdBy` is data, so the sidebar keys the clock icon on it.
//
// The meta store is imported against a throwaway PI_CODING_AGENT_DIR: it runs a
// one-time legacy migration at import time, and a unit test must not touch the
// developer's real `~/.pi/agent`.
const os = await import("node:os");
const fs = await import("node:fs");
const path = await import("node:path");
const tempAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "annovibe-meta-test-"));
process.env.PI_CODING_AGENT_DIR = tempAgentDir;
process.on("exit", () => {
  // Each `npm test` run used to leak one temp dir; the meta store only reads/writes
  // inside it, so removing it on exit is safe and keeps /tmp honest.
  try { fs.rmSync(tempAgentDir, { recursive: true, force: true }); } catch { /* best effort */ }
});
const { normalizeMeta } = await import("./session-meta-store.ts");
const { isAutomationSession } = await import("./session-display.ts");

test("only createdBy: \"automation\" is an automation session", () => {
  assert.equal(isAutomationSession({ createdBy: "automation" }), true);
  for (const createdBy of ["launcher", "fork", "manual", undefined, null]) {
    assert.equal(isAutomationSession({ createdBy }), false, `createdBy=${String(createdBy)}`);
  }
  assert.equal(isAutomationSession({}), false);
  assert.equal(isAutomationSession(null), false);
  assert.equal(isAutomationSession(undefined), false);
});

test("normalizeMeta keeps createdBy: \"automation\" instead of folding it to manual", () => {
  const meta = normalizeMeta({ sessionKind: "chat", createdBy: "automation", lastToolNames: [], createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(meta?.createdBy, "automation");
  assert.equal(meta?.sessionKind, "chat");
  // A scheduled task is a chat session — the kind must not be repurposed.
  assert.equal(isAutomationSession(meta), true);
});

test("normalizeMeta still folds an unknown createdBy to manual", () => {
  const meta = normalizeMeta({ sessionKind: "chat", createdBy: "scheduler", lastToolNames: [], createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(meta?.createdBy, "manual");
  assert.equal(isAutomationSession(meta), false);
  // The fallback also covers a missing field, which is the common older file.
  assert.equal(normalizeMeta({ sessionKind: "chat" })?.createdBy, "manual");
});
