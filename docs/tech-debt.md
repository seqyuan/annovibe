# AnnoVibe 技术债务清单

> **基线**：`0.8.159`（`main` == `origin/main`），门禁 `npm test` **592** / `npm run test:api` **60** /
> `npm run smoke:ui` **33**（`--many 300` 时 **36**）。
> **来源**：`docs/plans/2026-10-31-project-review-recommendations.md` §8 的审稿裁决（R0–R6）。
>
> 这里**不是路线图**。每条都是 trigger-based：不到触发条件就不做，做到验收条件即可关闭。
> 不做 0.10 roadmap（见 §8.7）——新债直接加在本文，写完删旧条目，别另开文件。
>
> 格式：`## 标题` + **现状** / **触发条件（什么时候做）** / **验收** / **出处**。

## 目录

1. [拆分 ModelsConfig / ChatInput / useAgentSession](#1-拆分-modelsconfig--chatinput--useagentsession)
2. [rpc-manager 纯逻辑抽测](#2-rpc-manager-纯逻辑抽测)
3. [ui-smoke 第二步：fork / branch / trust / deferred media](#3-ui-smoke-第二步fork--branch--trust--deferred-media)
4. [bundled devDependencies 的审计盲点](#4-bundled-devdependencies-的审计盲点)
5. [models.dev 价格目录](#5-modelsdev-价格目录)
6. [已经落地、不要重复做的项](#6-已经落地不要重复做的项)
7. [空会话 fork 返回的 newSessionId 不可读](#7-空会话-fork-返回的-newsessionid-不可读latentapi-only)

---

## 1. 拆分 ModelsConfig / ChatInput / useAgentSession

**现状**（2026-10-31 `wc -l`，行数只作量级参考）：`ModelsConfig` **2569** · `useAgentSession` **2283** ·
`ChatInput` **2253** · `rpc-manager` **1927** · `SessionSidebar` **1450** · `AppShell` **882** ·
`ChatWindow` **853**。三个巨型模块都**没有再拆**：`ModelsConfig` 的左栏树仍是内联 JSX，
`components/ModelsConfigTree.tsx` 尚不存在；`handleAgentEvent` 仍是分发器（这条不许破）。

**触发条件**：下次对其中**任一文件**做**功能性**改动（新增/改变交互、修行为 bug）时，顺手按边界搬一块。
**不要**为了行数单独立项、单独提交——0.8.156–0.8.159 连续四版都在同一片代码改行为，
现在纯搬家会让热区叠冲突，风险最大的是 models.json 凭据写-only 往返（组件层没有冒烟）。

- 首步**只限** `ModelsConfigTree`（左栏 provider/model 导航），边界与目标文件名见
  `docs/component-split-plan.md` §4：`ModelsConfigForm` / `ModelsConfigTree` / `ModelsConfigTest`。
- 拆分**不得**改变对外 props，也不得改动凭据写-only 往返语义（review §8.5-4）。
- `ChatInput` / `useAgentSession` 先做「props 穿透收敛」（`MessageList` 46 props、`AppToolbar` 28 props
  按职责分组），不要按行数切 `switch`。

**验收**（行为断言，**不接受**「行数明显下降」）：

- `lib/models-config-model.test.mjs` / `models-config-secrets.test.mjs` / `models-config-header-draft.test.mjs`
  / `models-config-sanitize.test.mjs` 全绿，且新增的组件 props 有等价断言；
- 三条硬行为必须仍被测试钉住：**凭据留空 = 沿用磁盘值**（不是清空）、**`headersRemoved` 墓碑**（显式删除才生效）、
  **`apiKeyFrom` 带 key 改名**（provider 改名后 key 跟着走）；
- `npm run smoke:ui` 的 models config 检查仍绿（打开设置 → Models → provider 列表/详情渲染）；
- `tsc` + `lint` 零新增警告；对外 API 不变（调用方零改动）。

**出处**：review §3.2 I1、§8.3 I1 裁决（「行数不是缺陷」）、§8.4 R4「缓（trigger-based）」、§8.5-4。

---

## 2. rpc-manager 纯逻辑抽测

**现状**：`lib/rpc-manager*.test.mjs` **不存在**，`rpc-manager.ts` 1927 行里可测的纯逻辑混在
AgentSession 编排里。已有测试覆盖的**不要重复**：`projectClientEvent` → `lib/agent-event-wire.test.mjs`；
`planEventReplay` → `lib/sse-replay.test.mjs`；`toModelSelectionError` → `lib/model-selection-error.test.mjs`；
事件归约 → `lib/agent-event-model.test.mjs`。

fork 的可观测契约（两次连续 fork 的 `parentSession` 都指回原文件）已由 `test:api` 18c–18e 覆盖；
但 `send("fork")` 里那句 `this.destroy()` **没有**「删掉即红」的断言：当前实现每次 fork 都另开一个
`SessionManager.open()`，所以即使不 destroy，`parentSession` 链仍然正确（灵敏度探针验证过）。
它只在 fork 改为复用 `inner.sessionManager` 时才变成 load-bearing —— 动那段代码时请按
`AGENTS.md`〈Fork must destroy the wrapper immediately〉人工确认，不要因为「测试没红」就删除它。

**触发条件**：下次改 `rpc-manager.ts` 的这几处时一起抽（每项都是「搬 + 4~8 条断言」，不 mock 整个 AgentSession）。
三项都是把 `if/else` 变成表，**不改行为**：

1. **`classifyCompactionError`**（当前 L166，已 `export`）→ 搬到 `lib/compaction-error.ts`，
   覆盖 4 个分支：`already-compacted`（"already compacted"）/ `too-short`（"too small" / "nothing to compact" /
   "too short"）/ `cancelled`（"cancelled" / "abort"）/ `failed`（其余，含非 Error 输入与空 message）。
2. **`planFork(entry)`**：把 `case "fork"` 里的分支判断抽成纯函数，返回
   `entry.parentId ? { kind: "branched", from: parentId } : { kind: "empty", parentSession }`
   （无 parentId = 空会话 + `parentSession` 指回原文件）；session 创建/`destroy()` 仍留在 wrapper 里。
3. **busy 门闩表**：7 处 `if (this.isBusy()) throw new SessionBusyError(...)`
   （`set_model` / `fork` / `navigate_tree` / `set_thinking_level` / `compact` / `set_tools` / `append_message`）
   → 一张 `assertCommandAllowed(type, state)` 表；`prompt`（还要看 `activePromptRunId`）与
   `bash`（还要看 `inner.isBashRunning`）保留在表外，作为显式例外写在注释里。

**验收**：新文件带 `*.test.mjs`，覆盖上面列出的分支/命令，`npm test` 从 592 只增不减；
`rpc-manager.ts` 对外导出与命令返回体不变；`test:api` 60/60 不变；不引入对 SDK 的 mock。

**出处**：review §3.2 I2、§8.3 I2 裁决、§8.4 R5。注：`destroy()` 本身不可由 HTTP 观测，
不要在拆分时把它当成「已被测试保护」的代码。

---

## 3. ui-smoke 第二步：fork / branch / trust / deferred media

**现状**：fork 与 in-session branch 的**契约**已在 api 层钉住（`scripts/api-smoke.mjs` 的 R1 段：
连续 fork 两次、`?leafId=` 选分支）；file-tree symlink 逃生（entry 语义 delete/rename + 写入侧）是 19a–19g；
`POST /api/apps` 越界 403 是 20；`!cmd` 凭据是 21a/21b。`scripts/ui-smoke.mjs` **仍然没有** fork、
branch、project-trust 横幅、deferred media 的浏览器断言——这几条只有人工回归
（`docs/manual-verify-checklist.md` §F）。

**触发条件**：下次动 `MessageView` / `BranchNavigator` / `ProjectTrustBanner` / `SessionMediaContext`
或侧栏右键菜单时，补对应的浏览器断言（一次一条，别一次做完）。

- **fork / in-session branch（浏览器版）**：`scripts/ui-fixture.sh` 播种一个**带对话**的 JSONL
  （user + assistant + 两个共享 parent 的 assistant 叶子，格式见 AGENTS「Pi Session File Format」），
  用 `page.on("dialog", d => d.accept())` 过掉 `window.confirm`，断言新会话出现在侧栏树、
  `BranchNavigator` 切换后正文确实变；
- **project-trust 横幅**：需要第三个 cwd（未信任）——注意它会牵动 `GET /api/models` 的
  `projectTrusted` 断言，别把已有的 models 检查踩红；
- **deferred media**：**优先钉在 api 层**（`/api/sessions/[id]?deferMedia=1` + `/media?kind=…` 的
  200/索引正确性），浏览器版只做「展开后图片真的出现」这一条。

**验收**：新增断言数写回 `docs/prompts/00-context-primer.md` 与 `docs/NEXT-SESSION-HANDOFF.md`
（同一 commit）；`npm run smoke:ui` 全绿（33 → N），`--many 300` 仍多 3 项；
不引入真实模型调用/真实凭据（review §8.5-1）。

**出处**：review §3.2 I3、§8.3 I3 裁决（范围重写：`navigate_tree` 走 `GET /context?leafId=`，compaction
需要真模型）、§8.4 R1/R2、§8.5-1。

---

## 4. bundled devDependencies 的审计盲点

**现状**：`package.json` 的 `files` 发布 `.next`，而 `mermaid` 是 **devDependency**、`dompurify` 经它
被打进 client bundle（`.next/static/chunks/*.js` 两者都命中）。我们的门禁 `node scripts/audit-prod.mjs`
跑的是 `--omit=dev`，**结构上看不见**这些包：

- prod：**3 moderate**，全部来自 `GHSA-G3HV-75WG-M249`（minimatch 传递链，上游无 fix，已白名单）；
- 全量 `npm audit --include=dev`：**29 项 = 0C/3H/18M/8L**；剩余 high 是 `linkify-it` ×2 与
  `pdfjs-dist`（需 major 6.x）。
- 0.8.159 前的处置：`npm audit fix --include=dev` 把 `mermaid 11.15.0 → 11.17.2`、
  `dompurify 3.4.11 → 3.4.17`、`js-yaml → 4.3.2`（只动 `package-lock.json`），实测生产构建 +
  `test:api` 60/60 + `smoke:ui` 33/33 + 浏览器内 mermaid 渲染通过。

**触发条件**：**每季度人工跑一次** `env -u NODE_ENV npm audit --include=dev`（本机默认导出
`NODE_ENV=production`，裸 `npm audit` 会把 devDependencies 当 extraneous），或上游发布安全通告时随时跑。
升级后必须重跑生产构建 + `smoke:ui`（widget/markdown/mermaid 渲染都在链上）。

**明确不做**：

- 不为「保险」升 `mermaid` **大版本**（渲染行为变化面远大于收益）；
- 不给 `minimatch` 加顶层 `overrides` 硬升（会改 pi 自身的 glob 行为；白名单里已写原因与复审条件）；
- 不因为「prod 是 3 moderate」就下调 `--audit-level`。

**验收**：每次季度复核在本文追加一行「日期 / 命令 / 结果 / 处置」；白名单条目只能靠升级删除，
不能靠放宽条件。

`pdfjs-dist` 单列（它与「是否要做 PDF」无关）：

- **现状**：PDF 预览**已经在发布路径上** —— `components/viewers/PdfViewer.tsx`（`import("pdfjs-dist/…")`）
  与 `components/ChatInput.tsx` 的 PDF 附件解析都用它；`pdfjs-dist@5.7.x` 是 `devDependency`，
  但会随 `.next` 发布，命中 `GHSA-hq66-cqwq-w95j`（high，恶意 PDF 可执行 JS；修复需 major 6.x）。
- **触发条件**：季度全量 audit 仍报 high，或产品要动 PDF 预览/附件解析时。
- **验收**：升到 6.x 后 `PdfViewer` 渲染 + `ChatInput` 附件提取在 `smoke:ui` 与手工清单里都通过；
  不能只跑 `npm test`（它不加载 pdfjs 的 worker）。

**出处**：review §3.2 I4、§8.2（「门禁盲点 + 实测有洞」）、§8.5-2。

---

## 5. models.dev 价格目录

**现状**：**已明确不做（产品决定）**。当前没有任何代码路径读取 `models.dev` 的价格/上下文目录，
`composer` 的上下文窗口来自本地 `models.json` 与 SDK catalog；因此不存在「价格目录过期」的 bug，
只是没有该能力。

**触发条件**：无。仅当产品侧要求「按 token 估算成本」时重新评估（需先定数据来源与缓存策略）。

**验收**：不适用——重新评估前**不要**在 models.json / `/api/models` 里加价格字段。

**出处**：review §8.3 M4 驳回（「无对象、无判据」）→ 记录为不排期的产品决定。

---

## 6. 已经落地、不要重复做的项

- **R1 fork / branch（api 层）**：`test:api` 连续 fork 两次（第二个 fork 必须基于干净状态）+
  `?leafId=` 选分支。
- **R2 file-tree entry 语义**：`test:api` 19a–19g（symlink 目录下的 delete/rename/write → 403，root 内普通文件 → 200，删 link 条目本身不删目标）。
- **M3 `/api/apps` 越界**：`test:api` 20（cwd 在 roots 外 → 403）；401 已由 `session` 默认分支覆盖。
- **I5 `!cmd` 凭据边界**：`test:api` 21a（请求体 `!cmd` 不执行）+ 21b（磁盘上同一个 `!cmd` 确实执行，正向对照）。
- **`formatTokens` 重复实现**：0.8.157 已抽到 `lib/format-tokens.ts`（`formatTokenCount`，带单测）；
  不要再在组件里写本地格式化副本。
- **ADR-0003 事实注记**：`projectClientEvent()` 是转发 `assistantMessageEvent` 只删 `partial`
  （`lib/agent-event-wire.ts`），pi 1.4 的 `message_update` 仍携带 `partial`，wire 保持 delta-only。

**出处**：`scripts/api-smoke.mjs`（19a–21b、R1 段）、`lib/format-tokens.ts`、
`docs/adr/0003-sse-and-context-payloads.md`。

---

## 7. 空会话 fork 返回的 `newSessionId` 不可读（latent，API-only）

**现状**：`lib/rpc-manager.ts` 的 `case "fork"` 在 `!entry.parentId` 分支里
`SessionManager.create()` + `newSession({ parentSession })`，随后再 `SessionManager.open(newSessionFile)`。
pi 1.4 只在第一条 user/assistant 消息时物化 `.jsonl`，于是：

- `open()` 打开一个不存在的文件 → 内部重新 `newSession()`，`getSessionId()` 与文件名里的 id 不一致；
- 路由把**新的** id 与文件名写进缓存，但 `resolveSessionPath()` 用 `statSync` 校验失败 → `GET /api/sessions/<id>` 404。

`test:api` 18k 把这条可观测契约钉成「两形态都接受」（今天 404；若将来落盘则必须 200 且
`totalMessages === 0`、`parentSession` 指回原文件）。

**触发条件**：UI 在首条 user 消息上不渲染 Fork（`MessageView` 的 `idx===0 && role==="user"` 排除），
所以今天只有直接调 API 会命中。**修法不能只改一行**：要么让文件在建会话时立即物化（写 header），
要么统一 id 来源（`newManager.getSessionId()`）+ 让 `resolveSessionPath` 接受「已分配但未落盘」的会话。

**验收**：18k 从「两形态」收紧为单一期望（200 + 可读 + `totalMessages === 0`），
且 `GET /api/sessions?cwd=` 能列出该会话。

**出处**：review 执行轮 18k 探针（`/tmp/model-ui-review/rec-w-f-report.md` §3）。
