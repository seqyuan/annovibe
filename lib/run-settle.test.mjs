import assert from "node:assert/strict";
import test from "node:test";

const { classifySettleEvent } = await import("./run-settle.ts");

/**
 * `waitForRunSettled()` 的判定表。这六条对应 C0-2 实测出来的信号行为：
 *
 * - `prompt_done` / `prompt_error` 是**主信号**，始终带 `__runId`；
 * - `agent_settled` 只在运行途中到达时才被 `forwardEvent()` 注入 `__runId`，
 *   迟到的那一个不带 —— 读成"这次运行结束了"就会把无关的一次 settle 记到本 run 上；
 * - 别的 runId 的事件、以及与本 run 无关的事件一律 `null`（不结算、不误判）。
 *
 * 超时不在本文件里：`abort` 之后一个事件都不发（实测），所以超时由 wrapper
 * 自己结算（见 `AgentSessionWrapper.waitForRunSettled`）。
 */

test("prompt_done matching the run id settles as settled", () => {
  assert.equal(classifySettleEvent({ type: "prompt_done", __runId: 7 }, 7), "settled");
});

test("prompt_error matching the run id settles as error", () => {
  assert.equal(classifySettleEvent({ type: "prompt_error", __runId: 7, error: "boom" }, 7), "error");
});

test("agent_settled carrying the matching run id settles as settled", () => {
  assert.equal(classifySettleEvent({ type: "agent_settled", __runId: 7 }, 7), "settled");
});

test("agent_settled without a run id is ignored (late settle after finishPromptRun)", () => {
  assert.equal(classifySettleEvent({ type: "agent_settled" }, 7), null);
  assert.equal(classifySettleEvent({ type: "agent_settled", __runId: undefined }, 7), null);
  assert.equal(classifySettleEvent({ type: "agent_settled", __runId: null }, 7), null);
});

test("events belonging to another run id are ignored", () => {
  assert.equal(classifySettleEvent({ type: "prompt_done", __runId: 6 }, 7), null);
  assert.equal(classifySettleEvent({ type: "prompt_error", __runId: 8, error: "boom" }, 7), null);
  assert.equal(classifySettleEvent({ type: "agent_settled", __runId: 8 }, 7), null);
});

test("unrelated events (message_end) on the same run are ignored", () => {
  assert.equal(classifySettleEvent({ type: "message_end", __runId: 7 }, 7), null);
  assert.equal(classifySettleEvent({ type: "prompt_admitted", __runId: 7 }, 7), null);
  assert.equal(classifySettleEvent({ type: "agent_end", __runId: 7 }, 7), null);
  assert.equal(classifySettleEvent(null, 7), null);
  assert.equal(classifySettleEvent("prompt_done", 7), null);
});
