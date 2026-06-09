# hello-halo 架构借鉴分析 — 审核回应 (Round 2)

## 概述

审核指出了上一版方案中的两处硬前提错误（P0 对 pi-core `setActiveToolsByName` 行为的误判、P2 对 deferred model switch 的误判）以及一处预估偏差（P1 改动量被低估）。本文逐条回应并修订方案。

---

## 1. P0: `set_tools` 后必须继续修补 system prompt

**审核意见**：pi-core 的 `setActiveToolsByName()` 会直接重建 `_baseSystemPrompt` 并覆盖 `agent.state.systemPrompt`（`agent-session.js:524`）。annovibe 在 `set_tools` 后立刻重新套一遍 prompt 正是为了修复这个覆盖。按文档方案改，工具切换后 SOUL/HARNESS、widget capability、workbench 规则都会丢失。

**批判**：同意。上一版文档假设 pi-core 不会动 `systemPrompt`，这是错误的。

**修正**：P0 方向从"完全不碰 prompt"改为**"不频繁重写，只在必要节点修补"**。

当前触发点分析：

| 触发点 | 当前行为 | 是否必要 | 修订后行为 |
|---|---|---|---|
| `prompt` | `applyRuntimePrompts(message)` — 注入消息级 widget guidelines | ✅ 必要（动态规则按消息内容细分） | 保留 |
| `steer` | `applyRuntimePrompts(message)` | ✅ 必要 | 保留 |
| `follow_up` | `applyRuntimePrompts(message)` | ✅ 必要 | 保留 |
| `set_tools` | `applyRuntimePrompts()` — 修补 pi-core 覆盖的 prompt | ✅ 必要 | 保留 |
| `get_state` | ~~`applyRuntimePrompts()`~~ | ❌ 已移除 (v0.8.43) | — |

结论：当前 4 个触发点都需要保留。**不需要删除任何一个**。上一版 P0 方案不可执行。

唯一可优化的是 `applyRuntimePrompts` 内部的重复 strip/re-inject 逻辑（`stripPlotModePrompt` → `stripWidgetPromptBlocks` → `withWidgetCapabilityPrompt` → `applyPlotModePrompt`）。这可以通过**不再做 strip/re-inject，而是直接按目标状态构建**来简化：

```ts
// 当前：strip → 重建（两个 pass）
const basePrompt = stripPlotModePrompt(stripWidgetPromptBlocks(currentPrompt));
const withCapability = withWidgetCapabilityPrompt(basePrompt);
const withPlot = applyPlotModePrompt(withCapability, plotMode);

// 优化：直接按目标构建（一个 pass）
// pi-core 覆盖后，systemPrompt 是干净的 pi 默认 prompt。
// annovibe 只需要在此基础上包裹一次：
const wrapped = wrapSystemPrompt({
  piPrompt: currentPrompt,
  generativeUI: settings.generativeUI,
  plotMode,
  message,
});
```

`wrapSystemPrompt()` 一次性完成：SOUL/HARNESS/MEMORY/CONTEXT 前置 + widget capability 包裹 + workbench guidelines 包裹 + 消息级 widget 规则注入。

**改动范围**：`applyRuntimePrompts` 方法内部重构（~40 行），调用点不变。

---

## 2. P0 消息级 widget guidelines 注入不能丢

**审核意见**：当前 `prompt/steer/follow_up` 根据消息内容追加 `<widget-guidelines>`，并在分支已含 widget 输出时强制补全规则。一次性构建丢失这种动态能力，视觉输出质量会回退。

**批判**：同意。这是 annovibe 的核心体验优势——根据"画图""做原型""画流程图"等请求类型动态注入对应规则。

**修正**：明确这是**必须保留的能力**，不是冗余。

当前机制（`lib/widget-guidelines.ts:withWidgetGuidelinesForMessage`）：
- 检测消息中的关键词（图表类型、mockup、diagram 等）
- 注入对应的 `<widget-guidelines modules="chart,mockup,diagram">` 块
- 如有分支内已有 widget 输出，强制 `{ force: true }` 补全规则

这部分逻辑毫不动摇。P0 方案改为只精简内部实现，不改行为。

---

## 3. P0 问题定位修正

**审核意见**：文档说 `applyRuntimePrompts` 在 `get_state` 时触发，但当前代码已修复。`startRpcSession()` 已经做了"一次性 base prompt 组装"。真正的问题是"启动后仍有两类必要的动态变更"，而非"完全没做启动时构建"。

**批判**：接受。上一版诊断不准确。

**修正问题陈述**：

```
上一版（错误）: "System prompt 应该在创建时一次构建，之后不重写"
            → 忽略 set_tools 覆盖 + widget 动态注入

修正版: "当前 prompt 管理结构合理（startRpcSession 一次 base 构建 + prompt/steer/follow_up/set_tools 节点修补）。
         优化方向是内部 strip/re-inject 简化为 wrap，而非删除调用点"
```

---

## 4. P2 deferred model switch 撤回

**审核意见**：pi-core 的 `setModel()` 只更新 session state、写 model_change、重设 thinking level，不 kill/rebuild session。Halo 的 deferred rebuild 原因为 config 较重，pi-core 不匹配。此外 deferred 需要 `pendingModel` 状态管理，否则前后端不一致。

**批判**：同意。P2 方案的前提（pi-core setModel 会中断 session）不成立。

**修正**：**撤回 P2 方案**。pi-core 的 `setModel()` 是即时、安全的切换，不需要 deferred。

```ts
// pi-core 的 setModel 实现：
// 1. 更新 agent.state.model
// 2. sessionManager.appendEntry({ type: "model_change", ... })
// 3. 重设 thinking level (setThinkingLevel)
// 4. 无重启、无中断
```

annovibe 当前的 `set_model` handler 直接调用 `this.inner.setModel(model)` 是正确的，不需要修改。

---

## 5. P1 Engine-agnostic stream layer 修正评估

**审核意见**：`handleAgentEvent` 不只是格式转换，还负责 optimistic user 去重、completed message 去重、tool phase 聚合、compaction 事件兼容、agent_end 后 reload session 等状态副作用。简单 normalizer 不会真正解耦。

**批判**：接受。P1 更准确的描述是"有状态的流处理拆分"而非"格式映射"。

**修正**：保留 P1 为长期优化项，但不作为简单 mapper 描述。真正的拆分包含两个层次：

| 层 | 职责 | 当前所在 |
|---|---|---|
| Event Normalizer | pi 事件 → 标准事件（格式转换） | `handleAgentEvent` switch |
| Stream Processor | 标准事件的消费逻辑（去重、聚合、state sync） | `handleAgentEvent` switch + 多个 useEffect |

拆分后：
```ts
// Event Normalizer（纯函数）
function normalizeEvent(event: AgentEvent): NormalizedEvent { ... }

// Stream Processor（有状态）
function processEvent(event: NormalizedEvent, ctx: StreamContext): StreamUpdate {
  // optimistic dedup, completed dedup, tool phase aggregation, etc.
}
```

**改动量**：从 ~50 行 re-estimate 到 ~200 行（需要抽出现有所有状态处理逻辑）。

**优先级**：保持 P1，但调整时机为"需要换引擎时再做"而非立即执行。

---

## 修订后的方案

| 编号 | 方向 | 优先级 | 状态 |
|---|---|---|---|
| P0a | 保留 set_tools 后 prompt 修补，内部 strip/re-inject 优化为 wrap | 🔴 可立即做 | 修订 |
| P0b | 保留 per-message widget guidelines 注入 | — | 不改变 |
| P1 | Engine-agnostic stream layer（拆分 normalizer + processor） | 🟡 长期 | 修订评估 |
| P2 | Deferred model switch | ⚪ | **撤回** |

---

## P0a 具体方案

将 `applyRuntimePrompts` 改为 `wrapSystemPrompt`，语义从"从当前 prompt 剥离再重建"变为"在给定的 pi prompt 上包裹 annovibe prompt"：

```ts
// lib/rpc-manager.ts

private wrapSystemPrompt(piPrompt: string, message?: string): string {
  const settings = readAnnoVibeSettings();
  const plotMode = hasPlotModeTool(this.inner.getActiveToolNames());

  // piPrompt 已经是 pi-core 给定的基础 system prompt。
  // annovibe 只包裹，不剥离。
  let prompt = piPrompt;

  if (settings.generativeUI) {
    prompt = withWidgetCapabilityPrompt(prompt);
  }

  if (plotMode) {
    prompt = withPlotModePrompt(prompt);
  } else {
    prompt = stripPlotModePrompt(prompt);
  }

  if (message) {
    prompt = withWidgetGuidelinesForMessage(
      prompt,
      message,
      { force: branchHasWidgetOutput(this.inner.sessionManager) },
    );
  }

  return prompt;
}
```

调用点不变，但内部逻辑从 strip-then-build 简化为 wrap-only：

```ts
private applyRuntimePrompts(message?: string): void {
  if (!this.inner.agent.state || this.options.systemPromptDisabled) return;
  const currentPrompt = getSessionSystemPrompt(this.inner);
  const wrapped = this.wrapSystemPrompt(currentPrompt, message);
  if (wrapped !== currentPrompt) {
    setSessionSystemPrompt(this.inner, wrapped);
  }
}
```

变化：
- 删掉 `_lastAppliedPromptKey` 缓存（不再需要，wrap 本身是幂等的）
- 不再调用 `stripPlotModePrompt` / `stripWidgetPromptBlocks`（不需要剥离）
- prompt 始终基于 pi-core 给出的当前状态构建，不会出现不一致

---

## 修订后的实施建议

| 编号 | 方案 | 改动量 | 优先级 |
|---|---|---|---|
| P0a | `applyRuntimePrompts` 改为 `wrapSystemPrompt`（strip→wrap） | ~40 行 | 🔴 立即 |
| P0b | 保留消息级 widget guidelines | 0 行 | — |
| P1  | Engine-agnostic stream layer（有状态拆分） | ~200 行 | 🟡 长期 |
| P2  | Deferred model switch | — | 撤回 |
