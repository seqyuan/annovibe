import assert from "node:assert/strict";
import test from "node:test";

const {
  INITIAL_AGENT_EVENT_STATE, reduceAgentEvent, normalizeQueuedMessages,
  messagesMatch, compactErrorMessage, threadAgentEventState,
} = await import("./agent-event-model.ts");

const ctx = { sessionId: "sid-1", toolProgress: (partial) => partial?.line };
const idle = INITIAL_AGENT_EVENT_STATE;
const running = { ...idle, runtime: "running", phase: { kind: "waiting_model" } };

function reduce(state, event, context = ctx) {
  return reduceAgentEvent(state, event, context);
}

test("agent_start marks running and starts the stream", () => {
  const r = reduce(idle, { type: "agent_start" });
  assert.equal(r.patch.runtime, "running");
  assert.deepEqual(r.patch.phase, { kind: "waiting_model" });
  assert.equal(r.patch.error, null);
  assert.deepEqual(r.streamAction, { type: "start" });
});

test("text deltas are forwarded to the stream assembler", () => {
  const r = reduce(running, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi" } });
  assert.equal(r.patch.phase, null);
  assert.deepEqual(r.streamAction, { type: "delta", event: { type: "text_delta", contentIndex: 0, delta: "hi" } });
});

test("assistant snapshot wins over the delta", () => {
  const message = { role: "assistant", content: [{ type: "text", text: "full" }] };
  const r = reduce(running, { type: "message_update", message, assistantMessageEvent: { type: "text_delta", delta: "x" } });
  assert.deepEqual(r.streamAction, { type: "snapshot", message });
});

test("a stream event while idle re-marks running (half-reply guard)", () => {
  const r = reduce(idle, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "tail" } });
  assert.equal(r.patch.runtime, "running");
  assert.deepEqual(r.patch.phase, { kind: "waiting_model" });
});

test("user messages do not touch the stream", () => {
  const r = reduce(running, { type: "message_start", message: { role: "user", content: "hi" } });
  assert.deepEqual(r.patch, {});
  assert.equal(r.streamAction, undefined);
});

test("agent_end final: idle + completion sync + runtime refresh + end", () => {
  const r = reduce(running, { type: "agent_end" });
  assert.equal(r.patch.runtime, "idle");
  assert.equal(r.patch.phase, null);
  assert.equal(r.patch.retry, null);
  assert.deepEqual(r.streamAction, { type: "end" });
  assert.deepEqual(r.effects.map((e) => e.type), ["completion-sync", "refresh-runtime"]);
});

test("agent_end with willRetry keeps running and does not finish", () => {
  const r = reduce(running, { type: "agent_end", willRetry: true });
  assert.equal(r.patch.runtime, "running");
  assert.deepEqual(r.effects, []);
  assert.equal(r.streamAction, undefined);
});

test("agent_settled only finalizes when still running", () => {
  const runningResult = reduce(running, { type: "agent_settled" });
  assert.equal(runningResult.patch.runtime, "idle");
  assert.deepEqual(runningResult.streamAction, { type: "end" });

  const idleResult = reduce(idle, { type: "agent_settled" });
  assert.equal(idleResult.patch.runtime, undefined);
  assert.deepEqual(idleResult.patch, { phase: null, retry: null });
});

test("message_end while running resets the bubble and emits the completed message", () => {
  const message = { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 5 };
  const r = reduce(running, { type: "message_end", message, __entryId: "e1" });
  assert.deepEqual(r.streamAction, { type: "reset" });
  assert.deepEqual(r.patch, { phase: { kind: "waiting_model" } });
  assert.deepEqual(r.effects, [{ type: "completed-message", message, entryId: "e1", sessionId: "sid-1" }]);
});

test("a stale message_end after the run finished must not re-open the spinner", () => {
  const message = { role: "assistant", content: [], timestamp: 6 };
  const r = reduce(idle, { type: "message_end", message });
  assert.equal(r.streamAction, undefined);
  assert.deepEqual(r.patch, {});
  assert.equal(r.effects.length, 1);
});

test("a custom message_start while idle leaves the run state alone", () => {
  const r = reduce(idle, { type: "message_start", message: { role: "custom", content: [{ type: "text", text: "note" }] } });
  assert.equal(r.patch.runtime, undefined);
  assert.deepEqual(r.patch, {});
  assert.equal(r.streamAction, undefined);
  assert.deepEqual(r.effects, []);
});

test("a custom message_end without an entry id reloads instead of appending", () => {
  const message = { role: "custom", content: [{ type: "text", text: "note" }] };
  const r = reduce(running, { type: "message_end", message });
  assert.deepEqual(r.effects, [{ type: "reload", sessionId: "sid-1", reason: "message-end-without-entry-id" }]);
  assert.equal(r.effects.some((e) => e.type === "completed-message"), false);
  assert.equal(r.streamAction, undefined);
});

test("a toolResult message_end without an entry id reloads instead of appending", () => {
  const message = { role: "toolResult", toolCallId: "t1", content: [] };
  const r = reduce(running, { type: "message_end", message });
  assert.deepEqual(r.effects, [{ type: "reload", sessionId: "sid-1", reason: "message-end-without-entry-id" }]);
});

test("a custom message_end with an entry id is appended normally", () => {
  const message = { role: "custom", content: [{ type: "text", text: "note" }] };
  const r = reduce(running, { type: "message_end", message, __entryId: "abc" });
  assert.deepEqual(r.effects, [{ type: "completed-message", message, entryId: "abc", sessionId: "sid-1" }]);
});

test("an assistant message_end still emits the completed message", () => {
  const message = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 9 };
  const r = reduce(idle, { type: "message_end", message, __entryId: "e9" });
  assert.deepEqual(r.effects, [{ type: "completed-message", message, entryId: "e9", sessionId: "sid-1" }]);
});

test("tool lifecycle: start, update with progress, end back to waiting_model", () => {
  const started = reduce(running, { type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: { path: "a" } });
  assert.deepEqual(started.patch.phase, { kind: "running_tools", tools: [{ id: "t1", name: "read", args: undefined }] });

  const withBash = reduce(started.state ?? running, { type: "tool_execution_start", toolCallId: "t2", toolName: "bash", args: { command: "ls" } });
  const bashPhase = withBash.patch.phase;
  const bashTool = bashPhase.tools.find((tool) => tool.id === "t2");
  assert.equal(bashTool.args, "ls");

  const stateWithTools = { ...running, phase: { kind: "running_tools", tools: [{ id: "t1", name: "read" }] } };
  const updated = reduce(stateWithTools, { type: "tool_execution_update", toolCallId: "t1", toolName: "read", partialResult: { line: "50%" } });
  assert.deepEqual(updated.patch.phase.tools[0], { id: "t1", name: "read", args: undefined, progress: "50%" });

  const ended = reduce(stateWithTools, { type: "tool_execution_end", toolCallId: "t1" });
  assert.deepEqual(ended.patch.phase, { kind: "waiting_model" });
});

test("duplicate tool starts are ignored", () => {
  const state = { ...running, phase: { kind: "running_tools", tools: [{ id: "t1", name: "read" }] } };
  const r = reduce(state, { type: "tool_execution_start", toolCallId: "t1", toolName: "read" });
  assert.equal(r.patch.phase.tools.length, 1);
});

test("prompt_error clears the run, the stream and the stream snapshot", () => {
  const r = reduce(running, { type: "prompt_error", error: "boom" });
  assert.equal(r.patch.runtime, "idle");
  // Unrecognized text passes through sanitized instead of being flattened into a template.
  assert.equal(r.patch.error, "boom");
  assert.deepEqual(r.streamAction, { type: "end" });
  assert.deepEqual(r.effects.map((e) => e.type), ["clear-stream", "reload"]);
});

test("prompt_error without a message uses the fallback text", () => {
  const r = reduce(running, { type: "prompt_error" });
  assert.equal(r.patch.error, "The model request failed before producing a response.");
});

test("prompt_error with a provider payload stores a template, never the payload", () => {
  const payload = '503: {"message":"Service is too busy","type":"service_unavailable_error"}';
  const r = reduce(running, { type: "prompt_error", error: payload });
  assert.equal(r.patch.error, "The model service is temporarily unavailable");
  assert.equal(/[{}]/.test(r.patch.error), false);
  assert.equal(r.patch.error.includes("503:"), false);
  // The raw bytes survive only in the detail slot.
  assert.match(r.patch.errorDetail, /Service is too busy/);
  assert.ok(r.patch.errorHint);
});

test("queue_update normalises payloads", () => {
  const r = reduce(running, { type: "queue_update", steering: ["a"], followUp: null });
  assert.deepEqual(r.patch.queued, { steering: ["a"], followUp: [] });
  assert.deepEqual(normalizeQueuedMessages(null), { steering: [], followUp: [] });
});

test("auto retry start/end", () => {
  const started = reduce(idle, { type: "auto_retry_start", attempt: 2, maxAttempts: 3, errorMessage: "rate limited" });
  assert.equal(started.patch.runtime, "running");
  assert.deepEqual(started.patch.retry, {
    attempt: 2,
    maxAttempts: 3,
    // Classified copy, not the provider's wording.
    errorMessage: "The provider is rate-limiting requests",
    actionHint: "Retrying automatically",
    errorDetail: "rate limited",
  });
  assert.equal(started.patch.error, null);

  const failed = reduce(running, { type: "auto_retry_end", success: false, finalError: "still down" });
  assert.equal(failed.patch.error, "still down");
  assert.equal(failed.patch.errorDetail, null);

  const ok = reduce(running, { type: "auto_retry_end", success: true });
  assert.deepEqual(ok.patch, { retry: null, error: null, errorDetail: null, errorHint: null });
});

test("the retry banner never carries the provider payload", () => {
  const payload = '503: {"message":"Service is too busy. We advise users to temporarily switch to alternative LLM API service providers.","type":"service_unavailable_error","code":"service_unavailable_error"}';
  const started = reduce(idle, { type: "auto_retry_start", attempt: 3, maxAttempts: 3, errorMessage: payload });
  const retry = started.patch.retry;
  assert.equal(retry.errorMessage, "The model service is temporarily unavailable");
  assert.equal(/[{}]/.test(retry.errorMessage), false);
  assert.equal(retry.errorMessage.includes("503"), false);
  assert.equal(retry.errorDetail.includes('"type":'), false);
  assert.match(retry.errorDetail, /Service is too busy/);

  const failed = reduce(running, { type: "auto_retry_end", success: false, finalError: payload });
  assert.equal(failed.patch.error, "The model service is temporarily unavailable");
  assert.equal(/[{}]/.test(failed.patch.error), false);
});

test("non-numeric retry counters are coerced instead of rendering undefined", () => {
  const started = reduce(idle, { type: "auto_retry_start", attempt: "x", maxAttempts: undefined });
  assert.equal(started.patch.retry.attempt, 1);
  assert.equal(started.patch.retry.maxAttempts, 0);
});

test("compaction start/end", () => {
  const started = reduce(idle, { type: "compaction_start" });
  assert.equal(started.patch.isCompacting, true);
  assert.equal(started.patch.compactError, null);

  const finished = reduce({ ...idle, isCompacting: true }, { type: "compaction_end" });
  assert.equal(finished.patch.isCompacting, false);
  assert.deepEqual(finished.effects, [{ type: "reload", sessionId: "sid-1", reason: "compaction_end" }]);

  const failed = reduce({ ...idle, isCompacting: true }, { type: "compaction_end", errorMessage: "nope" });
  assert.equal(failed.patch.compactError, "nope");
  assert.deepEqual(failed.effects, []);

  const aborted = reduce({ ...idle, isCompacting: true }, { type: "compaction_end", aborted: true });
  assert.deepEqual(aborted.effects, []);
});

test("extension and bash events are delegated, bash_done asks for a reload", () => {
  const ext = reduce(running, { type: "extension_ui_request", method: "notify", message: "hi" });
  assert.equal(ext.effects[0].type, "delegate-extension");

  const bash = reduce(running, { type: "bash_execution_update", chunk: "x" });
  assert.equal(bash.effects[0].type, "delegate-bash");

  const done = reduce(running, { type: "bash_done" });
  assert.deepEqual(done.effects.map((e) => e.type), ["delegate-bash", "reload"]);
});

test("replay_gap reloads, prompt_done reconciles only while running", () => {
  assert.deepEqual(reduce(running, { type: "replay_gap" }).effects, [{ type: "reload", sessionId: "sid-1", reason: "replay_gap" }]);
  assert.deepEqual(reduce(running, { type: "prompt_done" }).effects, [{ type: "reconcile", sessionId: "sid-1", reason: "prompt_done" }]);
  assert.deepEqual(reduce(idle, { type: "prompt_done" }).effects, []);
});

test("replay_gap drops the head-truncated streaming bubble before reloading", () => {
  const r = reduce(running, { type: "replay_gap" });
  assert.deepEqual(r.streamAction, { type: "reset" });
  assert.deepEqual(r.effects.map((e) => e.type), ["reload"]);
});

test("session_info_changed reports the new title, and a blank name clears it", () => {
  const renamed = reduce(running, { type: "session_info_changed", name: "  New title  " });
  // 只带标题：不碰 runtime/phase，也不驱动流（改名不是运行态事件）。
  assert.deepEqual(renamed.patch, {});
  assert.equal(renamed.streamAction, undefined);
  assert.deepEqual(renamed.effects, [{ type: "session-renamed", name: "New title" }]);
  // 空名字就是“清掉标题”：SDK 的 `getSessionName()` 对空名字返回 undefined。
  for (const name of ["", "   ", undefined, null, 42]) {
    const cleared = reduce(idle, { type: "session_info_changed", name });
    assert.deepEqual(cleared.effects, [{ type: "session-renamed", name: null }], JSON.stringify(name) ?? "undefined");
  }
});

test("session_detached stops waiting and re-reads the session", () => {
  const r = reduce(running, { type: "session_detached" });
  assert.deepEqual(r.streamAction, { type: "reset" });
  assert.deepEqual(r.effects, [{ type: "reconcile", sessionId: "sid-1", reason: "session_detached" }]);
  assert.equal(r.patch.retry, null);
  // Without a session id there is nothing to reconcile.
  assert.deepEqual(reduce(running, { type: "session_detached" }, { sessionId: null }).effects, []);
});

test("unknown and heartbeat events are inert", () => {
  for (const type of ["heartbeat", "entry_appended", "nonsense"]) {
    const r = reduce(running, { type });
    assert.deepEqual(r.patch, {}, type);
    assert.deepEqual(r.effects, [], type);
    assert.equal(r.streamAction, undefined, type);
  }
});

test("without a session id no reload effects are emitted", () => {
  const noSession = { sessionId: null };
  assert.deepEqual(reduce(running, { type: "replay_gap" }, noSession).effects, []);
  assert.deepEqual(reduce(running, { type: "agent_end" }, noSession).effects, []);
  assert.deepEqual(reduce(running, { type: "prompt_error" }, noSession).effects, []);
  assert.deepEqual(reduce(running, { type: "bash_done" }, noSession).effects.map((e) => e.type), ["delegate-bash"]);
});

test("message matching and compaction error helpers", () => {
  const a = { role: "assistant", content: [{ type: "text", text: "x" }], timestamp: 1 };
  assert.equal(messagesMatch(a, { ...a }), true);
  assert.equal(messagesMatch(a, { ...a, timestamp: 2 }), false);
  assert.equal(messagesMatch(a, { ...a, role: "user" }), false);
  assert.equal(compactErrorMessage({ errorMessage: "  " }), null);
  assert.equal(compactErrorMessage({ errorMessage: "oops" }), "oops");
});

test("null patch fields stick and omitted fields stay", () => {
  const next = threadAgentEventState(
    { ...idle, error: "x", retry: { attempt: 1, maxAttempts: 2 } },
    { error: null, retry: null },
  );
  assert.equal(next.error, null);
  assert.equal(next.retry, null);
  assert.equal(next.runtime, "idle");
});

test("message_update then message_end in one chunk resets when the patch is threaded", () => {
  const first = reduce(idle, {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "x" },
  });
  assert.equal(first.patch.runtime, "running");
  const mid = threadAgentEventState(idle, first.patch);
  const message = { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 7 };
  const second = reduce(mid, { type: "message_end", message, __entryId: "e2" });
  assert.deepEqual(second.streamAction, { type: "reset" });
  assert.equal(second.effects[0].type, "completed-message");
});

test("a message_end threaded onto idle still does not reset", () => {
  const message = { role: "assistant", content: [], timestamp: 8 };
  const first = reduce(idle, { type: "message_end", message });
  const mid = threadAgentEventState(idle, first.patch);
  assert.equal(mid.runtime, "idle");
  assert.equal(first.streamAction, undefined);
  const second = reduce(mid, { type: "message_end", message });
  assert.equal(second.streamAction, undefined);
});

// ── P2a：摘要重试可见 ──────────────────────────────────────────────────────
const compacting = { ...idle, isCompacting: true };

test("summarization_retry_scheduled 在压缩中记下 attempt/maxAttempts", () => {
  const r = reduce(compacting, { type: "summarization_retry_scheduled", attempt: 2, maxAttempts: 5, delayMs: 1000, errorMessage: "rate limited" });
  assert.equal(r.patch.compactRetry.attempt, 2);
  assert.equal(r.patch.compactRetry.maxAttempts, 5);
  assert.ok(r.patch.compactRetry.errorMessage);
});

test("回归守卫：非压缩中（branchSummary 退避）的 scheduled 被忽略", () => {
  const r = reduce(idle, { type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 3, errorMessage: "x" });
  assert.equal(r.patch.compactRetry, undefined);
});

test("summarization_retry_attempt_start 没有 attempt 字段：保留 scheduled 的值", () => {
  const scheduled = reduce(compacting, { type: "summarization_retry_scheduled", attempt: 2, maxAttempts: 5, errorMessage: "x" });
  const mid = threadAgentEventState(compacting, scheduled.patch);
  const r = reduce(mid, { type: "summarization_retry_attempt_start", source: "compaction", reason: "manual" });
  assert.equal(r.patch.compactRetry, undefined); // 不覆盖
  assert.equal(mid.compactRetry.attempt, 2);
});

test("branchSummary 的 attempt_start 被忽略", () => {
  const r = reduce(compacting, { type: "summarization_retry_attempt_start", source: "branchSummary" });
  assert.equal(r.patch.compactRetry, undefined);
});

test("summarization_retry_finished 清空 compactRetry", () => {
  const scheduled = reduce(compacting, { type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 3, errorMessage: "x" });
  const mid = threadAgentEventState(compacting, scheduled.patch);
  const r = reduce(mid, { type: "summarization_retry_finished" });
  assert.equal(r.patch.compactRetry, null);
});

test("回归守卫：只来 scheduled 不来 finished，compaction_end 必须清掉 compactRetry", () => {
  const scheduled = reduce(compacting, { type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 3, errorMessage: "x" });
  const mid = threadAgentEventState(compacting, scheduled.patch);
  assert.ok(mid.compactRetry);
  const end = reduce(mid, { type: "compaction_end", aborted: false });
  assert.equal(end.patch.compactRetry, null);
  assert.equal(end.patch.isCompacting, false);
  const autoEnd = reduce(mid, { type: "auto_compaction_end", aborted: false });
  assert.equal(autoEnd.patch.compactRetry, null);
});
