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

### 第 1–3 步（2026-10-25 晚）

| 步骤 | 结果 |
|---|---|
| ChatInput 模型/推理菜单 | `components/ComposerModelMenu.tsx`（350 行），ChatInput 2421 → 2190；开关/pane/锚点状态与 outside-click/Esc 仍留在父层 |
| SessionSidebar 树 | `components/SessionTreeItem.tsx`（242 行）+ `lib/session-sidebar-model.ts`（118 行，9 单测），SessionSidebar 1897 → 1576；顺带修掉「父子互相指向」时整棵树消失 |
| ModelsConfig 纯逻辑 | `lib/models-config-model.ts`（8 单测），ModelsConfig 1936 → 1883；GPT-5/DeepSeek 默认值现在有测试保护 |

三步都在**真实浏览器（Playwright + 生产构建）**里验证：`scripts/ui-smoke.mjs`，23 项检查，
其中两项是回归守卫（无限请求循环、shell 模式）。

### 第 4–6 步（2026-10-25 深夜）

| 步骤 | 结果 |
|---|---|
| ChatInput 移动端 overflow 菜单 | `components/ComposerOverflowMenu.tsx`（139 行），ChatInput 2190 → 2143 |
| SessionSidebar 项目切换器 | `components/SidebarProjectSwitcher.tsx`（252 行，含 pin 按钮与行组件），SessionSidebar 1576 → 1377 |
| `useAgentStream`（SSE 生命周期） | `hooks/useAgentStream.ts`（128 行：connect/replay/disconnect/isActive + 重连记账），useAgentSession 1936 → 1932（连接逻辑 55 行外移） |

浏览器验证扩展到 **28 项**，新增：项目下拉列出两个项目、prompt 路径确实建立 agent SSE 连接、失败 prompt 不产生页面错误。
`scripts/ui-fixture.sh` 已入库，夹具可一键重建。

## 后续（建议顺序）

> **当前实际顺序由 `docs/tech-debt.md` 管**：拆分是 trigger-based 的（下次**功能性**改动该文件时
> 才搬，且首步限定 `ModelsConfigTree`）。下面各节保留原始边界分析。

### 2. ~~`components/ChatInput` 的模型座位菜单~~（已完成，见上）

拆分目标：`components/ComposerModelMenu.tsx`（root/model/effort 三级面板）
与 `components/ComposerThinkingMenu.tsx`。

前置条件：菜单的打开状态目前由 `ChatInput` 的键盘处理（Arrow/Enter/Esc）与
`modelMenuPane` 共同驱动，需先把「打开/关闭 + 当前 pane + 高亮 index」收敛成
一个 `useMenuNavigation()`，再把 JSX 移出。**不要**只搬 JSX，否则键盘逻辑会分裂到两处。

### 3. ~~`components/SessionSidebar`~~（树部分已完成；项目切换器与页脚仍可再拆）

拆分目标：`SessionTreeList`（树渲染 + 展开态）、`ProjectSwitcher`（项目下拉）、
`SidebarFooter`（Models/Settings 入口）。侧栏的 16 个 `useState` 里有一半只服务
树，可以在移动 JSX 时一起下移。

### 4. ~~`components/ModelsConfig` 纯逻辑~~（已完成；左栏树已于 0.8.164 抽出）

拆分目标：`ModelsConfigForm`（provider/model 编辑）、`ModelsConfigTree`（左栏导航，**已落地**，
`components/ModelsConfigTree.tsx` 241 行）、`ModelsConfigTest`（连通性测试）。
该文件已经接近纯表单（**2645** 行，2026-11-01 复核；左栏抽出后 0.8.164 为 2380，N1b 的
`modelOverrides` 编辑 +251），收益主要是可读性。**不再为行数继续拆**（见 `docs/tech-debt.md` §1 的裁决）。

### 5. `hooks/useAgentSession` 剩余 ~2283 行

剩余职责：会话加载/SSE 连接与重连、事件归约、流式消息、子代理、fork/导航、
模型与工具切换、滚动。建议先做 1，再评估是否把「SSE 连接生命周期」
（`connectEvents` + 重连 + 恢复）单独抽成 `useAgentStream`——它和状态归约的边界
最清晰，也是历史上最容易出 bug 的地方（0.8.115→0.8.135 的多次修复都在这）。

## 不做的事

- 不为了行数把 `handleAgentEvent` 的 switch 拆成十几个 handler 文件：事件之间存在
  顺序与幂等约束（见 AGENTS.md「SSE events are delta-only」「agent_settled」），
  拆散反而更容易漏掉顺序问题。
- 不在同一步里既搬代码又改行为。

## 0.9 之后的新债务（2026-10-27，行数于 2026-10-31 复核）

0.9 的 E 包把最后两个大文件降到 `AppShell`、`ChatWindow` 量级，但只是搬 JSX。
**行数只作量级参考，不当验收断言**；真实判据是「边界是否收敛、行为是否被测试钉住」。

当前规模（2026-11-01 `wc -l`）：`ModelsConfig` **2645** · `useAgentSession` **2283** · `ChatInput` **2253** ·
`rpc-manager` **1938** · `SessionSidebar` **1450** · `AppShell` **882** · `ChatWindow` **853** ·
`MessageList` **317** · `AppToolbar` **294**。

- `MessageList` 46 个 props、`AppToolbar` 28 个 props，都是纯 pass-through；下一步应按职责分组
  （例如 `MessageList` 拆出 streaming/status 区，`AppToolbar` 用 context 或分组对象），
  否则 memo 化无从下手。
- `AppShell` 里仍有内联箭头回调传给 `ChatWindow`（fork/session 回调），拆分组件时可一并稳定化。
- ~~`formatTokens` 仍有重复实现（`TopBarSessionStats`、`kernel state` 等），下次触碰时抽到
  `lib/format-tokens.ts`。~~ **已完成（0.8.157）**：`lib/format-tokens.ts` 的 `formatTokenCount`
  是唯一实现（`ComposerModelMenu` / `ContextBreakdown` 均引用，带单测；原第三个引用方
  `TopBarSessionStats` 已于 0.8.224 删除）；不要再新增本地格式化副本。
- `useWorkspaceTabs` 的 `withTab` 返回原数组（避免无谓 re-render）并做了 `readonly → T[]` 断言；
  调用方不得修改返回值。
