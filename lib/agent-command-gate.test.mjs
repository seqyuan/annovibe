import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { commandRequiresIdle, IDLE_GATED_COMMANDS } = await import("./agent-command-gate.ts");
const { SUBAGENT_CONTROL_COMMANDS } = await import("./subagent-control-commands.ts");

test("commandRequiresIdle covers exactly the gated commands", () => {
  assert.deepEqual([...IDLE_GATED_COMMANDS], [
    "set_model",
    "fork",
    "navigate_tree",
    "set_thinking_level",
    "compact",
    "set_tools",
    "append_message",
    "set_context_budget",
  ]);
  for (const command of IDLE_GATED_COMMANDS) {
    assert.equal(commandRequiresIdle(command), true, command);
  }
});

test("commandRequiresIdle leaves prompt out (it also reserves activePromptRunId)", () => {
  assert.equal(commandRequiresIdle("prompt"), false);
});

test("commandRequiresIdle leaves bash out (it also checks inner.isBashRunning)", () => {
  assert.equal(commandRequiresIdle("bash"), false);
});

test("commandRequiresIdle is false for commands that may run while busy", () => {
  for (const command of [
    "get_state",
    "abort",
    "abort_bash",
    "abort_compaction",
    "steer",
    "follow_up",
    "clear_queue",
    "get_tools",
    "get_commands",
    "extension_ui_response",
    "set_session_name",
    "set_auto_compaction",
    "set_auto_retry",
  ]) {
    assert.equal(commandRequiresIdle(command), false, command);
  }
});

test("commandRequiresIdle is false for unknown and malformed names", () => {
  for (const command of ["", "nope", "SET_MODEL", "set_model ", "__proto__", "toString", "constructor"]) {
    assert.equal(commandRequiresIdle(command), false, JSON.stringify(command));
  }
});

// ── 调用点守卫 ────────────────────────────────────────────────────────────────
// The table is only useful if every gated command actually calls it. A deleted
// `this.assertCommandIdle(type)` line would leave npm test + test:api green, so
// pin the wiring in the source text (same approach as lib/next-config-version.test.mjs).

const here = dirname(fileURLToPath(import.meta.url));
const rpcSource = readFileSync(join(here, "rpc-manager.ts"), "utf8");

test("every idle-gated command has a case that calls assertCommandIdle", () => {
  const calls = rpcSource.match(/this\.assertCommandIdle\(type\)/g) ?? [];
  assert.equal(calls.length, IDLE_GATED_COMMANDS.length,
    "one assertCommandIdle(type) call per gated command");
  for (const command of IDLE_GATED_COMMANDS) {
    assert.match(rpcSource, new RegExp(`case "${command}":`), `case "${command}" still exists`);
  }
  assert.ok(
    (rpcSource.match(/this\.assertCommandIdle\(type\)/g) ?? []).length === IDLE_GATED_COMMANDS.length,
    "gated commands are not silently unguarded",
  );
});

test("the six subagent control commands stay outside the table (steer/interrupt/stop need a busy session)", () => {
  assert.deepEqual([...SUBAGENT_CONTROL_COMMANDS], [
    "subagent_capabilities",
    "subagent_status",
    "subagent_steer",
    "subagent_interrupt",
    "subagent_stop",
    "subagent_cost",
  ]);
  for (const command of SUBAGENT_CONTROL_COMMANDS) {
    assert.equal(commandRequiresIdle(command), false, command);
    assert.equal(IDLE_GATED_COMMANDS.includes(command), false, command);
  }
  // 表本身不能被顺手加宽：数量变了必须是有意的新门控命令（连同上面的清单一起改）。
  assert.equal(IDLE_GATED_COMMANDS.length, 8);
});

test("the six control commands are dispatched in rpc-manager without the idle gate", () => {
  for (const command of SUBAGENT_CONTROL_COMMANDS) {
    assert.match(rpcSource, new RegExp(`case "${command}":`), `case "${command}" is dispatched`);
  }
  // 控制类命令在**同一个 case 组**里，且组内没有 assertCommandIdle —— 有它就说明
  // 「忙时不能 steer」的回归发生了。
  const block = rpcSource.slice(
    rpcSource.indexOf('case "subagent_capabilities":'),
    rpcSource.indexOf('case "get_state":'),
  );
  assert.ok(block.length > 0, "the subagent control case group still exists");
  assert.doesNotMatch(block, /this\.assertCommandIdle\(/);
  assert.match(block, /runSubagentControlCommand\(this\.subagentControl, command\)/);
});

test("prompt and bash stay outside the table", () => {
  assert.equal(commandRequiresIdle("prompt"), false);
  assert.equal(commandRequiresIdle("bash"), false);
});
