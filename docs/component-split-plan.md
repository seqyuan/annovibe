# 巨型模块拆分：已完成与后续

> 触发来源：2026-10-25 review 的第 4 项。目标不是一次重写，而是每步都可回归。

## 判断标准

优先拆「有清晰边界、可独立回归」的部分，而不是按行数切：

1. 状态互斥（例如扩展 UI 与流式状态互不依赖）；
2. 有单一入口（一个 `handleEvent` / 一个纯函数）；
3. 拆完对外 API 不变，调用方零改动；
4. 每一步都能用 `tsc` + `lint` + `npm test` + 页面渲染验证。

## 已完成

### `hooks/useExtensionUi.ts`（2026-10-25）

- 从 `hooks/useAgentSession.ts` 迁出扩展 bridge：`statuses` / `widgets` /
  `dialog` / `notices`、`handleEvent()`、`applyFromState()`、`respond()`、
  `dismissNotice()`。
- `useAgentSession` 2036 行（原 2116），`extension_ui_request` 与
  `extension_error` 两个 case 合并为一次委派。
- 顺带修复：notice 的 `setTimeout` 在卸载/切会话时不再泄漏。

### `hooks/useBashLive.ts`（2026-10-25）

- `bashLive` / `bashRunning` / 60ms flush 与 buffer 迁出；`handleEvent()` 处理
  `bash_execution_start|update|done`，`begin()` / `finish()` 供 `handleBash` 与
  `abort` 使用，`isRunning()` 供 abort 判断是否走 `abort_bash`。
- 父 hook 通过 `onRunningChange` 维护 `agentRunning` / `agentPhase`，`bash_done`
  后的重载仍留在父层（它需要 `loadSession`）。
- `useAgentSession` 2116 → 1993 行（累计两个 hook）。

验收：`POST {type:"bash"}` 实测 `bash_execution_start` → 4 个 update chunk →
`bash_done`，session 文件写入 `bashExecution` 条目，无服务端错误。

## 后续（建议顺序）

### 2. `components/ChatInput` 的模型座位菜单（中风险，~500 行）

拆分目标：`components/ComposerModelMenu.tsx`（root/model/effort 三级面板）
与 `components/ComposerThinkingMenu.tsx`。

前置条件：菜单的打开状态目前由 `ChatInput` 的键盘处理（Arrow/Enter/Esc）与
`modelMenuPane` 共同驱动，需先把「打开/关闭 + 当前 pane + 高亮 index」收敛成
一个 `useMenuNavigation()`，再把 JSX 移出。**不要**只搬 JSX，否则键盘逻辑会分裂到两处。

### 3. `components/SessionSidebar`（中风险，~700 行）

拆分目标：`SessionTreeList`（树渲染 + 展开态）、`ProjectSwitcher`（项目下拉）、
`SidebarFooter`（Models/Settings 入口）。侧栏的 16 个 `useState` 里有一半只服务
树，可以在移动 JSX 时一起下移。

### 4. `components/ModelsConfig`（中风险，~800 行）

拆分目标：`ModelsConfigForm`（provider/model 编辑）、`ModelsConfigTree`（左栏导航）、
`ModelsConfigTest`（连通性测试）。该文件已经接近纯表单，收益主要是可读性。

### 5. `hooks/useAgentSession` 剩余 2036 行

剩余职责：会话加载/SSE 连接与重连、事件归约、流式消息、子代理、fork/导航、
模型与工具切换、滚动。建议先做 1，再评估是否把「SSE 连接生命周期」
（`connectEvents` + 重连 + 恢复）单独抽成 `useAgentStream`——它和状态归约的边界
最清晰，也是历史上最容易出 bug 的地方（0.8.115→0.8.135 的多次修复都在这）。

## 不做的事

- 不为了行数把 `handleAgentEvent` 的 switch 拆成十几个 handler 文件：事件之间存在
  顺序与幂等约束（见 AGENTS.md「SSE events are delta-only」「agent_settled」），
  拆散反而更容易漏掉顺序问题。
- 不在同一步里既搬代码又改行为。
