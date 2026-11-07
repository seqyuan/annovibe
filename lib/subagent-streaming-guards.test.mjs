import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { INITIAL_AGENT_EVENT_STATE, reduceAgentEvent } = await import("./agent-event-model.ts");
const { isSubagentControlEvent } = await import("./subagent-control.ts");

/**
 * **删除即回归**的两条护栏（不是风格检查）。
 *
 * 0.8.190 的控制面引入了一张"缺一条就是回归"的清单，但审计 R4 §3 的变异测试证明
 * 这两条**没有任何自动化覆盖**：
 *
 * - **M1**：把 `lib/rpc-manager.ts` 的 `this.emitTransient(...)` 换回 `this.emit(...)`
 *   → `npm test` 仍然 1047/1047 全绿。
 *   后果：`jobs-changed`（子 agent 输出期 ~1 次/秒）挤进 200 条 replay 环，几秒后
 *   一次重连就丢掉全部 `message_update` delta → 客户端 `replay_gap` → 整段会话重载；
 *   同时 `recordRuntimeEvent()` 刷新 `lastEventAtMs`，25 s 的 stall 自愈被指示灯续命。
 * - **M2**：删掉 `hooks/useAgentSession.ts` 里 `!isSubagentControlEvent(event.type)`
 *   → 同样全绿（只有一个 eslint warning，`eslint .` 退出 0，CI 不拦）。
 *   后果：一条安静但真卡死的流永远等不到兜底重载。
 *
 * 两份断言各钉一半：**行为**（reducer 不会被控制面事件推着走）+ **接线**（源码里
 * 那两处调用点还在）。接线只能用源码文本断言 —— `hooks/` 与 `rpc-manager.ts` 都
 * 无法在 `node --test` 下加载（React / SDK），这与 `lib/agent-command-gate.test.mjs`
 * 的做法一致。
 */

const here = dirname(fileURLToPath(import.meta.url));
const MODEL_CONTEXT = { sessionId: "sid-1", toolProgress: () => undefined };

/** 从源码里摘出一个函数/方法的方法体（按大括号配对，跳过字符串里的括号）。 */
function extractBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `找不到签名：${signature}`);
  const bodyStart = source.indexOf("{", start + signature.length - 1);
  assert.ok(bodyStart >= 0, `签名后面没有方法体：${signature}`);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    const char = source[i];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(bodyStart, i + 1);
    }
  }
  assert.fail(`方法体没有闭合：${signature}`);
}

// ── ① 行为：控制面事件进不了流式状态 ─────────────────────────────────────────

test("M1 行为侧：控制面事件不把 idle 翻成 running，也不产生流动作", () => {
  for (const event of [
    { type: "subagent_activity", reason: "jobs-changed" },
    { type: "subagent_activity", reason: "async-complete", runId: "run-1" },
    { type: "subagent_child_status", runId: "run-1", childId: "c-1", status: "running" },
  ]) {
    for (const [label, state] of [
      ["idle", INITIAL_AGENT_EVENT_STATE],
      [
        "running",
        { ...INITIAL_AGENT_EVENT_STATE, runtime: "running", phase: { kind: "waiting_model" } },
      ],
    ]) {
      const result = reduceAgentEvent(state, event, MODEL_CONTEXT);
      assert.deepEqual(result.patch, {}, `${event.type}/${event.reason ?? ""} from ${label}`);
      assert.equal(result.streamAction, undefined, `${event.type} 不能驱动流`);
      // 唯一的副作用是把事件交给控制面（面板自己决定怎么用）。
      assert.deepEqual(result.effects.map((effect) => effect.type), ["delegate-subagent"]);
    }
  }
});

test("M2 行为侧：只有控制面事件被列出（不是所有 subagent 前缀都豁免）", () => {
  assert.equal(isSubagentControlEvent("subagent_activity"), true);
  assert.equal(isSubagentControlEvent("subagent_child_status"), true);
  // 这条是护栏本身：一旦有人把 `subagent_*` 整体加进豁免集，stall 自愈就废了。
  for (const type of ["subagent_runs", "subagent_control_event", "message_update", "heartbeat", "agent_settled"]) {
    assert.equal(isSubagentControlEvent(type), false, type);
  }
});

// ── ② 接线：源码里那两处调用点还在 ───────────────────────────────────────────

const rpcSource = readFileSync(join(here, "rpc-manager.ts"), "utf8");
const sessionSource = readFileSync(join(here, "..", "hooks", "useAgentSession.ts"), "utf8");

test("M1 接线侧：emitTransient() 的方法体里没有任何 replay / 运行计时副作用", () => {
  const body = extractBlock(rpcSource, "private emitTransient(event: AgentEvent): void");
  // 这三件事正是 `emit()` 做的事，也正是「瞬态」这个词的全部含义。
  assert.doesNotMatch(body, /bufferReplayEvent/, "瞬态事件不能进 replay 环（M1 回归）");
  assert.doesNotMatch(body, /recordRuntimeEvent/, "瞬态事件不能刷新 lastEventAtMs（M1 回归）");
  assert.doesNotMatch(body, /sequenceEvent/, "瞬态事件没有 __eventSequence，也就不该被排序");
  // 它必须仍然把事件交给监听者（否则控制面彻底静默，比回归更糟）。
  assert.match(body, /this\.listeners/, "emitTransient 必须遍历 listeners");
});

test("M1 接线侧：控制总线的转发用的是 emitTransient，不是 emit", () => {
  const block = extractBlock(rpcSource, "private emitTransient(event: AgentEvent): void");
  assert.ok(block.length > 0);
  // 转发点的唯一形态：`this.emitTransient(wireEvent as unknown as AgentEvent)`。
  const forwards = rpcSource.match(/this\.(emitTransient|emit)\(wireEvent as unknown as AgentEvent\)/g) ?? [];
  assert.deepEqual(forwards, ["this.emitTransient(wireEvent as unknown as AgentEvent)"]);

  // `emit()` 仍然是那条带 replay 环 + 运行计时的路径（对照，防止有人把两件事
  // 合并成一条「更简单」的路径）。
  const emitBody = extractBlock(rpcSource, "private emit(event: AgentEvent): void");
  assert.match(emitBody, /bufferReplayEvent/);
});

test("M2 接线侧：handleAgentEvent 里更新 lastStreamActivityAtRef 的那一行排除控制面事件", () => {
  // 只看 `handleAgentEvent` 内部：另一个赋值在 stall 自愈定时器里，与这条护栏无关。
  const handler = extractBlock(sessionSource, "const handleAgentEvent = useCallback(");
  const assignment = "lastStreamActivityAtRef.current =";
  assert.equal(
    handler.split(assignment).length - 1,
    1,
    "handleAgentEvent 里应只有一处 lastStreamActivityAtRef 赋值",
  );
  const at = handler.indexOf(assignment);
  // 往前取一小段上下文：那条 if 的条件必须同时排除 heartbeat 与控制面事件。
  const guard = handler.slice(Math.max(0, at - 600), at);
  assert.match(guard, /isSubagentControlEvent\(event\.type\)/, "M2 回归：控制面事件会续命 25 s stall 自愈");
  assert.match(guard, /event\.type !== "heartbeat"/, "heartbeat 一直是被排除的");
});

test("M2 接线侧：isSubagentControlEvent 在 useAgentSession 里真的被 import", () => {
  assert.match(
    sessionSource,
    /import \{[^}]*isSubagentControlEvent[^}]*\} from "@\/lib\/subagent-control"/,
    "删掉 import 就等于删掉那半条护栏（eslint 也只是 warning）",
  );
});
