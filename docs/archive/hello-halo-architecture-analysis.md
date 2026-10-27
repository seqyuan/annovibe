# hello-halo 架构借鉴分析

## 背景

对比 `/Volumes/process/tmp/hello-halo` 与 annovibe 的架构，识别可借鉴的设计模式。hello-halo 是 Claude Code SDK 驱动的 Electron 桌面应用，100% AI 生成。annovibe 是 Next.js Web 应用，基于 pi-core AgentSession。

两者架构上下文不同（桌面 vs Web），但部分设计模式可迁移。

---

## hello-halo 架构概览

```
src/main/services/agent/
├── session-manager.ts      # 会话生命周期：创建、复用、清理、配置变更失效
├── session-consumer.ts     # 持久 REPL 消费者：整个会话生命周期运行
├── stream-processor.ts     # 消费标准化事件流 → 更新 UI 状态
├── event-normalizer.ts     # 引擎事件 → Claude Code SDK 标准协议
├── module.ts               # SDK facade：createSession / query
├── resolved-sdk.ts         # SDK 解析与初始化
├── system-prompt.ts        # 系统 prompt 模板（纯占位符）
├── permission-handler.ts   # 工具权限管理
├── subagent-handler.ts     # 子 Agent 管理
├── mcp-manager.ts          # MCP 服务器管理
├── send-message.ts         # 消息发送
├── inject-message.ts       # 消息注入
└── types.ts                # 类型定义
```

**核心设计原则**：
- 引擎无关：任何 AI 引擎只需实现 normalizer，UI 层不变
- System prompt 一次构建：运行时不动 prompt
- Session 状态机管理：创建/复用/失效/重建有明确的状态转换

---

## 可借鉴点

### 1. System prompt 只在 Session 创建时构建一次

**hello-halo 做法** (`system-prompt.ts`)：

```ts
// 纯模板，{{PLACEHOLDER}} 占位
export const SYSTEM_PROMPT_OFFICIAL = `...{{workDir}}...{{modelInfo}}...{{today}}...`

// 在 session 创建时一次性 resolve 所有占位符
function buildPrompt(context: SystemPromptContext): string {
  return SYSTEM_PROMPT_OFFICIAL
    .replace('{{workDir}}', context.workDir)
    .replace('{{modelInfo}}', context.modelInfo ?? '')
    // ...
}
```

session 生命周期中系统 prompt **从不被重写**。工具变更、模型切换都不影响 prompt。

**annovibe 当前做法** (`lib/rpc-manager.ts`)：

```ts
// applyRuntimePrompts 在以下场景触发：
// 1. prompt  → preparePromptContext → applyRuntimePrompts(message)
// 2. get_state → applyRuntimePrompts()
// 3. steer   → preparePromptContext → applyRuntimePrompts(message)
// 4. follow_up → preparePromptContext → applyRuntimePrompts(message)
// 5. set_tools → applyRuntimePrompts()

private applyRuntimePrompts(message?: string): void {
  // 每次 strip → re-inject widget/plot blocks
  const basePrompt = stripPlotModePrompt(stripWidgetPromptBlocks(currentPrompt));
  const withCapability = withWidgetCapabilityPrompt(basePrompt);
  const withPlot = applyPlotModePrompt(withCapability, plotMode);
  // ...
}
```

**问题**：
- 「strip → re-inject」意味着 prompt 每轮都在重写
- 对 prompt 结构敏感的模型（GPT 系列），频繁重写可能导致模型困惑
- `widget-guidelines` 和 `workbench-guidelines` 块被反复注入/移除
- 已局部修复（key 缓存、移除 analysis-report、移除 get_state 调用），但架构不干净

**建议**：

将 `buildFinalBaseSystemPrompt` + widget guidelines + plot mode prompt 在 `startRpcSession` 时**一次性构建完整 system prompt**，之后 `set_tools` / `steer` / `follow_up` 不再触碰 system prompt。

```ts
// 理想：startRpcSession 时一次性构建
function buildAnnVibeSystemPrompt(input: {
  cwd: string;
  agentDir: string;
  piSystemPrompt: string;
  settings: AnnoVibeSettings;
  toolNames: string[];
  sessionManager: AgentSessionLike['sessionManager'];
}): string {
  const basePrompt = buildFinalBaseSystemPrompt({ cwd, agentDir, piSystemPrompt });

  // 注入 widget capability（一次）
  const withCapability = settings.generativeUI
    ? withWidgetCapabilityPrompt(basePrompt)
    : stripWidgetPromptBlocks(basePrompt);

  // 注入 workbench guidelines（一次）
  const plotMode = hasPlotModeTool(toolNames);
  const withPlot = plotMode
    ? withPlotModePrompt(stripPlotModePrompt(withCapability))
    : stripPlotModePrompt(withCapability);

  return withPlot;
}

// startRpcSession 中
const finalPrompt = buildAnnVibeSystemPrompt({ ... });
inner.agent.state.systemPrompt = finalPrompt;

// set_tools 中：仅调用 inner.setActiveToolsByName，不碰 system prompt
// pi-core 内部会处理 tool 可见性变更对 prompt 的影响
```

**收益**：
- 消除 runtime prompt churn，对 GPT 模型兼容性有本质改善
- `applyRuntimePrompts` 整段可以删除
- `_lastAppliedPromptKey` 缓存可以删除
- 代码量减少 ~40 行

---

### 2. Engine-agnostic stream layer（引擎无关事件流）

**hello-halo 做法**：

```
Codex Engine → event-normalizer.ts → Claude Code SDK 标准事件 → stream-processor.ts → UI
```

`event-normalizer.ts` 定义了完整的 Codex → CC 事件映射（40+ 种通知类型），把引擎特有的事件格式翻译成 UI 层统一消费的标准协议。切换引擎只需换 normalizer，UI 零改动。

**annovibe 当前做法**：

```
pi-core AgentSession.subscribe() → SSE → ChatWindow.handleAgentEvent → UI
```

`handleAgentEvent` 在 `hooks/useAgentSession.ts` 中直接处理 pi 的原始事件格式（`agent_start`, `message_start`, `message_update`, `message_end`, `tool_execution_start`, `tool_execution_end` 等）。

**问题**：
- handler 和 UI 更新逻辑耦合：事件解析、消息构建、状态更新都在同一个函数里
- 如果未来换引擎（非 pi-core），需要重写整个 handler

**建议**：

抽 event-normalizer 层，负责「pi 事件 → 标准消息协议」的转换：

```ts
// 新文件：lib/event-normalizer.ts
function normalizePiEvent(event: AgentEvent): NormalizedEvent {
  switch (event.type) {
    case 'agent_start':
      return { type: 'session:start', phase: 'waiting_model' };
    case 'message_start':
    case 'message_update':
      return { type: 'message:delta', message: normalizeToolCalls(event.message) };
    case 'message_end':
      return { type: 'message:complete', message: normalizeToolCalls(event.message) };
    case 'tool_execution_start':
      return { type: 'tool:start', toolCallId: event.toolCallId, toolName: event.toolName };
    case 'tool_execution_end':
      return { type: 'tool:end', toolCallId: event.toolCallId };
    case 'agent_end':
      return { type: 'session:end' };
    // ...
  }
}
```

UI 层只消费 `NormalizedEvent`，不感知 pi 原始事件格式。

**收益**：
- 长期：引擎可替换
- 短期：handler 逻辑更清晰，测试更容易
- 改动量中等：主要是拆分现有 `handleAgentEvent` 逻辑

---

### 3. Session 配置变更优雅重建（Deferred model switch）

**hello-halo 做法** (`session-manager.ts`)：

```ts
// 切换模型时：
// 1. 不从外部 kill 正在运行的 session
// 2. 标记 pendingConsumerRebuilds.add(conversationId)
// 3. 当前 turn 跑完后，consumer 检查标记 → break 循环
// 4. 下次 sendMessage 时自动重建 session

const pendingConsumerRebuilds = new Set<string>()
```

**annovibe 当前做法**：

```ts
// set_model 直接调用 this.inner.setModel(model)，立即切换
// 如果 agent 正在运行，行为不可预期
case "set_model": {
  await this.inner.setModel(model);
  return { id: model.id, provider: model.provider };
}
```

**问题**：
- 正在 streaming 时切模型，pi-core 内部可能取消当前请求、浪费已消费的 token
- `set_tools` 同理——运行中改工具集可能导致 agent 行为不一致

**建议**：

仅对 `set_model` 加 deferred 机制：

```ts
case "set_model": {
  if (this.isBusy()) {
    // agent 正在运行，标记 pending，当前 turn 完成后自动切换
    this._pendingModel = { provider, modelId };
    return { deferred: true };
  }
  await this.inner.setModel(model);
  return { id: model.id, provider: model.provider };
}

// agent_end handler 中：
if (this._pendingModel) {
  await this.inner.setModel(this._pendingModel);
  this._pendingModel = null;
}
```

`set_tools` 不适用 deferred（工具可见性变更需要立即生效）。

**收益**：
- 避免在 streaming 中切换模型造成的 token 浪费
- 改动量小：~20 行

---

### 4. Session 进程复用

**hello-halo**：V2 session 缓存底层 CC 子进程，同 conversation 多轮对话不重启进程。

**annovibe**：已通过 kernel-lite runtime 复用 R/Python 进程。`AgentSessionWrapper` 10min idle timeout 后销毁。

**不适用**：Web 服务的进程管理模型与桌面 app 不同。annovibe 的 Next.js 无状态架构不适合无限期 hold 子进程。保持现有 idle timeout 设计。

---

## 实施建议

| 优先级 | 借鉴点 | 改动量 | 预期收益 |
|---|---|---|---|
| 🔴 P0 | System prompt 一次构建 | 中等（~80 行新增，~40 行删除） | 解决 GPT 适配问题 |
| 🟡 P1 | Engine-agnostic stream 层 | 大（抽 event-normalizer） | 长期架构收益 |
| 🟢 P2 | set_model deferred | 小（~20 行） | 提升稳定性 |

**建议执行顺序**：P0 → P2 → P1

P0 直接解决 GPT "不干活" 的问题根因。P2 改动最小。P1 属于架构重构，需要单独讨论和评估时机。
