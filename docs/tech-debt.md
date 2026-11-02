# AnnoVibe 技术债务清单

> **基线**：`0.8.168`（`main` == `origin/main`），门禁 `npm test` **641** / `npm run test:api` **72** /
> `npm run smoke:ui` **47**（`--many 300` 时 **50**）。
> **来源**：`docs/plans/2026-10-31-project-review-recommendations.md` §8 的审稿裁决（R0–R6）。
>
> 这里**不是路线图**。每条都是 trigger-based：不到触发条件就不做，做到验收条件即可关闭。
> 不做 0.10 roadmap（见 §8.7）——新债直接加在本文，写完删旧条目，别另开文件。
>
> 格式：`## 标题` + **现状** / **触发条件（什么时候做）** / **验收** / **出处**。

## 目录

1. [拆分 ModelsConfig / ChatInput / useAgentSession](#1-拆分-modelsconfig--chatinput--useagentsession)
2. [rpc-manager 纯逻辑抽测（已关闭）](#2-rpc-manager-纯逻辑抽测)
3. [ui-smoke 第二步：fork / branch / trust / deferred media](#3-ui-smoke-第二步fork--branch--trust--deferred-media)
4. [bundled devDependencies 的审计盲点](#4-bundled-devdependencies-的审计盲点)
5. [models.dev 价格目录](#5-modelsdev-价格目录)
6. [已经落地、不要重复做的项](#6-已经落地不要重复做的项)
7. [空会话 fork 的 newSessionId 不可读（已修复）](#7-空会话-fork-的-newsessionid-不可读)
8. [三处会话 header 物化的 flag 语义不一致（已统一，0.8.167）](#8-三处会话-header-物化的-flag-语义不一致已统一08167)
9. [smoke:ui 连跑偶发失败（已修）](#9-smokeui-在同一个长命-server-上连跑会偶发失败已修2026-11-01)
10. [models.json 写入前没有 schema 闸门](#10-modelsjson-写入前没有-schema-闸门)
11. [改 model id 会静默丢掉 model 级 headers](#11-改-model-id-会静默丢掉-model-级-headers)
12. [provider 的内联 apiKey 没有删除通道](#12-provider-的内联-apikey-没有删除通道)
13. [PUT /api/models-config 既无并发栅栏也无形状护栏（已修复，0.8.168）](#13-put-apimodels-config-既无并发栅栏也无形状护栏已修复08168)
14. [ModelsConfig 增删路径的局部杂质](#14-modelsconfig-增删路径的局部杂质)

---

## 1. 拆分 ModelsConfig / ChatInput / useAgentSession

**现状**（2026-11-01 `wc -l`，行数只作量级参考）：`ModelsConfig` **2645** · `useAgentSession` **2283** ·
`ChatInput` **2253** · `rpc-manager` **1938** · `SessionSidebar` **1450** · `AppShell` **882** ·
`ChatWindow` **853**。**左栏树已抽出**（`components/ModelsConfigTree.tsx` 260 行，0.8.164）；
`ChatInput` / `useAgentSession` 未动；`handleAgentEvent` 仍是分发器（这条不许破）。

**裁决（2026-11-01）**：N1b（`modelOverrides` 编辑）让 `ModelsConfig` 回到 **2645** 行，已越过
`docs/plans/2026-10-31-next-steps.md` §4.4 的 2400 行线 → **本文件不再继续拆**。剩下的拆分只有一种合法触发：
下次**功能性**改动且确实需要动结构时，按 `docs/component-split-plan.md` §4 的边界搬（`ModelsConfigForm` /
`ModelsConfigTest`），否则不动。

**触发条件**：下次对其中**任一文件**做**功能性**改动（新增/改变交互、修行为 bug）时，顺手按边界搬一块。
**不要**为了行数单独立项、单独提交——0.8.156–0.8.160 连续五版都在同一片代码改行为，
现在纯搬家会让热区叠冲突，风险最大的是 models.json 凭据写-only 往返（组件层没有冒烟）。

- ~~首步只限 `ModelsConfigTree`~~ ✅ 0.8.164 已完成；下一步边界见 `docs/component-split-plan.md` §4
  （`ModelsConfigForm` / `ModelsConfigTest`），但**只在功能性改动时**继续。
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

## 2. ~~rpc-manager 纯逻辑抽测~~ ✅ 已完成（0.8.161）

`classifyCompactionError` → `lib/compaction-error.ts`、`planFork` → `lib/fork-plan.ts`、
busy 门闩表 → `lib/agent-command-gate.ts`，三者各带 `*.test.mjs`（`npm test` 592 → 613）。
`destroy()` 本身仍没有「删掉即红」的断言（当前实现每次 fork 都另开 `SessionManager.open()`，它只是冗余保险），
动 fork 代码时请按 `AGENTS.md`〈Fork must destroy the wrapper immediately〉人工确认。

---

## 3. ui-smoke 第二步：fork / branch / trust / deferred media

**现状（2026-11-01 更新）**：fork 与 in-session branch 的**浏览器版**已落地（2026-11-01，脚本改动、不发版；`smoke:ui` 43 → 47）：
`ui-fixture.sh` 播种一个带分支的 JSONL（`branch root` → `answer A` → 两个共享 parent 的叶子 → `fork me`），
smoke 断言「Fork from here 后 `/api/sessions` 多一条且 `parentSessionId` 指回原会话」与
「Branches 卡片切换叶子后正文变化」。契约层（`test:api` 18c–18k、19a–19g、20、21a/21b）照旧。
**仍然没有**：project-trust 横幅、deferred media 的浏览器断言（deferred media 建议钉在 api 层，
`lib/context-deferral.test.mjs` 已覆盖块索引）。

**触发条件**：下次动 `ProjectTrustBanner` / `SessionMediaContext` 时补对应断言（一次一条）；
fork / branch 两条已不再需要。

- **fork / in-session branch（浏览器版）**：`scripts/ui-fixture.sh` 播种一个**带对话**的 JSONL
  （user + assistant + 两个共享 parent 的 assistant 叶子，格式见 AGENTS「Pi Session File Format」），
  用 `page.on("dialog", d => d.accept())` 过掉 `window.confirm`，断言新会话出现在侧栏树、
  `BranchNavigator` 切换后正文确实变；
- **project-trust 横幅**：需要第三个 cwd（未信任）——注意它会牵动 `GET /api/models` 的
  `projectTrusted` 断言，别把已有的 models 检查踩红；
- **deferred media**：**优先钉在 api 层**（`/api/sessions/[id]?deferMedia=1` + `/media?kind=…` 的
  200/索引正确性），浏览器版只做「展开后图片真的出现」这一条。

**验收**：新增断言数写回 `docs/prompts/00-context-primer.md` 与 `docs/NEXT-SESSION-HANDOFF.md`
（同一 commit）；`npm run smoke:ui` 全绿（43 → N），`--many 300` 仍多 3 项；
不引入真实模型调用/真实凭据（review §8.5-1）。

**出处**：review §3.2 I3、§8.3 I3 裁决（范围重写：`navigate_tree` 走 `GET /context?leafId=`，compaction
需要真模型）、§8.4 R1/R2、§8.5-1。

---

## 4. bundled devDependencies 的审计盲点

**现状**：`package.json` 的 `files` 发布 `.next`，而 `mermaid` 是 **devDependency**、`dompurify` 经它
被打进 client bundle（`.next/static/chunks/*.js` 两者都命中）。我们的门禁 `node scripts/audit-prod.mjs`
跑的是 `--omit=dev`，**结构上看不见**这些包：

- prod：**3 moderate**，全部来自 `GHSA-G3HV-75WG-M249`（minimatch 传递链，上游无 fix，已白名单）；
- 全量 `npm audit --include=dev`：**28 项 = 0C/2H/18M/8L**（2026-10-31 升 `pdfjs-dist@6.4.299` 后；
  升级前是 29 项 = 0C/3H/18M/8L，去重后 5 条 advisory）；剩余 high 只有 `linkify-it` ×2
  （`pdfjs-dist` 的 `GHSA-HQ66-CQWQ-W95J` 已随 6.x 清零，见下 pdfjs 段）。
- 0.8.160 前的处置：`npm audit fix --include=dev` 把 `mermaid 11.15.0 → 11.17.2`、
  `dompurify 3.4.11 → 3.4.17`、`js-yaml → 4.3.2`（只动 `package-lock.json`），实测生产构建 +
  `test:api` 60/60 + `smoke:ui` 43/43 + 浏览器内 mermaid 渲染通过。

**触发条件**：**每季度人工跑一次** `env -u NODE_ENV npm audit --include=dev`（本机默认导出
`NODE_ENV=production`，裸 `npm audit` 会把 devDependencies 当 extraneous），或上游发布安全通告时随时跑。
升级后必须重跑生产构建 + `smoke:ui`（widget/markdown/mermaid 渲染都在链上）。

**明确不做**：

- 不为「保险」升 `mermaid` **大版本**（渲染行为变化面远大于收益）；
- 不给 `minimatch` 加顶层 `overrides` 硬升（会改 pi 自身的 glob 行为；白名单里已写原因与复审条件）；
- 不因为「prod 是 3 moderate」就下调 `--audit-level`。

**验收**：每次季度复核在本文追加一行「日期 / 命令 / 结果 / 处置」；白名单条目只能靠升级删除，
不能靠放宽条件。

### 季度复核记录

| 日期 | 命令 | 结果 | 处置 |
|---|---|---|---|
| 2026-10-31 | `env -u NODE_ENV npm audit --include=dev`；`env -u NODE_ENV node scripts/audit-prod.mjs`；`env -u NODE_ENV npm audit --omit=dev` | 全量 **29 项 = 0C/3H/18M/8L**，去重 **5 条 advisory**（下表）；`audit-prod` **通过**（1 条白名单 `GHSA-G3HV-75WG-M249`）；`--omit=dev` **3 moderate = 同一条 minimatch** | 无新增 advisory，不动 mermaid/dompurify（0.8.160 前的 patch 升级仍有效）；`pdfjs-dist` 的 high 继续开，首次给出 6.x 评估（见下，结论「待执行 + 前置断言」） |
| 2026-10-31 | 补两条 PDF 浏览器断言后：`env -u NODE_ENV npm i -D pdfjs-dist@6.4.299`；`env -u NODE_ENV npm audit --include=dev`；`node scripts/audit-prod.mjs`；副本内 `npm run build` + `scripts/ui-fixture.sh` + `npm run smoke:ui`（43/43、`--many 300` 46/46）+ `npm run test:api`（60/60） | 全量 **28 项 = 0C/2H/18M/8L**（少的那条 high 就是 `GHSA-HQ66-CQWQ-W95J`）；`audit-prod` **通过**（白名单不变，1 条 minimatch）；`tsc` / `npm test` 613 / `lint` 全绿；浏览器内两条 PDF 路径 PASS（预览 `ink=1544/484704`、附件 `· text`） | **`pdfjs-dist` 已升到 `6.4.299`**（`legacy/build/*` 入口与 `getDocument`/`render`/`getTextContent` 签名均未变，组件零改动）；`@napi-rs/canvas` 随之 `0.1.100 → 1.1.0`（node-only 可选依赖，不进浏览器包）；剩余 high 只等 `ansi-to-react`/`linkify-it` 上游 |

去重后（advisory 视角，**28** 是**包**视角；`pdfjs-dist` 那条已随 6.4.299 消除）：

| 严重度 | advisory | 受影响的包（项数） | fixAvailable |
|---|---|---|---|
| high | `GHSA-22P9-WV53-3RQ4` LinkifyIt#match 二次复杂度 | `linkify-it`（经 `ansi-to-react@6.2.6`，chunk `2693-*` 命中，随 `.next` 发布） | 「降级」到 `ansi-to-react@6.1.6`（该版本不依赖 linkify-it，代价是丢掉 URL 自动链接），`isSemVerMajor: true` |
| high | `GHSA-V245-V573-V5VM` linkify-it `mailto:` scan-loop DoS | 同上（同一对包，两条 advisory） | 同上 |
| ~~high~~ | ~~`GHSA-HQ66-CQWQ-W95J` 恶意 PDF 可执行 JS~~ **已清零** | ~~`pdfjs-dist@5.7.284`（worker 随 `.next` 发布）~~ → `pdfjs-dist@6.4.299` | 已升级（2026-10-31），见下 pdfjs 段 |
| moderate | `GHSA-G3HV-75WG-M249` minimatch globparts DoS | `minimatch` + `@earendil-works/pi-coding-agent` / `@seqyuan/pi-kernel-plot`（3 项） | **无**（`scripts/audit-prod.mjs` 白名单，只靠 pi 上游升级删除） |
| low | `GHSA-238P-PMPM-9MQ7` KaTeX 原型污染绕过 trust | `katex` 经 `@streamdown/math` / `mermaid`（katex 链 5 项 + mermaid 链 3 项） | **无** |

剩下 15 个 moderate 全是 eslint 链（`eslint` / `typescript-eslint` / `@typescript-eslint/*` /
`eslint-config-next` / `eslint-plugin-*`），它们的 `fixAvailable` 指向 `eslint@4.0.0` 这种**降级**
「修复」——工具链自相矛盾，**不要**跟；等 `eslint-config-next` 出新版一起消。

`pdfjs-dist` 单列（它与「是否要做 PDF」无关）：

- **现状（2026-10-31 已升级：`pdfjs-dist@6.4.299`）**：PDF 预览**已经在发布路径上** ——
  `components/viewers/PdfViewer.tsx` 与 `components/ChatInput.tsx`（PDF 附件文本提取）都用
  `import("pdfjs-dist/legacy/build/pdf.mjs")` + `new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  import.meta.url)`；`pdfjs-dist` 是 `devDependency`，worker 会随 `.next` 发布（6.4.299 下
  `.next/static/media/pdf.worker.min.*.mjs` + `chunks/ca0780eb.*.js`）。升级前是 `5.7.284`，
  命中 `GHSA-hq66-cqwq-w95j`（high，`>=5.6.83 <6.2.108`：恶意 PDF 可执行 JS），
  **6.4.299 已不在受影响区间（audit 中该条消失）**；组件代码**零改动**（入口、workerSrc 写法、
  `getDocument({ data })`、`page.render({ canvas, viewport })`、`page.getTextContent()` 签名全部未变，
  `tsc --noEmit` 直接通过）。升级带来的额外变化只有 `@napi-rs/canvas 0.1.100 → 1.1.0`
  （pdfjs 的可选依赖，node 侧渲染用，不进浏览器包）。
- **6.x 评估（2026-10-31，先只读再做）**：修复版是 `>=6.2.108`，`dist-tags.latest` = `6.4.299`。
  对**我们用到的**调用面，6.x 与 5.7 一致：
  - 文件仍在：`legacy/build/pdf.mjs`、`legacy/build/pdf.worker.min.mjs`（`build/` 同样在）；
  - `GlobalWorkerOptions.workerSrc` setter、`getDocument({ data })`、`doc.numPages`、`doc.getPage(n)`、
    `page.getViewport({ scale })`、`page.render({ canvas, viewport })`、`RenderTask.cancel()`、
    `RenderingCancelledException` **全部未变**（`types/src/display/api.d.ts` 与 `worker_options.d.ts`
    两边逐行 diff，只有新增/类型收紧）；
  - 无 `exports` 字段（子路径 import 不受限）；`engines.node >=22.13`（本机 22.22，CI `node-version: 22`）；
  - node 侧实测（同一份最小 PDF）：5.7.284 与 6.4.299 的 `getDocument → getPage → getViewport` 结果一致、
    `workerSrc` setter 行为一致。
  - **两处真差异**：① `PDFDocumentProxy.destroy()` 在 6.x **已删除**（只剩 `pdfDocument.cleanup()` 与
    `loadingTask.destroy()`）—— 我们没调用它，但哪天补上按 6.x 写才不会类型报错；
    ② `legacy/` 在 6.x **不再 polyfill `Promise.withResolvers`**（`Promise.try`、`Uint8Array#toHex/toBase64`
    仍在 polyfill 内）→ legacy 入口的浏览器下界抬到 Chrome/Edge 119+ / Firefox 121+ / Safari 17.4+。
    另：`getXfaPageViewport` 从 legacy 导出里消失（未使用）；可选依赖 `@napi-rs/canvas` 从 `^0.1` 跳到 `^1.0`
    （本机已装的是 0.1.x 的 linux-x64-gnu 原生二进制，升级会换一份）。
- **状态：已升级（2026-10-31，`6.4.299`），前置的浏览器断言已就位并覆盖两条路**：
  `scripts/ui-smoke.mjs` 的 `PDF preview paints the canvas without a pdf error`（`page.render`）与
  `PDF attachment chip reports extracted text`（`page.getTextContent`）。升级后实测：默认 `43/43`
  （连跑两次）、`--many 300` `46/46`、`test:api` `60/60`，浏览器内渲染 ink 与 5.7.284 逐像素一致
  （`612x792 ink=1544/484704`）。
- **留给下一次的注意事项**：`npm test` 仍然不加载 pdfjs 的 worker（这两条路只有 `smoke:ui` 覆盖，
  不能只跑单测）；`legacy/` 在 6.x 不再 polyfill `Promise.withResolvers`，浏览器下界因此抬到
  Chrome/Edge 119+ / Firefox 121+ / Safari 17.4+（无更低基线需求；将来若需支持旧浏览器，
  得自己 inject polyfill 或退回 `build/` 现代包）。
- **触发条件**：下一次季度全量 audit，或产品要动 PDF 预览/附件解析时（先跑那两条 smoke 断言）。
- **验收**（仍适用）：`PdfViewer` 渲染（`page.render`）与 `ChatInput` 的 PDF 附件文本提取
  （`page.getTextContent`）在 `smoke:ui` 与手工清单 §H 里都通过；不能只跑 `npm test`。

**回退**：`git checkout <升级前一提交> -- package.json package-lock.json && npm ci` 回到
`pdfjs-dist@5.7.284`（组件零改动，回退同样是零改动）；`GHSA-HQ66-CQWQ-W95J` 会重新变成已知风险，
需要同时接受或再次升级。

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
  `?leafId=` 选分支 + **空会话 fork（18k–18m，本轮定点修复，见 §7）：返回的 id 立刻可读**
  （`?includeState&limit=50` → 200 / 零消息 / 文件名与 header 的 id 一致 / `GET /api/sessions?cwd=` 能列出）。
  不要再把这条改回「两形态都接受」。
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

## 7. 空会话 fork 的 newSessionId 不可读

> **状态：已修复（0.8.163）** — 见下方「现状」。

**现状（已修复，0.8.163）**：`lib/rpc-manager.ts` 的 `case "fork"` 空会话分支改为
**id 只取一次 + 立即物化 header**：

- `newSessionId = newManager.getSessionId()`（不再用 `SessionManager.open()` 去问一个不存在的文件，
  那会在内部重新 `newSession()` 并铸一个新 id，和文件名里的 id 不一致）；
- `newManager.getHeader()` 就是 `newSession()` 写进 `fileEntries[0]` 的 header 对象，按 JSONL 单行
  写入 `newSessionFile`，`flag: "wx"` + 默认 `0o666 & ~umask`（与 SDK `_persist()` 的 `openSync(path, "wx")`
  完全一致；`version` 由 SDK 给，不硬编码）。文件因此**立刻存在**，且文件名 id === header id，
  于是 `SessionManager.open()` 读到的就是同一个 id，`resolveSessionPath()` 的 `statSync` 也过得去。

这与 `openOrCreateSessionManager()`（新会话建会话时写 header 的老做法）是同一条规则的两个落点。
一份一次性探针（`/tmp/model-ui-review/fork-probe.mjs`，未入仓）确认：修前 `open()` 铸新 id、修后 id 三次 open 一致、
首次 `appendMessage` 复用同一文件（2 行，不 `EEXIST`、不双 header）。
「把空会话 fork 改成返回 `cancelled`」**不要**采用：空会话 fork 是合法语义（首条消息前分叉 = 空会话 + `parentSession`）。

**回退**：`lib/rpc-manager.ts` 的 fork 空分支与 `scripts/api-smoke.mjs` 的 18k–18m **必须一起回退**
（只回退代码会让 18l/18m 立刻变红，反向验证已证）。

**触发条件**：无（已修）。若再动 `case "fork"`，先跑 `test:api` 18k–18m。

**验收**：18k–18m 为**单一形态**（不再接受 404）：18k = 200 + `success` + 新 id；18l =
`GET /api/sessions/<newId>?includeState&limit=50` 必须 **200**、`context.messages.length === 0`、
`totalMessages === 0`、文件名以 `<id>.jsonl` 结尾、文件**只有一行** header、header `id` 一致且 `parentSession` 指回原文件；18m =
`GET /api/sessions?cwd=` 能列出该会话（`messageCount === 0`、`parentSessionId` 是原会话）。
反向验证：注释掉 header 那一行后 18l/18m 变红（`view=404`、`found=false`），18k 仍绿——缺陷就是这条。

**出处**：review 执行轮 18k 探针（`/tmp/model-ui-review/rec-w-f-report.md` §3）；
本轮报告 `/tmp/model-ui-review/fork-w1-report.md`。

---

## 8. 三处会话 header 物化的 flag 语义不一致（已统一，0.8.167）

> **状态：已落地（N3，0.8.167）** — 见下方「现状」。

**现状（已落地，N3）**：仓库里有**三处**「自己写一行 session header」的代码，原来规则相同、写法不同：

| 位置 | 原写法 | 原语义 |
|---|---|---|
| `lib/rpc-manager.ts` 的 `case "fork"` 空会话分支（0.8.163 起） | `writeFileSync(path, header, { flag: "wx" })` | 文件已存在 → 抛 `EEXIST`，不会覆盖别人的会话 |
| `openOrCreateSessionManager()`（同文件，新建会话的兜底路径） | `existsSync(path)` 之后 `writeFileSync(path, header, "utf8")` | 默认 `w`：**会截断**已存在的文件；`existsSync` 与写之间是 TOCTOU |
| `app/api/agent/new/route.ts`（仅 body 带 `parentSessionId` 的分支） | `mkdirSync` + `writeFileSync(path, header, "utf8")` | 默认 `w`：同样是「已存在即截断」的写法 |

三处都只写 `getHeader()` 的一行 JSONL，`version` 由 SDK 给。当时没有已知的触发场景
（`openOrCreateSessionManager` 的 `existsSync` 分支会先 `open()` 返回，走不到覆写；new 路由的路径是刚铸出来的），
但失败语义不一致，将来「统一」时很容易把 `wx` 改成 `w`，等于悄悄放弃「不覆盖已有会话」的保护。

**现状（已统一）**：物化逻辑抽到 `lib/session-header-file.ts` 的 `materializeSessionHeader(path, header)`
（`mkdirSync` 递归建父目录 + 单行 JSONL + `flag: "wx"`，与 SDK `_persist()` 的 `openSync(path, "wx")` 一致），
上表三处全部改用它：fork 空会话分支的行为不变；`openOrCreateSessionManager()` 保留 `existsSync` 快路径，
但「`existsSync` 之后文件被别人建出来」从**截断**变成抛 **`EEXIST`**；`app/api/agent/new` 的
`parentSessionId` 分支同样变成 `EEXIST` 而不是覆写（该分支的 api 常量断言见下方验收 18n/18o）。
新增单测 `lib/session-header-file.test.mjs` 钉住：单行 JSONL + 结尾换行 + 父目录递归创建、
二次调用抛 `EEXIST` 且**第一次写入的内容一字不变**（不截断的回归断言）、`parentSession`/`id`/`version` 原样落盘。

**触发条件**：无（已统一）。若再出现「自己写 session header」的代码，直接调 `materializeSessionHeader()`，
不要复制 `writeFileSync(..., "utf8")`。

**验收**：
- `test:api` 的 18k–18m（空会话 fork 可读、单行 header、`parentSession` 正确）仍绿；
- `test:api` 的 18n/18o 覆盖 `POST /api/agent/new` 的 `parentSessionId` 分支（原来只有一次性探针，没有常量断言）：
  200 + 新 id、`GET /api/sessions/<id>?includeState&limit=50` 200 且 `context.messages.length === 0`、
  文件里**恰好一行** `type: "session"` 且是首行、`header.id` 一致、`header.parentSession` 指回父文件、
  `GET /api/sessions?cwd=` 列出且 `parentSessionId` 指向父 fork。**注意**：这条路径的文件**不止一行**
  （`startRpcSession()` 会补 `model_change` + `thinking_level_change`），断言只钉 header 不重复，
  不钉总行数——那属于 pi 的首次持久化行为；
- 已有会话文件不被截断：`lib/session-header-file.test.mjs` 用临时目录验证「文件已存在必须抛错而不是覆写」
  （不需要 mock AgentSession）。

**出处**：0.8.163 的 fork 修复审稿（`/tmp/model-ui-review/fork-review-r2.md` S5）；
N3（`docs/plans/2026-10-31-next-steps.md` §6）。

---

## 9. `smoke:ui` 在同一个长命 server 上连跑会偶发失败（已修，2026-11-01）

**现状（已修）**：根因有两层，第二层才是主因：

1. **点击落在被替换的行上**：侧栏由 SSE/timer 驱动重排，`getByText(...).first()` 可能点到正在替换的行；
   旧断言还用固定 `waitForTimeout(2500)` + 截断的 body 文本判断，失败时无法自愈、detail 也读不出原因。
2. **跨运行的 `waiting_model` 遗留**：fixture provider 不可达，prompt 后的 turn 停在自动重试里，
   **该状态活过本次运行**；下一轮同一会话打开时 composer 是 `Steer | Follow-up`（没有 `Send`），
   agent SSE 也已在页面 mount 时连上（`AGENTS.md`「SSE reconnect on page refresh mid-stream」）。
3. 连跑还会让侧栏会话数单调增长（fork 子会话），放大第 1 条的竞态。

**修法**（只改 `scripts/ui-smoke.mjs`）：会话行点击改成「按 deadline 重试 + 只断言 `?session=` 与 `Send`」；
prompt 前先 `settleSession`（**先等 `running:true` 再 abort**，否则会在 `busyOperations.add("prompt")`
之前读到 `running:false` 而空转——这是第一版修复留下的竞态）；断言改成
「marker 之后出现 `POST /api/agent/<id>`」；fork 子会话断言后删除；Load more / shell mode 的超时
改成显式 FAIL 而不是静默少跑一条。

**残余（trigger）**：下一次因连跑再红时，先看 `settleSession` 的 detail 是 `never started` 还是
`still running after 15s`——前者说明 abort 又落空，后者说明 run 真的不收敛（那才是产品问题）。

**已核对是既有问题**：用 0.8.165（N2 之前）的脚本复跑，同样第二次失败（run1 43/43、run2 41/43）。
CI 的 `release-preflight` 每次都是全新 server + fixture，所以一直没红。

**出处**：N2 的连跑对比 + `/tmp/model-ui-review/n3-w1-report.md`、`n3-review-r1.md`。

---

## 10. models.json 写入前没有 schema 闸门

**现状**：编辑器的 `PUT /api/models-config` 只做 `sanitizeModelsConfig()`（丢空 id、归一化 cost），
**不校验这份配置 pi 能不能加载**。两条实测症状：

1. **数值域会让整个文件失效**：`contextWindow: 0`（或负数）命中 pi schema 的 `exclusiveMinimum: 0`，
   `ModelRuntime.create({ modelsPath })` 报 `Invalid models.json schema: providers.p.models.0.contextWindow:
   must be > 0` → 该 provider 的模型整体消失（只剩内置 catalog），**而编辑器在保存时是静默成功的**。
   UI 侧 `NumInput` 是裸 `<input type="number">`，没有任何下限约束（`components/ModelsConfig.tsx:286`）。
2. **`models[]` 没有身份校验**：`addModel` 造的 `{ id: "" }` 会在保存时被 `sanitizeModelsConfig()`
   静默滤掉（回读后那一行凭空消失）；重复 id 也允许，且 header 读写按 id 配对 → 两行串台。
   同一个组件里 `ModelOverridesSection` **有**重复校验，所以只是这条路径漏了。

**触发条件**：下次动 `app/api/models-config/route.ts`（写盘路径）或 `ModelsConfig` 的数字/模型行输入时。
拆成两件小事，可分开做：

- **数值闸门**：`NumInput` 支持 `min`/`integer`；保存前把 `contextWindow <= 0` / `maxTokens <= 0`
  当作字段错误就地提示（不写盘），不要靠 pi 在加载时才发现。
- **身份闸门**：`models[]` 的 `id` 必填且在 provider 内唯一（与 `modelOverrides` 的校验同构）；
  `sanitizeModelsConfig()` 保留现有过滤作为最后一道，但编辑器不该再产出这种条目。

**验收**：
- `PUT /api/models-config` 收到 `contextWindow: 0` 时返回 400（或编辑器根本不发），
  `~/.pi/agent/models.json` 内容不变；
- `models[]` 两行同 id 时保存被阻止并就地提示；
- `npm test` 只增不减（`lib/models-config-sanitize.test.mjs` 里补「数值域 / 重复 id」用例）；
- `smoke:ui` 的 ModelsConfig 五条断言仍绿。

**出处**：2026-11-01 的 models/provider 只读审稿（`ModelRuntime.create({modelsPath})` 实测 +
`components/ModelsConfig.tsx` 代码走读）。参考实现在 `/Volumes/process/tmp/agents/deepseek-harness` 的
`packages/client/ui-settings-models`（组件内 `schema.validate(node, next)` + 宿主侧校验），
**抄结构，不要抄代码**。

---

> 下面四条与 §10 同一轮审稿的后半部分（同一份对照阅读，触发条件各自独立，可各自单独做）。

## 11. 改 model id 会静默丢掉 model 级 headers

**现状**：model 级 `headers` 的值只能从磁盘按 **id** 取回
（`mergeModelEntries` → `mergeModelSecrets`，`lib/models-config-secrets.ts:497`）。把 `glm-4` 改成
`glm-4.5` 再保存：新 id 在磁盘上查不到 → 所有空值 header 走到「磁盘上没有可保留的值」分支被丢 →
**这个模型的认证头静默消失**，而编辑器里的那几行名字还显示着（下一次回读才消失）。
既然 header 值从不回传浏览器，这个丢失不可恢复。

provider 重命名有专门的别名通道扛住同一件事（`apiKeyFrom`：UI `ModelsConfig.tsx:2191` 收集映射，
服务端 `storedProvider()` 按旧名取凭据，provider 级 header、`models[]`、`modelOverrides` 一起迁）。
model 级**没有等价物**—— 同一套语义只做了一半。

**触发条件**：下次动 `mergeModelEntries()` / `storedModelSecrets()`，或第一次收到「改完 model id
这个模型就 401 了」的反馈。

**方案**：加一条与 `apiKeyFrom` 同构的 `modelIdFrom`：`{ [provider]: { 新id: 旧id } }`，随 PUT 提交，
`mergeModelEntries()` 在直连查不到时按别名取 `stored`；保存成功后清空（与 `apiKeyFrom` 同一生命周期）。

**验收**：

- `lib/models-config-secrets.test.mjs`：`models: [{id:"b", headers:{Authorization:""}}]` +
  `{modelIdFrom:{p:{b:"a"}}}` + 磁盘上的 `a` 有值 → 落盘结果里 `b.headers.Authorization` 是磁盘原值；
  不带别名时保持现状（丢）；
- `lib/models-config-header-draft.test.mjs`：保存成功后的基线回填不把旧 id 的 header 行复活；
- 三条既有的硬行为（留空 = 沿用、`headersRemoved` 墓碑、`apiKeyFrom`）全绿。

**出处**：同 §10（`lib/models-config-secrets.ts` 的 `storedProvider()` / `apiKeyFrom` 段对照阅读）。

---

## 12. provider 的内联 apiKey 没有删除通道

**现状**：`mergeProviderSecrets()` 的语义是「空 / 缺省 = 沿用磁盘现值」，而唯一显式的删除通道
`headersRemoved` 只管 `headers`。用户想撤掉一个内联 key（换成 `$ENV_VAR`、清掉误存的字面量）时
**UI 里没有出口**：只能删掉整个 provider 再重建，或手改 `models.json`。
`auth.json` 里的凭据另有设置页可登出，不受此影响。

对照：deepseek-harness 的凭据是独立 credential store，`removeCredential(ref)` 是幂等的独立动作
（`operations.ts:storeCredential/removeCredential`），与 provider 档案解耦。

**触发条件**：下次动 `mergeProviderSecrets()` / provider 详情的 API Key 字段，或第一次收到
「怎么把已经存进去的 key 删掉」的反馈。

**方案**：加顶层 `apiKeyRemoved: string[]`（与 `headersRemoved` 同形、同解析风格：畸形条目忽略、
`stripUiOnlyKeys` 里登记），合并之后按键删除；UI 在「已保存」占位符旁给一个 `Clear` 按钮（二次确认，
与删模型一致）。

**验收**：

- `lib/models-config-secrets.test.mjs`：空 `apiKey` + 墓碑 → 落盘无 `apiKey` 键（不是 `""`）；
- 反向：不带墓碑时空 `apiKey` 仍沿用磁盘值（现有断言不能破）；
- `apiKeyFrom` 与墓碑同时出现时，改名迁移先于删除生效（写一条断言钉住顺序）。

**出处**：同 §10。

---

## 13. PUT /api/models-config 既无并发栅栏也无形状护栏（已修复，0.8.168）

> **状态：形状护栏已落地（0.8.168）** —— `validateModelsConfigShape()`（`lib/models-config-validate.ts`）
> 在 route 的 `req.json()` 之后、读盘 / merge 之前把「`providers` 不存在或不是对象」的 body 退成
> `400` + `code: MODELS_CONFIG_SHAPE`，磁盘字节不变；断言在 `scripts/api-smoke.mjs` 的 22a/22b 与
> `lib/models-config-validate.test.mjs`。**并发栅栏（`revision` / `expectedRevision` / 409
> `MODELS_CONFIG_CONFLICT`）仍未做**，按下方「验收」第二、三条推进。

**现状**：`app/api/models-config/route.ts` 的 PUT 只拒绝「非对象」，随后**整份覆盖**：

1. 另一个标签页 / `pi` CLI 在中间改了 `models.json` → 这里的保存把**非凭据字段**整段回滚。
   凭据因为 `mergeModelsConfigSecrets()` 侥幸活下来，反而让丢失更难察觉（模型数组、baseUrl、
   modelOverrides 会静默回到旧值）；
2. `{}` 这种合法 body 会把文件写成 `{providers:{}}`，连同凭据一起没
   （`mergeModelsConfigSecrets` 在 `providers` 缺失时直接返回 `next`）。现有保护只覆盖
   「文件本身解析失败」（`parseError` → 500），不覆盖「body 太瘦」。

**触发条件**：多标签页同时打开设置时；或给非 UI 客户端（脚本 / 扩展）开这条路由时。

**方案**：最小改动是形状护栏——`providers` 必须存在且是对象，否则 400（不改任何现有 UI 路径）；
进阶（照 deepseek-harness）是 GET 返回 `revision`（文件 mtime+size 或内容 hash），PUT 带
`expectedRevision`，不匹配 → 409 + `MODELS_CONFIG_CONFLICT`，UI 提示「配置已被别处改动，请重新加载」。

**验收**：

- `npm run test:api`：PUT `{}` → 400 且磁盘字节不变；正常往返 → 200（`apiKeyConfigured` 语义不变）；
- （进阶项落地后）PUT 带过期 revision → 409 + `MODELS_CONFIG_CONFLICT`，磁盘字节不变；
- `lib/models-config-secrets.test.mjs`：`{}` / `{providers:null}` 不产出「清空」的结果（纯函数层先挡一道）。

**出处**：同 §10；对照 `operations.ts:writeSettings(ns, ops, expectedRevision)` 的 `settings/conflict` 分支
（`CustomProviderCard.tsx:171-186` 连「这次创建会不会撞上别人刚建的 route」都用 revision 兜）。

---

## 14. ModelsConfig 增删路径的局部杂质

**现状**（每条都很小，合并成一次「动 ModelsConfig 时」的清扫即可）：

- **挂载副作用改配置**：`ModelsConfig.tsx:573-576` 的 `useEffect(() => { if (!provider.api) onChange(…) })`
  在挂载时就补 `api: "openai-completions"` → 只要点开一个手写的 provider，`stableJson(config)` 立刻偏离
  基线 → 打开设置即 dirty，Cancel 弹「放弃未保存的修改？」，下一次 Save 会把手写文件里「故意不写 api」
  的 provider 补成默认值。补齐应该发生在保存时的归一化里（`sanitize`），不在挂载副作用里；
- **updater 里调 setState**：`deleteProvider`（`:2240`）与 `addModel`（`:2259`）把 `setSelection(...)` 写在
  `setConfig(prev => …)` 的 updater 内。updater 必须是纯的，现在靠 StrictMode 双跑时的幂等侥幸成立；
- **index 当身份**：选中项是 `{ type: "model", providerName, index }`，树行 `key={i}`、详情
  `key={`${providerName}-${index}`}`。删中间一行后下标整体漂移，今天因为「删完就切回 provider 详情」才没炸；
  一旦加上「树行内删除」就会错位；
- **新建 provider 零校验**：`addCustomProvider` 造 `{ api: "openai-completions" }`（无 baseUrl、无 models），
  名字是 `new-provider[-N]`，重命名只查重名，不查字符集、不查是否和内置 provider id 撞名。
  schema 层这些都合法（实测 `emptyProvider` / `emptyModels` 都 ok），所以错误一路延后到发请求时才出现。
  对照 `CustomProviderCard` 的 `ready` 门禁：route 正则 + 未占用 + baseUrl 必须是 http URL + 至少一个模型
  + 每行校验 + key 格式；
- **Discover 导入会改到别人**：`importSelected`（`:1894`）按 baseUrl 命中的 provider 会被整体重写
  `baseUrl` + `api` + `models`（无二次确认），且 `setSelected(new Set(d.piModels.map(…)))` **默认全选**
  （已存在的模型按 id 跳过、不会覆盖，但「N selected」与实际新增条数对不上）。对照 `adoptPicked`：只碰
  `models` 数组、已存在 id 默认不勾选、行内已调好的值优先；
- **删模型不清同名覆盖**：`removeModel` 不碰 `modelOverrides[<同一 id>]`，删掉 `models[]` 里的 `glm-4` 之后，
  覆盖簿里的 `glm-4` 仍会去覆盖同 id 的内置模型；
- **空数组两种写法**：`removeModel` 删空时写 `models: undefined`（删键），`sanitizeModelsConfig` 在
  「全被过滤」时写 `models: []`。两者 schema 都接受，但落盘形状不一致，回读基线因此可能多一次 dirty。

**触发条件**：下次对 `ModelsConfig` 做**功能性**改动时顺手清（与 §1 的「只在功能性改动时动结构」同一窗口）。

**验收**：

- 打开一个手写（无 `api` 字段）的 provider 后不改任何东西：`dirty === false`，Cancel 不弹确认；
- `deleteProvider` / `addModel` 的 updater 内不再出现 `setSelection`；
- 新建 provider 在缺 baseUrl / 缺模型时 Save 给出可读提示（不是延后到运行时）；
- `npm run smoke:ui` 的 models config 检查仍绿；`lib/models-config-*.test.mjs` 全绿。

**出处**：同 §10；对照 `CustomProviderCard.tsx:122-140`（`ready` 门禁）与
`ModelListEditor.tsx:adoptPicked`（只合并 `models`、已存在 id 默认不勾选）。
