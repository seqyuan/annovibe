# hello-halo 架构借鉴分析 — 审核回应 (Round 3)

## 概述

审核指出 P0a 的 wrap-only 方案存在两处硬伤：（1）`setActiveToolsByName()` 重建 prompt 后不包含 SOUL/HARNESS/MEMORY/CONTEXT，wrap currentPrompt 无法恢复；（2）去掉 strip 后，`generativeUI` 开关切换、`set_tools` 无 message 场景会留下 stale prompt 块。P2 的结论措辞也偏强。本文逐条修正。

---

## 1. P0a: wrap-only 的 prompt 来源假设错误

**审核意见**：`setActiveToolsByName()` 后 pi-core 重建的 prompt 不含 SOUL/HARNESS/MEMORY/CONTEXT——这些是由 `buildFinalBaseSystemPrompt()` 手工前置的。`wrapSystemPrompt(currentPrompt)` 无法恢复这部分内容。

**批判**：同意。`currentPrompt` 在 `set_tools` 之后已经丢失了 AnnoVibe 注入的前置 prompt 块。wrap 只是再套一层外层标记，不能弥补丢失的内核。

**修正**：在 `AgentSessionWrapper` 上保存一份独立的 AnnoVibe base prompt，每次 `applyRuntimePrompts` 时从这个 base 重建，而不是从当前 prompt 修补。

### 保存 AnnoVibe base prompt

在 `startRpcSession` 中构建并保存：

```ts
// lib/rpc-manager.ts

class AgentSessionWrapper {
  // ...
  private _annovibeBasePrompt = "";
  // ...
}

// startRpcSession 中
const annovibeBasePrompt = buildFinalBaseSystemPrompt({ cwd, agentDir, piSystemPrompt: "" });
// piSystemPrompt 传空：buildFinalBaseSystemPrompt 只构建 SOUL/HARNESS/MEMORY/CONTEXT 层，
// 不包括 pi-core 的 tool/skill/project 指令
wrapper._annovibeBasePrompt = annovibeBasePrompt;
```

### 修改后的 applyRuntimePrompts

```ts
private applyRuntimePrompts(message?: string): void {
  if (!this.inner.agent.state || this.options.systemPromptDisabled) return;

  const settings = readAnnoVibeSettings();
  const plotMode = hasPlotModeTool(this.inner.getActiveToolNames());

  // 1. 获取 pi-core 当前的 system prompt（已含 tool/skill/project 指令）
  const piPrompt = this.inner.agent.state.systemPrompt;

  // 2. 剥离旧的 AnnoVibe 标记块，只留 pi-core 的核心内容
  const rawPiPrompt = stripPlotModePrompt(stripWidgetPromptBlocks(piPrompt));

  // 3. 从 AnnoVibe base prompt + pi-core 核心 prompt 重建完整 prompt
  //    顺序：SOUL/HARNESS/MEMORY/CONTEXT → pi-core 核心 → widget capability → plot mode → widget guidelines
  let prompt = this._annovibeBasePrompt
    ? `${this._annovibeBasePrompt}\n\n${rawPiPrompt}`
    : rawPiPrompt;

  // 4. 应用动态 overlays
  if (settings.generativeUI) {
    prompt = withWidgetCapabilityPrompt(prompt);
  } else {
    // generativeUI 关闭时，确保移除已有的 capability/guidelines 块
    prompt = stripWidgetPromptBlocks(prompt);
  }

  prompt = applyPlotModePrompt(stripPlotModePrompt(prompt), plotMode);

  if (message) {
    prompt = withWidgetGuidelinesForMessage(
      prompt,
      message,
      { force: branchHasWidgetOutput(this.inner.sessionManager) },
    );
  }

  // 5. 写入
  setSessionSystemPrompt(this.inner, prompt);
}
```

### 关键变化

| 变化 | 说明 |
|---|---|
| **保留 strip + rebuild** | 不再声称"不剥离"。strip 在 `generativeUI=false` 切换和 `set_tools` 无 message 时是必要的。 |
| **来源从 currentPrompt 改为 base + piPrompt** | base 保存了 SOUL/HARNESS/MEMORY/CONTEXT，重启后不会丢失。 |
| **不再依赖 `_lastAppliedPromptKey` 缓存** | 每次 `set_tools` 后 piPrompt 内容已变，必须重建。但 prompt/steer/follow_up 只在 message 不同时会有 widget guidelines 差异，strip 成本可接受。 |
| **保留 `stripPlotModePrompt` / `stripWidgetPromptBlocks`** | 不清除旧块无法保证干净重建。 |

---

## 2. P0a: strip 不能省略

**审核意见**：wrap-only 方案在 `generativeUI=false` 时不移除旧 widget 块，在 `set_tools` 无 message 时不清理上一轮的 widget guidelines。当前实现先 strip 再重建是正确的。

**批判**：同意。上一版说"wrap 本身幂等"是错误的——wrap 是追加式幂等（加同样的块两次不会重复），但不会移除"不该存在的块"。

**修正**：恢复 strip 逻辑。上面的 `applyRuntimePrompts` 修正版已包含：
- `stripWidgetPromptBlocks(piPrompt)` — 从 pi-core prompt 剥离旧的 AnnoVibe 块
- `stripPlotModePrompt(prompt)` — 在注入 plot mode 前先剥离已有块
- 条件 strip：`generativeUI=false` 时走 `stripWidgetPromptBlocks(prompt)`

---

## 3. P2 结论措辞修正

**审核意见**：文档说 `setModel` 是"即时、安全的切换"，但产品通过 UI 禁用 streaming 中切模型来规避问题。不宜写成平台性质判断。

**批判**：接受。P2 撤回结论正确，但措辞应该更精确。

**修正**：

```
修正前: "pi-core 的 setModel() 是即时、安全的切换，不需要 deferred"
修正后: "pi-core 的 setModel() 不会 kill/rebuild 底层 session 进程（不同于 Halo 的模型+凭证重建）。
        产品通过 UI 禁用 streaming 中切模型来规避并发风险，现有路径已足够安全。
        deferred mechanism 在当前架构下没有现实场景驱动。"
```

---

## 修订后的方案总结

| 编号 | 方案 | 状态 | 改动量 |
|---|---|---|---|
| P0a | 保存 AnnoVibe base prompt，每次从 base + piPrompt + overlays 重建（保留 strip） | ✅ 可实施 | ~50 行 |
| P0b | 保留 per-message widget guidelines 注入 | — | 0 行 |
| P1  | Engine-agnostic stream layer（有状态拆分） | 🟡 长期 | ~200 行 |
| P2  | Deferred model switch | 撤回 | 0 行 |

### P0a 改动清单

| 文件 | 改动 | 行数 |
|---|---|---|
| `lib/rpc-manager.ts` | `AgentSessionWrapper` 新增 `_annovibeBasePrompt` 字段 | +3 |
| `lib/rpc-manager.ts` | `startRpcSession` 中保存 base prompt | +3 |
| `lib/rpc-manager.ts` | `applyRuntimePrompts` 重写为 base+piPrompt+overlays 重建 | ~40 |
| `lib/rpc-manager.ts` | 删除 `_lastAppliedPromptKey` 字段和缓存逻辑 | -5 |

### 验收标准

1. `set_tools` 后 system prompt 仍包含 SOUL/HARNESS/MEMORY/CONTEXT 前置块
2. `generativeUI=false` 切换后，system prompt 不再含 `<widget-capability>` / `<widget-guidelines>` 块
3. `generativeUI=true` 切换回来，widget 块恢复
4. `set_tools` 无 message 时，上一轮注入的 widget guidelines 被清除
5. `steer` / `follow_up` 的 message 级 widget guidelines 正常工作
6. 30 秒内 10 次 `set_tools` 调用，system prompt 保持一致结构（不累积冗余块）
