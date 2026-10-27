# 任务 E：`AppShell` / `ChatWindow` 拆分（最后两个大模块）

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（「Module size」「Hook callbacks must be identity-stable」「Agent event reducer」「Browser smoke test」）
2. `docs/roadmap-0.9.md` §2.E
3. `docs/component-split-plan.md`（已完成 7 步的手法与教训）
4. `components/AppShell.tsx`（1283 行）、`components/ChatWindow.tsx`（1059 行）、`hooks/useAgentSession.ts`
5. `scripts/ui-fixture.sh`、`scripts/ui-smoke.py`

## 基线

`tsc` / lint 0 warning / `npm test` 189 / UI smoke 28/28。上一个模块（`useAgentSession`）已拆到 1826 行，
本轮目标是最后两个大文件。

## 目标（按顺序，一步一个提交）

1. `components/AppToolbar.tsx`：顶部栏（标题/自动命名按钮/主题/生成式 UI/设置/右侧面板），纯 props。
2. `hooks/useWorkspaceTabs.ts`：标签增删/激活/文件标签去重，纯逻辑 + 单测（`lib/*.test.mjs` 风格）。
3. `components/MessageList.tsx`：`ChatWindow` 的消息区域（滚动容器 + `MessageView` 循环 + minimap 挂载点）+
   流式占位渲染，接收 `messages/entryIds/streamState/scrollRefs/onFork/onContinue`。

**硬性约束**
- 只搬 JSX/状态，不改行为；对外 props 不变。
- 凡是成为 effect 依赖的回调必须身份稳定（参考 `hooks/useBashLive.ts` 的 ref 手法）。
- 不重写 `handleSend` / fork / navigate 的时序逻辑。

## 步骤

1. 每步：搬代码 → `tsc` → `npm run lint` → `npm test` → **构建 + 浏览器冒烟**。
2. 冒烟前先 `npm run build`（不要与 dev 同时用 `.next`），用 `next start` + `scripts/ui-fixture.sh`：
   ```bash
   npm run build
   PI_CODING_AGENT_DIR=/tmp/ui-test node_modules/.bin/next start -p 31234 &
   scripts/ui-fixture.sh && python3 scripts/ui-smoke.py     # 期望 28/28
   ```
3. 扩展冒烟（新增 3 项，覆盖 `useWorkspaceTabs`）：从文件树打开一个文件标签 → 切回 Chat 标签 →
   关闭该文件标签；断言标签条与内容区正确。
4. 手工确认（无法自动化的）：拖拽侧栏/右栏宽度、移动端侧栏开合、设置对话框、分支导航器切换。

## 验收

- `AppShell` ≤ 950 行、`ChatWindow` ≤ 850 行；新模块各自 ≤ 350 行。
- 冒烟 **31/31**（28 + 标签 3 项）；`npm test` 全绿（含 `useWorkspaceTabs` 的单测）。
- 无行为回归：消息流式、fork、分支切换、文件标签、设置面板、移动端布局。

## 提交与发布

- 三个提交：`refactor(appshell): extract the top toolbar` / `refactor(tabs): move workspace tab state into a hook` /
  `refactor(chat): extract the message list`。
- 发版按 `AGENTS.md`（patch），**push 前贴出门禁与冒烟结果**。

## 不要做

- 不要同时搬两类职责（工具栏 + 标签放一个提交会让回滚困难）。
- 不要在没有冒烟通过的情况下继续下一步。
- 不要引入新的状态管理库。
