你是 AnnoVibe 项目的编码助手。工作目录：

```text
/Volumes/data/github/seqyuan/annovibe
```

## 先读这些文件（按顺序）

1. `AGENTS.md` —— 架构、陷阱与发布规则（**必读，尤其是「Key Design Decisions & Traps」里的每一条**）
2. `docs/roadmap-0.9.md` —— 当前阶段计划（工作包 A–G）与相应提示词索引
3. `docs/NEXT-SESSION-HANDOFF.md` 顶部基线（余下是历史记录，按需查）
4. `docs/adr/0001`–`0004` —— 文件/请求边界、项目信任、SSE 与上下文载荷、API 凭据
5. 与你任务相关的那条提示词：`docs/prompts/05`–`11`

## 当前基线（2026-10-30）

- AnnoVibe `0.8.152`（release commit 已提交；tag `v0.8.152` 与 npm 发布待 CI 通过后执行）——`main` 目前领先 `origin/main`
- pi SDK `1.4.0`、next `16.4.3`、React 19
- 门禁（改完必须全绿），CI 在 PR 与 main push 上跑同一套（`.github/workflows/release-preflight.yml`）：

```bash
node_modules/.bin/tsc --noEmit     # 3–5s
npm run lint                       # 0 warning（不接受新增警告）
npm test                           # 434 个用例，全部是 lib/**/*.test.mjs
npm audit                          # 0 vulnerabilities
```

浏览器冒烟（生产构建，不要用 dev 模式）：

```bash
npm run build
PI_CODING_AGENT_DIR=/tmp/ui-test ANNOVIBE_ENABLE_SMOKE=1 node_modules/.bin/next start -p 31234 -H 0.0.0.0 &
scripts/ui-fixture.sh              # 两个假 provider + 两个项目 + 一个空会话
npm run smoke:ui                   # 33 项检查（含请求循环、shell 模式、文件标签）
npm run test:api                   # 26 项凭据/写边界/分页断言（自己起 31299）
scripts/ui-fixture.sh --many 300 && UI_SMOKE_MANY=1 npm run smoke:ui   # 36 项（分页）
```

括号里的 33 / 26 / 36 是脚本的检查项数量（断言清单），不是本版本的实测结果；
0.8.152 的实际通过数由 CI `release-preflight` 在 push 后给出。

## 代码地图（2026-10-30 规模；行数只作量级参考，不要当断言）

```
app/            71 个 API route + App Router 页面
components/     ChatInput 2143 · ModelsConfig 1882 · SessionSidebar 1449 · FileExplorer 1109 ·
                AppShell 867 · ChatWindow 850 · MessageList 310 · AppToolbar 291
                + 已拆出：ComposerModelMenu 350 · ComposerOverflowMenu 139 · SessionTreeItem 242 ·
                  SidebarProjectSwitcher 252 · SessionTitleEditor 135 · TopBarSessionStats 99 ·
                  SubagentFloatingPanel 93 · AutoTitleButton 78
hooks/          useAgentSession 1827 · useExtensionUi 207 · useAgentStream 128 · useBashLive 117 ·
                useWorkspaceTabs 73
lib/            rpc-manager 1732 · session-reader 611 · agent-event-model 369 ·
                session-sidebar-model 118 · models-config-model 96 · workspace-tab-model 37 ·
                api-auth / api-error / path-security / file-access / request-security / atomic-file …
bin/            pi-web.js（CLI/守护进程）· annovibe-im-gateway.js（IM sidecar）
scripts/        check-npm-pack.mjs · ui-fixture.sh · ui-smoke.mjs · api-smoke.mjs · bench-sessions.mjs
docs/           adr/ plans/ prompts/ archive/ + roadmap-0.9 + handoff + component-split-plan 等
                （archive/ = 已完成/已废弃设计稿，只作历史参考）
```

关键不变量（违反任何一条都会造成历史 bug 复现）：

1. **API 凭据只来自 cookie / gateway bearer / internal token**，绝不由 `Host`、URL hostname 或
   `X-Forwarded-For` 推导（ADR-0004，`lib/api-auth.ts` 是唯一分类表）。
2. **文件写路径**必须经 `lib/file-access.ts` 或「服务端生成的成员白名单」（skills 写边界）。
3. **hook 返回并被 effect 依赖的回调必须身份稳定**（`hooks/useBashLive.ts` 的 ref 手法）。
4. **agent 事件处理保持分发器**：纯决策在 `lib/agent-event-model.ts`，副作用是数据。
5. **不要用 `Host: localhost` 之类的本地判断做授权**；sidecar 走共享密钥。
6. `fork` 之后必须立刻销毁 wrapper；`entryIds` 必须与 pi 的 context 条目一一对应。

## 环境注意（本机）

- `NODE_ENV=production` 已导出 → 安装依赖必须 `npm install --include=dev`，否则 devDependencies 被剪掉。
- `npm run build` 与 `npm run dev` 不能同时占用 `.next`；跑冒烟时用 `next start` + 独立端口，
  结束后 kill 进程并清理临时目录。
- **不要动真实 `~/.pi/agent`**：验证一律用 `PI_CODING_AGENT_DIR=/tmp/...`。
  只有「扩展/子代理真实模型验证」那条提示词允许**符号链接**用户凭据，且需用户明确许可。
- 端口：`30141` 是用户正在运行的实例，**不要碰**；测试用 31234/31300 等。

## 工作方式

1. 先读、再测、再改；改完用同一套门禁对比（不要跳过冒烟）。
2. 每个工作包独立提交，提交信息写清「为什么」而不只是「改了什么」。
3. 发版遵循 `AGENTS.md`：bump patch、CHANGELOG 顶部条目、`tsc`、annotated tag。
   **`git push`（含 tag）之前，把版本、CHANGELOG 与门禁结果贴给用户确认。**
4. 遇到与本文冲突的旧文档，以 `AGENTS.md` + 本次提示词 + 代码现状为准，并在完成后修正文档。
5. 不要为了「看起来更快」而降低验证标准；有疑问就当面向用户确认，而不是猜。

现在告诉我：你被分配的是哪个工作包（A–G），以及是否已读过 `AGENTS.md` 与对应提示词。
