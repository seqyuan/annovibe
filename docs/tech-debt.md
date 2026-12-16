# AnnoVibe 技术债务清单

> **基线**：`0.8.228`（`main`），门禁 `npm test` **1527** /
> `npm run test:api` **137** / `npm run smoke:ui` **104**（`--many 300` 时 **107**），三项均为实测。
> 数字的唯一真源是 `AGENTS.md` 与 `docs/NEXT-SESSION-HANDOFF.md`；
> 这里再写一份只是为了「从本文开工」时不必跳文件，三处不一致时以那两处为准。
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
10. [models.json 写入前没有 schema 闸门（已修复，0.8.169）](#10-modelsjson-写入前没有-schema-闸门已修复08169)
11. [改 model id 会静默丢掉 model 级 headers（已修复）](#11-改-model-id-会静默丢掉-model-级-headers已修复-08171)
12. [provider 的内联 apiKey 没有删除通道（已修复）](#12-provider-的内联-apikey-没有删除通道已修复-08171)
13. [PUT /api/models-config 既无并发栅栏也无形状护栏（已修复，0.8.168）](#13-put-apimodels-config-既无并发栅栏也无形状护栏已修复08168)
14. [ModelsConfig 增删路径的局部杂质（已修复 6/7）](#14-modelsconfig-增删路径的局部杂质已修复-670-08170)
15. [models.json 的 revision / 409 并发栅栏（已落地）](#15-modelsjson-的-revision--409-并发栅栏已落地-08172)
16. [`smoke:ui` 对 ModelsConfig 的 Save 按钮零覆盖](#16-smokeui-对-modelsconfig-的-save-按钮零覆盖)
17. ~~扩展的机器可读 widget 没有闸门~~ ✅ 已修复（0.8.174）
18. ~~流式装配的空洞与「裁剪过的重放不报 gap」~~ ✅ 已修复（0.8.173 / 0.8.181）
19. ~~DELETE 重挂的 busy 分支与「真的原子」没有黑盒断言~~ ✅ 已修复（0.8.180）
20. ~~子 agent 观察层：三条已知限制~~ ✅ 已关闭（0.8.189）
21. ~~子 agent 观察层：三处覆盖缺口~~ ✅ 已关闭（0.8.193）
22. ~~子 agent 控制面：两处「等构建 / 等真机」~~ ✅ 已关闭（0.8.192）
23. ~~capability ceiling：切 enforce 前必须做的 8 件事~~ ✅ 已关闭（0.8.200）
24. ~~切 `enforce` 之前：预设里缺协作工具~~ ✅ 已解决（0.8.201，改的是 ceiling 构造而不是预设）
25. [models.json 的跨进程写者互斥（同进程已由同步临界区保证）](#25-modelsjson-的跨进程写者互斥)
26. [保存 models.json 会丢掉手写的注释与格式（接受，已提示）](#26-保存-modelsjson-会丢掉手写的注释与格式)
27. ~~`prompt-admission` 探针自 pi 1.4 起永久挂起~~ ✅ 已修复（0.8.214）
28. ~~`tools: "full"` 复用旧会话时继承只读 loadout~~ ✅ 已修复（0.8.212）
29. ~~"Off" preset 仍暴露能力工具~~ ✅ 已修复（0.8.218，改文案不改行为）
31. ~~`components/ToolPanel.tsx` 没有渲染点（死代码）~~ ✅ 已修复（0.8.219）
32. ~~`components/ProjectContext.tsx` 没有渲染点（死代码）~~ ✅ 已修复（0.8.220）
33. ~~`lib/im/` 里三个文件是死代码（400 行）~~ ✅ 已修复（0.8.221）
34. ~~`@types/ws` 是孤儿 devDependency~~ ✅ 已修复（0.8.222）
35. ~~`SkillsConfig` 的 `saveError` 是裸字符串，迟到响应会挂到新选中项上~~ ✅ 已修复（0.8.222）
30. ~~`normalizeTask` 的 `state` 兜底是 `active`（fail-open）~~ ✅ 已修复（0.8.217）
36. [自动化单实例锁不是排他锁（接管竞态）](#36-自动化单实例锁不是排他锁接管竞态)
37. [结算用 claim 时的旧 schedule 覆盖 `nextRunAt`](#37-结算用-claim-时的旧-schedule-覆盖-nextrunat)
38. [显示路径不应用 `context_edit`（UI ≠ 模型上下文）](#38-显示路径不应用-context_editui--模型上下文)
39. ~~transcript widget 可以替用户发出 prompt~~ ✅ 已修复（2026-11-30 热修）
40. ~~prompt 准入窗口没有栅栏~~ ✅ 已修复（2026-11-30 热修）
61. [手动压缩期间的发送有两种互不一致的错误行为](#61-手动压缩期间的发送有两种互不一致的错误行为)
62. [压缩的可观测性缺三块：重试、成本、不收缩](#62-压缩的可观测性缺三块重试成本不收缩)
63. [没有「不花模型调用」的先行裁剪](#63-没有不花模型调用的先行裁剪)

> §17–§23 已全部关闭，保留是给"后来者以为它还没修"的人一个明确的终点。
> **当前未关闭的是 §25（跨进程写者互斥）、§26（注释丢失，接受风险 + 已提示）、
> §36（自动化锁接管竞态）、§37（结算覆盖 `nextRunAt`）、§38（显示路径不应用 `context_edit`）、
> §53（骨架命中路径 54ms 同步阻塞）、§54（全新会话首轮拿不到图片缩放上限）、
> §55（overrides 可以悄悄降级 SDK 的精确钉版 —— 已加守卫，剩「加一个 override 必须先实测」）、
> §61（手动压缩期间发送的两种错误行为）、§62（压缩可观测性：重试 / 成本 / 不收缩）、
> §63（没有不花模型调用的先行裁剪，前置依赖 §38）**，
> §55 是 2026-12-02 的依赖门禁；§56（agent 目录曾经可通过项目选择器变成可读根）同日已修，
> 留着是给「为什么 `/api/files` 突然 403 了一个看似正常的路径」一个答案。
> 全部 trigger-based。§61–§63 是 2026-12-05 三方压缩对比（annovibe / pi-web / dsh）+ v2 设计审核的产物，
> 解法见 `docs/reviews/2026-12-05-compaction-design-v2.md`（证据与审计轨迹见同目录 comparison 稿）；
> §63 的前置依赖是 §38。§36–§38 是 2026-11-30 那轮方案审核的产物
> （`docs/plans/2026-11-30-comprehensive-review-and-remediation-plan-review1.md`）。
> 两者都是 0.8.202 那轮 models.json 审稿的产物；§27–§31 是 2026-11-11 那批定时任务/工作台工作的
> 收尾产物，已全部关闭。其余条目仍然只有「裁决 / 例行 / 已明确不做」三类。
> §24 的解法记在 `docs/plans/2026-11-09-enforce-impact-assessment.md`：改的是 ceiling 的**构造**
> （能委派的父额外许可子 agent 的五个协作工具），不是预设；复测 **0/31** 个子会话会失去用过的工具。
> 第 23 条第 6 条（"`mcp:` 是死角"）经实测**不成立**。
>
> **"§2–§22 的缺陷类条目全部关闭"这个说法要分清三类条目**（0.8.197 统一口径；在此之前
> `CHANGELOG` 的 0.8.193 段写过"§1–§22 全部关闭"，与本文自相矛盾）：
> - **裁决类**：§1（禁止为行数拆分）是 2026-11-01 的**决定**，只有触发条件没有"修好"；
> - **例行类**：§4（bundled devDependencies 的季度人工 `npm audit --include=dev`）是一项常做常有的巡检；
> - **常驻观察/未做产品决定**：§5（models.dev 价格目录，"已明确不做"）、§14（已修复 **6/7**，剩下的一条等触发）。
>
> 这三类**不算未关闭条目**；把它们算进来会让人以为还有五个缺陷要修。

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

## 3. ~~ui-smoke 第二步：fork / branch / trust / deferred media~~ ✅ 全部完成（trust 补于 0.8.185）

**现状（2026-11-01 更新）**：fork 与 in-session branch 的**浏览器版**已落地（2026-11-01，脚本改动、不发版；`smoke:ui` 43 → 47）：
`ui-fixture.sh` 播种一个带分支的 JSONL（`branch root` → `answer A` → 两个共享 parent 的叶子 → `fork me`），
smoke 断言「Fork from here 后 `/api/sessions` 多一条且 `parentSessionId` 指回原会话」与
「Branches 卡片切换叶子后正文变化」。契约层（`test:api` 18c–18k、19a–19g、20、21a/21b）照旧。
**仍然没有**：project-trust 横幅、deferred media 的**浏览器**断言。deferred media 的 **api 层**契约已在
0.8.170 钉住（`test:api` 23a–23c：`deferMedia=1` 保留块索引 1、只剥 `data`、`/media?kind=image&toolCallId=…&blockIndex=1`
取回原 base64，以及「不带 `deferMedia` 时 `data` 仍在」的反向对照）。

**触发条件**：下次动 `ProjectTrustBanner` 时补对应断言；fork / branch 与 deferred media 三条已不再需要。

**已补（0.8.183）**：deferred media 的**浏览器**那一条。`ui-fixture.sh` 播一个 tool result 内联 1x1 PNG 的会话
（`…b1a2`），`smoke:ui` 走真实的两次展开（先 `[title="Expand process"]`，再
`button[aria-expanded]:has-text("screenshot")`），断言 ①`img[src^="data:image/png"]` 真的画出来（`naturalWidth > 0`）
且请求参数是 `kind=image&blockIndex=1&toolCallId=call-media-smoke`（块索引必须穿过 deferral）；
②同一 tool result 的文本仍在。**反向对照**：把 `applyContextDeferral` 的 toolResult 分支改成不剥 payload 后，
图片仍显示但 **`requests=0`** → 恰好只有这一条变红（56/57），证明断言测的是延迟往返而不是「页面上有张图」。

**project-trust 横幅（0.8.185 已补）**：`ui-fixture.sh` 新增第三个项目 `cwd-c`，带
`.agents/skills/trust-demo`（`hasTrustRequiringProjectResources()` 的触发条件之一）且**不写 trust 条目**；
`trust.json` 只给 `cwd-b`（保持文件非空、又不信任 cwd-c）。三条断言：
①未信任项目显示横幅 + `Trust project` 按钮；②点击后横幅消失；③**无此类资源的项目（cwd-a）不显示横幅**
—— 第三条是负向对照，防止"横幅恒显示"这种回归。

**踩到的坑**：`tech-debt` 原来担心它会让 `GET /api/models` 的 `projectTrusted` 断言受影响，实测**没有** ——
cwd-a/cwd-b 本身不含 trust-requiring 资源，`requiresTrust` 仍为 false，models 检查全绿。
**反向对照**：把 `ProjectTrustBanner` 的早退改成只有 `!cwd` 才返回时，②③同时变红（60/62），
①仍绿 —— 三条断言各自覆盖不同的东西。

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

- prod：**0 vulnerabilities**（2026-12-01，pi SDK 1.7.0 升级后实测）。曾经的两批都已清零：
  `GHSA-G3HV-75WG-M249`（minimatch 传递链）随 `pi-coding-agent@1.7.0` 钉 minimatch 11.0.3 消失，
  `scripts/audit-prod.mjs` 的显式例外**已在同一个 commit 删除**（白名单现在是空的）；
  7 条 next moderate 随 next 16.4.6 消失（0.8.222）；
- 全量 `npm audit --include=dev`：**17 项 = 0C/2H/7M/8L**（2026-12-01 实测）；
  剩余 high 只有 `linkify-it` 与经它的 `ansi-to-react`（`pdfjs-dist` 的 `GHSA-HQ66-CQWQ-W95J`
  已随 6.x 清零，见下 pdfjs 段）；1 条 low 是 KaTeX prototype pollution（`fixAvailable: false`）。
- 0.8.160 前的处置：`npm audit fix --include=dev` 把 `mermaid 11.15.0 → 11.17.2`、
  `dompurify 3.4.11 → 3.4.17`、`js-yaml → 4.3.2`（只动 `package-lock.json`），实测生产构建 +
  `test:api` 60/60 + `smoke:ui` 43/43 + 浏览器内 mermaid 渲染通过。

**触发条件**：**每季度人工跑一次** `env -u NODE_ENV npm audit --include=dev`（本机默认导出
`NODE_ENV=production`，裸 `npm audit` 会把 devDependencies 当 extraneous），或上游发布安全通告时随时跑。
升级后必须重跑生产构建 + `smoke:ui`（widget/markdown/mermaid 渲染都在链上）。

**明确不做**：

- 不为「保险」升 `mermaid` **大版本**（渲染行为变化面远大于收益）；
- 不给 `minimatch` 加顶层 `overrides` 硬升（会改 pi 自身的 glob 行为）——这条现在只是历史记录，SDK 1.7.0 自己钉了 11.0.3；
- 不因为「prod 曾经是 3 moderate」就下调 `--audit-level`；prod 现在是 0，任何新 advisory 都该直接红。

**验收**：每次季度复核在本文追加一行「日期 / 命令 / 结果 / 处置」；白名单条目只能靠升级删除，
不能靠放宽条件。

### 季度复核记录

| 日期 | 命令 | 结果 | 处置 |
|---|---|---|---|
| 2026-10-31 | `env -u NODE_ENV npm audit --include=dev`；`env -u NODE_ENV node scripts/audit-prod.mjs`；`env -u NODE_ENV npm audit --omit=dev` | 全量 **29 项 = 0C/3H/18M/8L**，去重 **5 条 advisory**（下表）；`audit-prod` **通过**（1 条白名单 `GHSA-G3HV-75WG-M249`）；`--omit=dev` **3 moderate = 同一条 minimatch** | 无新增 advisory，不动 mermaid/dompurify（0.8.160 前的 patch 升级仍有效）；`pdfjs-dist` 的 high 继续开，首次给出 6.x 评估（见下，结论「待执行 + 前置断言」） |
| 2026-10-31 | 补两条 PDF 浏览器断言后：`env -u NODE_ENV npm i -D pdfjs-dist@6.4.299`；`env -u NODE_ENV npm audit --include=dev`；`node scripts/audit-prod.mjs`；副本内 `npm run build` + `scripts/ui-fixture.sh` + `npm run smoke:ui`（43/43、`--many 300` 46/46）+ `npm run test:api`（60/60） | 全量 **28 项 = 0C/2H/18M/8L**（少的那条 high 就是 `GHSA-HQ66-CQWQ-W95J`）；`audit-prod` **通过**（白名单不变，1 条 minimatch）；`tsc` / `npm test` 613 / `lint` 全绿；浏览器内两条 PDF 路径 PASS（预览 `ink=1544/484704`、附件 `· text`） | **`pdfjs-dist` 已升到 `6.4.299`**（`legacy/build/*` 入口与 `getDocument`/`render`/`getTextContent` 签名均未变，组件零改动）；`@napi-rs/canvas` 随之 `0.1.100 → 1.1.0`（node-only 可选依赖，不进浏览器包）；剩余 high 只等 `ansi-to-react`/`linkify-it` 上游 |
| 2026-11-30 | `env -u NODE_ENV npm audit --include=dev`；`env -u NODE_ENV node scripts/audit-prod.mjs`；`env -u NODE_ENV npm audit --omit=dev` | 全量 **19 项 = 0C/2H/9M/8L**，去重 **11 条 advisory**（2 high linkify-it、1 low KaTeX `fixAvailable:false`、minimatch + 7 条 next moderate）；`audit-prod` **红**：7 条 next moderate 未白名单（2026-11 通告，fix 16.4.6）；minimatch 的 `fixAvailable` 变为 `pi-coding-agent@1.7.0`（`isSemVerMajor:false`） | **next 16.4.3 → 16.4.6 提前到 0.8.222**（原排在 review-followup v2 WP2；门禁红不能发版）；minimatch 白名单保留到 SDK 1.7.0 升级（WP3）后删除——复审条件已触发；KaTeX low 无 fix，观察；linkify-it ×2 处置不变（不降 ansi-to-react 大版本） |
| 2026-11-30（方案审核复核） | 同上三条 + `npm audit --include=dev --json` 读 `vulnerabilities.minimatch.fixAvailable` | 全量 **18 项 = 0C/2H/8M/8L**（next 升级后少了一条 moderate）；`audit-prod` **通过**（1 条白名单）；`fixAvailable` 确认为 `{ name: "@earendil-works/pi-coding-agent", version: "1.7.0", isSemVerMajor: false }` | **白名单理由改写**：`scripts/audit-prod.mjs` 不再声称「no fix available」（那已不属实，且违反本文「只有无修复才豁免」的规则），改为**带复审期限的显式例外**（SDK 1.7.0 升级即删，最迟 2027-01-31）。README 的对应描述同步 |
| 2026-12-01（pi SDK 1.7.0 升级） | `npm audit --omit=dev`；`node scripts/audit-prod.mjs`；`npm audit --include=dev --json` | prod **0 vulnerabilities**；`audit-prod` **通过，0 条白名单**；全量 **17 项 = 0C/2H/7M/8L** | **删除 `GHSA-G3HV-75WG-M249` 的显式例外**（复审触发条件就是这次升级，`pi-coding-agent` 已钉 minimatch 11.0.3）；新增 `lib/sdk-pin.test.mjs` 一条断言钉住「例外不许续期」；linkify-it ×2 处置不变 |

去重后（advisory 视角，**28** 是**包**视角；`pdfjs-dist` 那条已随 6.4.299 消除）：

| 严重度 | advisory | 受影响的包（项数） | fixAvailable |
|---|---|---|---|
| high | `GHSA-22P9-WV53-3RQ4` LinkifyIt#match 二次复杂度 | `linkify-it`（经 `ansi-to-react@6.2.6`，chunk `2693-*` 命中，随 `.next` 发布） | 「降级」到 `ansi-to-react@6.1.6`（该版本不依赖 linkify-it，代价是丢掉 URL 自动链接），`isSemVerMajor: true` |
| high | `GHSA-V245-V573-V5VM` linkify-it `mailto:` scan-loop DoS | 同上（同一对包，两条 advisory） | 同上 |
| ~~high~~ | ~~`GHSA-HQ66-CQWQ-W95J` 恶意 PDF 可执行 JS~~ **已清零** | ~~`pdfjs-dist@5.7.284`（worker 随 `.next` 发布）~~ → `pdfjs-dist@6.4.299` | 已升级（2026-10-31），见下 pdfjs 段 |
| moderate | `GHSA-G3HV-75WG-M249` minimatch globparts DoS | `minimatch` + `@earendil-works/pi-coding-agent` / `@seqyuan/pi-kernel-plot`（3 项） | **`pi-coding-agent@1.7.0`**（2026-11-30 起；`scripts/audit-prod.mjs` 里是带复审期限的显式例外，升级即删） |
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
- **§10 models.json 写入前的 schema 闸门（0.8.169）**：`validateModelsConfigFields()`（`lib/models-config-validate.ts`）
  在 merge 之前拦住 `contextWindow`/`maxTokens` 非正整数、`models[].id` 空/重复、cost 负价、`tiers[]`/
  `promptCache`/`inputLimits` 越界与 `modelOverrides` 的 `tiers[]`/`input[]` 缺口（`400 MODELS_CONFIG_INVALID`
  + `fields[]`）；`sanitizeModelsConfig()` 只收敛（cost 四 rate、tiers 逐条、空串删键、`input` 到
  `["text","image"]`）。不要再把校验塞回 sanitize 或反过来在 `validate` 里补默认值。
  断言：`test:api` 22c–22h，`lib/models-config-{validate,sanitize,model}.test.mjs`（详见 §10）。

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

## 10. models.json 写入前没有 schema 闸门（已修复，0.8.169）

> **状态：已落地（0.8.169）** —— 数值/身份闸门在 `PUT` 的 merge 之前，`cost`/`input` 的完整性在
> `sanitizeModelsConfig()`；见下方「现状（已修复）」与 §6 的指针。

**现状（已修复，0.8.169）**：写盘管线是
`① body → ② 形状（0.8.168）→ ③ 读盘 → ④ 字段 → merge → sanitize → 写盘`，两道闸门都是纯函数、零 import：

- `validateModelsConfigFields()`（`lib/models-config-validate.ts`）跑在 `mergeModelsConfigSecrets()` **之前**、
  `sanitizeModelsConfig()` **之前**：sanitize 会静默丢弃空 id 的 model 行，校验放在它后面就只剩
  「你刚才那行不见了」。非法配置一律 `400` + `code: MODELS_CONFIG_INVALID` + `fields[]` 字段路径
  （`apiErrorResponse(..., expose: true)`，`summary` = 「models.json 有 N 处字段不合法，未写盘」，
  单次响应最多 20 条 issue），**磁盘字节不变**。
- 规则表逐条对照 SDK schema：`models[].id` 必填/非空/同 provider 内唯一；`contextWindow`/`maxTokens`
  必须是大于 0 的整数；`cost` 四个 rate 与 `tiers[]` 的阈值必须非负；`promptCache.{short,long}` > 0；
  `inputLimits.*` >= 1、`jpegQuality` 1..100；`modelOverrides` 的 `tiers[]` 必须完整（`Partial` 只放宽顶层
  四个 rate）、`input[]` 必须在 `["text","image"]` 内。客户端 footer 用**同一份**函数判断「能不能保存」。
- `sanitizeModelsConfig()` 从此只负责**收敛**：补齐 cost 四个 rate（`ModelCostSchema` 四个 rate 全必填，
  只补两个等于「只填一个价格框就让整份文件作废」）、`tiers[]` 逐条清洗（阈值算不出来的丢弃，其余补全，
  只有 tiers 的组不再整组丢掉）、`name`/`api`/`baseUrl` 空串删键（schema 是 `minLength: 1`）、
  `models[].input` 与 `modelOverrides.<id>.input` 收敛到 `["text","image"]`（过滤后为空删键）。
  override 的 `cost`/`tiers` **不补不丢**（补默认 rate 会把「只覆盖 input 价格」变成「重定义整块价格」）。
- 客户端：`parseNumericField(raw, { min, integer })`（`lib/models-config-model.ts`）是数字字段的唯一取值口径
  —— 空/空白/`NaN`/`Infinity` → `undefined`（= 继承），`integer` 取整数部分，低于 `min` **clamp 到 min**；
  `NumInput` 增 `min`/`integer` 并落到 DOM 的 `min`/`step`；footer 显示首条 issue（`path：message` +
  「（共 N 处）」）并禁用 Save，不做 per-field 就地红字。

**触发条件**：无（已落地）。新规则一律加到 `validateModelsConfigFields()` 的规则表 + 单测，
不要在 `sanitizeModelsConfig()` 里抛错（它只收敛）。

**原问题（0.8.168 之前）**：`PUT /api/models-config` 只做 `sanitizeModelsConfig()`（丢空 id、归一化 cost），
**不校验这份配置 pi 能不能加载**。两条实测症状（记录当时的事实，其中“模型整体消失”已按实测修正为“整份文件作废”）：

1. **数值域或模态会让整份文件失效**：`contextWindow: 0`（或负数）命中 `exclusiveMinimum: 0`，
   `ModelConfig.load()` 校验失败 → **整份 models.json 作废**（回落到空配置，不是「该 provider 的模型消失」），
   **而编辑器在保存时是静默成功的**。UI 侧 `NumInput` 是裸 `<input type="number">`，没有任何下限约束。
   同一个 failure mode 还有两处：只填一个价格框（`cost` 缺 rate）、`input` 里写了 `pdf`/`audio`。
2. **`models[]` 没有身份校验**：`addModel` 造的 `{ id: "" }` 会在保存时被 `sanitizeModelsConfig()`
   静默滤掉（回读后那一行凭空消失）；重复 id 也允许，且 header 读写按 id 配对 → 两行串台。

**验收**（断言位置）：

- 数值 / 身份：`test:api` **22c**（`contextWindow: 0` → 400 + `fields[].path` + 磁盘字节不变）、
  **22d**（同 provider 两行同 id → 400）；
- `cost` 四 rate：**22f**（只填 `cost.input` → 落盘四键齐全）；`input` 模态：**22g**（`input: ["text","pdf"]`
  → 落盘没有 `pdf`）；
- `modelOverrides` 的 `tiers[]`/`input[]`：**22h**（半填 tier → 400 + 字段路径 + 字节不变，完整 override
  → 200 且原样落盘）；
- 「留空 = 沿用」仍成立：**22e**（GET 脱敏往返，`apiKey` 在磁盘上仍是原值）；
- 单测：`lib/models-config-validate.test.mjs`（21 条）、`lib/models-config-sanitize.test.mjs`（13 条）、
  `lib/models-config-model.test.mjs`（`parseNumericField` 3 条 + `INPUT_CAPABILITIES` 对 SDK 枚举的直接断言）；
  `smoke:ui` 的 ModelsConfig 五条检查仍绿（47/47）；
- 回退：客户端提交单独 revert 即恢复「能存但存坏」；回退 sanitize 必须同时回退 22f/22g。

**出处**：2026-11-01 的 models/provider 只读审稿（`ModelRuntime.create({modelsPath})` 实测 +
`components/ModelsConfig.tsx` 代码走读）；0.8.169 落地时的两处审计补充（`INPUT_CAPABILITIES` 直接断言、
`modelOverrides` 的 `tiers`/`input` 闸门）。参考实现在 `/Volumes/process/tmp/agents/deepseek-harness` 的
`packages/client/ui-settings-models`（组件内 `schema.validate(node, next)` + 宿主侧校验），
**抄结构，不要抄代码**。

---

> 下面四条与 §10 同一轮审稿的后半部分（同一份对照阅读，触发条件各自独立，可各自单独做）。

## 11. 改 model id 会静默丢掉 model 级 headers（已修复，0.8.171）

> **状态：已落地（0.8.171）** —— `modelIdFrom` 别名通道（与 `apiKeyFrom` 同构）。编辑器在
> `updateModel()` 里记「新 id → 基线旧 id」（链压平成单跳），`handleSave` 只提交「provider 与
> 新 id 都还在」的部分；服务端 `mergeModelEntries()` 直连未命中时才查别名（单跳、只在本 provider
> 内生效）。`test:api` 24a 端到端钉住：写 header → GET 脱敏成 `""` → 只改 id + 带别名 PUT →
> 磁盘上新 id 上仍是原值。剩余风险：**只改 id 不带别名**仍会丢（这是 `modelIdFrom` 存在的理由，
> 脚本调用方必须自己提供别名，与 `apiKeyFrom` 同一契约）。
>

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

## 12. provider 的内联 apiKey 没有删除通道（已修复，0.8.171）

> **状态：已落地（0.8.171）** —— 顶层 `apiKeyRemoved: string[]` 墓碑 + provider 详情的
> 「删除已保存的 key」按钮（`window.confirm` 二次确认，文案说明 `auth.json` 的登录凭据不受影响）。
> 合并**之后**按 provider 删键（落盘没有 `apiKey` 键，不是 `""`），且排在 `apiKeyFrom` 迁移之后
> ——「改名 + 删除」同时出现时以删除为准。清空后占位符变成「保存后删除该 key」，绿点用派生布尔
> （不改写 `apiKeyConfigured`），`handleCancel` 也把这些待删项算进 dirty。
>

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
> `MODELS_CONFIG_CONFLICT`）仍未做**，已拆成独立条目 **§15**（版本位预留 0.8.172）。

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

## 14. ModelsConfig 增删路径的局部杂质（已修复 6/7，0.8.170）

> **状态：已落地（0.8.170）** —— 除「index 当身份」之外全部清掉；那一条的触发条件改写成「真的加树行内删除时」。
> 逐条对应见下面的 ~~删除线~~ 与「现状（已修复）」。

**现状（已修复，0.8.170）**：六条已落地 ——

- ~~挂载副作用改配置~~ → **删掉 effect**，不搬进 `sanitize`（`ProviderDetail` 的 Select 用
  `provider.api ?? "openai-completions"` 显示默认值，pi 的 schema 全 Optional、合成时也有 fallback）。
  0.8.170 新增 `smoke:ui` 检查「a provider saved without an api field opens clean」（打开 → 连点两次
  Cancel → `confirmFired === 0`），把「打开即 dirty」钉成浏览器断言；
- ~~updater 里调 setState~~ → `deleteProvider` / `addModel` 改成从闭包 `config.providers` 算出
  `remaining` / `index`，updater 恢复纯函数（依赖数组 `[config.providers]`）；
- ~~新建 provider 零校验~~ → `lib/models-config-validate.ts` 的 `providerDraftErrors()`（照抄 pi
  `provider-composer` 的两条判据）并进字段闸门，所以 footer 会挡住 Save、`PUT` 也返回 400；
  `renameProvider` 增加字符集闸门 `/^[A-Za-z0-9._-]+$/`；`ProviderDetail` 在缺 baseUrl/models 时给提示行；
- ~~Discover 导入会改到别人~~ → `discover()` 成功后只默认勾选**目标 provider 还没有**的 id
  （`preselectDiscoveredModels()`），footer 变成「N new / M selected · 将写入已有 provider「x」」，
  baseUrl 归一化统一走 `lib/base-url.ts`（客户端）与 `lib/model-discovery.ts`（服务端，两份由
  `lib/base-url.test.mjs` 钉住一致）；
- ~~删模型不清同名覆盖~~ → `removeModel` 连带删除同名 `modelOverrides` 条目，确认框里写明；
- ~~空数组两种写法~~ → `removeModel` 删空时保留 `models: []`（与 `sanitizeModelsConfig` 的权威形状一致），
  并配一条 sanitize 单测。

**仍然存在的（1 条，触发式）**：**index 当身份** —— 选中项是 `{ type: "model", providerName, index }`，
树行 `key={i}`。今天靠「删完就切回 provider 详情」没炸；**触发条件：真的加「树行内删除/拖拽排序」时**
（那时必须先把身份换成 `modelId`，否则删中间一行会错位）。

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

---

## 15. models.json 的 revision / 409 并发栅栏（已落地，0.8.172）

> **状态：已落地（0.8.172）** —— 内容 sha256 版本号走 HTTP 头（`X-Models-Config-Revision`），
> `lib/models-config-revision.ts` 单测钉住「同字节同 hash / 一字节差异不同 hash / `null` → `""` / 32 位 hex」；
> `GET` 带版本号、`PUT` 比对（`readModelsJson()` 之后、merge 之前），不匹配 → `409 MODELS_CONFIG_CONFLICT`
> **且磁盘字节不变**；**不带该头 = 无条件写**（老客户端 / 脚本零影响）。客户端 `fetchModelsConfig()` 记下
> 版本号、`handleSave` 带上、409 时提示并重新载入；回读失败时 revision 置 `null`（下次无条件写，避免假冲突）。
> `test:api` 25a/25b 覆盖过期 → 409 字节不变、当前版本与无头 → 200 且**内容不变时 revision 保持不变**
> （这条正是「不用 mtime」的原因：原子写会换 mtime）。
> **接受风险**：比较与 `rename` 之间仍有毫秒级 TOCTOU，不引入文件锁（并发写者只有第二个标签页 / 手改编辑器）。
>

**现状**：形状护栏（0.8.168）与字段闸门（0.8.169）已经消掉「整份文件报废」这个损失面，但
`PUT /api/models-config` 仍是**无条件整份覆盖**：另一个标签页 / 手改编辑器 / 同 `agentDir` 的第二个进程
在中间改了 `models.json`，这一次保存就把**非凭据字段**整段回滚（凭据因为 `mergeModelsConfigSecrets()`
侥幸活下来，反而让丢失更难察觉）。设计已定版，只是没排期：

- revision 用**内容 sha256**（`sha256(raw).slice(0,32)`，文件不存在 → `""`），不用 mtime+size
  （原子写在幂等重存时会变 mtime，制造假冲突）；`readModelsJson()` 需要同时返回 `raw`；
- 传递走 **HTTP 头**：`GET` 响应加 `X-Models-Config-Revision`，`PUT` 读 `x-models-config-revision`，
  **无该头 = 无条件写**（老客户端 / 脚本零影响）。不要走 body 字段 —— 那要把新键加进 `UI_ONLY_KEYS` 与
  `fetchModelsConfig()` 的 delete 名单两处，否则「GET 原样 PUT 回来」会把 revision 落进磁盘；
- 比较时机：`readModelsJson()` 之后、`merge` 之前；不匹配 → `409 MODELS_CONFIG_CONFLICT` + `expose: true`
  + 磁盘字节不变；
- 客户端：`fetchModelsConfig()` 存 revision、`handleSave` 带头、409 → 提示「配置已在别处被修改，已重新加载」
  并走现有 `loadModelsConfig()`；回读失败时 revision 置 `null`（下次无条件写，避免假冲突）。

**触发条件（什么时候做）**：三条任一 —— ①第二个标签页真实出现「保存把另一边的改动回滚」的反馈；
②给脚本 / 扩展正式开这条路由；③同 `agentDir` 多进程成为常态。**版本位已预留 0.8.172**。成本依据：
`getModelsPath()` 在 SDK `dist/` 内只有定义、没有调用点 → pi CLI 1.4 不写 `models.json`，真实冲突源只剩
第二个标签页、手改编辑器与第二个进程。

**验收**：

- `lib/models-config-revision.test.mjs`：同字节同 hash / 不同字节不同 hash / `null` → `""` / 32 位 hex；
- `test:api` 25a（过期 revision → 409 + `MODELS_CONFIG_CONFLICT` + 磁盘字节不变）、25b（当前 revision
  与不带该头 → 200，脚本行为不变）；
- 残余 TOCTOU（比较与 `rename` 之间的毫秒级窗口）记录为**接受风险**，不引入文件锁。

**出处**：§13 的进阶项；2026-11-02 三轨评审的 track-a §13（定了头方案，否决 body 字段与 mtime+size）。

---

## 16. ~~`smoke:ui` 对 ModelsConfig 的 Save 按钮零覆盖~~ ✅ 已修复（0.8.182）

**现状**：0.8.169 给 footer 加了两条新状态 —— `saveBlocked`（首条 issue + Save 置灰）与
`+ model` 后空 `id` 的行。`scripts/ui-smoke.mjs` 现有的 ModelsConfig 检查只**打开**编辑器
（Models tab / alpha / beta / provider detail / headers 占位符），从不点 Save，也不看 `disabled`：
把 `saveBlocked` 恒设为 `true`（谁都存不了）或把那条 footer 提示删掉，47 条检查全绿。
服务端闸门由 `test:api` 22c–22h 钉住，客户端这一侧没有任何断言。

**触发条件（什么时候做）**：下一批动 `components/ModelsConfig.tsx` 的 footer / Save / 数值输入时
（批次 3 的 `ProviderDetail` 与 `handleSave` 预检正好在这个窗口）；或第一次出现「Save 该亮没亮 /
该灰没灰」的反馈。

**验收**：在既有 `menuPage` 的 `MODELS_CONFIG_API` mock 上补 2 条检查（在那时的 `expectedChecks` 上 +2；
当前基线 47，`--many 300` 时 50），同一提交改 `scripts/ui-smoke.mjs` 里 `expectedChecks` 与其上方的分组注释：

- 合法 fixture（mock 返回全合法配置）上 Save **可点**（`disabled === false`）；
- 点 `+ model`（新行 `id` 为空）后 Save **被禁用**且 footer 出现 `models.<n>.id` 字段路径。

不 PUT（会污染 fixture），只断言按钮状态与文案，写路径继续由 `test:api` 覆盖。

**出处**：0.8.169 发版前审核（客户端 footer 的 `fieldIssues` / `saveBlocked` 只被单测间接覆盖）。

**已落地（0.8.182）**：`smoke:ui` 53 → **55**（`--many 300` 56 → **58**）。用现有 `MODELS_CONFIG_API`
mock 造合法配置（一个 model、id 非空且唯一），断言 Save **可点**；再点 `+ model` 让新行 id 为空，
断言 Save **被禁用**且 footer 出现 `providers.alpha.models.1.id` + 「非空」文案。**不 PUT**（会污染 fixture），
写路径继续由 `test:api` 22c–22h 覆盖。

**反向对照已做（两次，第一次方法错了）**：
- 第一次把 `saveBlocked` 钉成 `true` —— **这不是 §16 描述的退化**，它会让空数组上的 `fieldIssues[0].path`
  直接抛错，整页崩掉（8 条既有断言连带变红）。说明「钉死 saveBlocked」不是一个合法的对照。
- 第二次改成「Save 永远可点」（`disabled={saving || savedOk}`，去掉 `saveBlocked`），这才是「该灰没灰」：
  **恰好只有新加的那条变红（54/55）**，其余 54 条全绿。

---

## 17. ~~扩展的机器可读 widget 没有闸门（`PI_*_JSON:` 一律被当文案渲染）~~ ✅ 已修复（0.8.174）

**现状**：`setWidget` 被当成不透明显示文本 —— `hooks/useExtensionUi.ts` 原样存 `lines`，
`components/ExtensionUi.tsx` 用 `<pre>{lines.join("\n")}</pre>` 直接渲染（`placement` 也不看）。
但 `pi-subagents` 在 `ctx.mode === "rpc"` 时把 `subagent-async` 这个 key 当成**宿主协议**用：
一行 `PI_SUBAGENT_ASYNC_JSON:{…}`（`src/shared/types.js` 的 `WIDGET_KEY`，
`src/runs/background/async-status-snapshot.js` 的编码器），同族的 `subagent-inspect`
（`PI_SUBAGENT_INSPECT_JSON:`）在文档里明确写着 hosts **must not render**。
结果：跑 subagent 时 composer 上方出现一整段原始 JSON。

**触发条件**：装了 `pi-subagents` 并在会话里跑 `subagent`（workflow / 并行 lane 都会写这个 widget）。
`pi-subagents` 升级到新版本号前缀时同样会复发。

**验收**：新增 `lib/subagent-widget.ts`（前缀识别、`JSON.parse` 前拒收 >256 KB、`kind`/`version` 白名单、
`runs≤20`/`children≤8`/`depth≤3`、字段截断、`summarizeSubagentSnapshot()`）；
`hooks/useExtensionUi.ts` 的两个入口（`setWidget` 与 `applyFromState`）都过分类器，
渲染层永远拿不到原始 `lines`；任何未知 `PI_*_JSON:` widget 直接丢弃。
`lib/subagent-widget.test.mjs` 断言：真实报文 → `subagents: 2 running · 1 failed`；
**返回的任何字符串都不含 `PI_`**；`runs:[null,42]`、`children:"x"`、`version:2` 一律安全降级。

**出处**：2026-11-03 用户报告（composer 上方吐 `PI_SUBAGENT_ASYNC_JSON` 原文）；两轨评审 track-B §1。

**已落地（0.8.174）**：`lib/subagent-widget.ts`（`parseSubagentAsyncWidget` / `summarizeSubagentSnapshot` /
`classifyExtensionWidgets` / `collectLeafNodes`），`hooks/useExtensionUi.ts` 的两个入口都只暴露分类后结果，
`components/ExtensionUi.tsx` 渲染 chip 并尊重 `placement`，`lib/subagent-run.ts` 的 `mergeSnapshotRuns()`
把快照并进 subagent 面板。真实报文实测：1373 字符原始 JSON → `subagents: 2 running · 1 failed`（33 字符）。
`lib/subagent-widget.test.mjs`（9 条）+ `lib/subagent-run.test.mjs`（8 条）。剩余：只解析 version 1，
扩展升版本时要跟着改（未知版本按「丢弃」处理，不会回落到渲染原文）。

---

## 18. ~~流式装配的空洞与「裁剪过的重放不报 gap」~~ ✅ 已修复（0.8.173 / 验收补于 0.8.181）

**现状**：两件事叠加才出事 ——

1. `lib/streaming-message.ts` 的 `updateContentBlock` 用 `content[contentIndex] = next` 赋值，
   index 跳号就留下**稀疏数组**；`blocks.entries()` / `for (const block of content)` 对空洞产出
   `undefined`，于是 `block.type` 抛 `Cannot read properties of undefined (reading 'type')`；
2. 协议侧允许这种跳号合法发生：`lib/agent-event-wire.ts` 把 `partial` 剥掉（delta-only，无快照可自愈），
   而 `lib/sse-replay.ts` 在**没有游标**时返回 `replayGap: false`，`rpc-manager` 于是把已经从头裁剪过的
   200 条环形缓冲整段重放，且不告诉客户端「你拿到的是半截」。

0.8.173 已修：reducer 用 `padding` 占位块填空（`lib/content-blocks.ts` 的 `isPaddingBlock()`，
渲染层与文本提取都丢弃），首次挂载且缓冲已裁剪时 `replayGap: true`（走既有 `replay_gap → reload`），
`replay_gap` 同时 `reset` 流式气泡；九处迭代点统一 `isContentBlock()` 守卫；
`MessageErrorBoundary` 细到单条消息。

**0.8.181 复核结论**：

- 「没有显式 `stream_reset`」**不是缺口**：`agent_start` 在客户端已经走 `streamAction: {type:"start"}` →
  `streamReducer` 直接把气泡清成 `{isStreaming:true, streamingMessage:null}`，不需要额外事件。
- 「畸形 JSONL 仍可能 500」**在 0.8.173 就已被 `applyContextDeferral` 的守卫堵住**，但当时只有代码没有断言。
  `test:api` 28a 现在钉住它：会话文件里塞入 string content、缺 `thinking` 的 thinking 块、`content: null`
  的 toolResult，再按 UI 的默认参数（`deferThinking=1&deferMedia=1`）读，必须 **200 且 4 条消息**。
  **反向对照已做**：把 `lib/context-deferral.ts` 换回 0.8.172 的版本（`git show 710330c:…`）后重跑，
  28a 返回 **500**，其余 92 条全绿 —— 证明这条断言探的是真缺陷。
- 因此 §18 关账：**没有剩余代码改动**，只有断言补齐（这正是「有风险但无自动化」清单的最后一项）。

**触发条件**：会话里出现长回合（>200 个 delta）并在其中刷新页面 / 切标签页回来 / 点错误边界的重试。

**验收**：`lib/streaming-message.test.mjs`（跳号不产生空洞、10⁶ 索引被拒、padding 不被文本 delta 追加）、
`lib/sse-replay.test.mjs`（无游标 + 已裁剪 → `replayGap: true`；无游标 + 完整 → `false`）、
`lib/message-view-model.test.mjs`（稀疏/null/padding 不抛）、
`lib/agent-event-model.test.mjs`（`replay_gap` → `reset` + `reload`）。

**出处**：2026-11-03 用户报告（两个会话白屏 + `reading 'type'`）；两轨评审 track-A P1-1/P1-2 与 track-B §2。

---

## 19. ~~DELETE 重挂的 busy 分支与「真的原子」没有黑盒断言~~ ✅ 已修复（0.8.180）

**现状**：0.8.175 把 `DELETE /api/sessions/[id]` 的子会话重挂改成三步——先读**有界首行**筛候选
（`lib/session-reparent.ts`）、对 `getRpcSession(childId)?.isBusy()` 的子会话**直接跳过**、
对剩下的用 `writeFileAtomicSync()`（临时文件 + rename，保留原 mode）写。旧实现是「读全文 +
`writeFileSync` 原地重写」：`open("w")` 先截断，崩在中间留下截断的会话文件（侧栏显示 orphaned），
且会与正在追加的 child 抢写。

留的口子：`test:api` 26a–26d 只钉**行为语义**（只改首行 / 根会话删键 / 兄弟文件零改动 / mode 不变），
**旧实现同样能让它们全绿** —— 真正的风险是崩溃窗口与并发抢写，黑盒 HTTP 观测不到。要让一个会话
真正 `busy`，需要一个「会挂住」的 fixture provider（现在的 `alpha`/`beta` 都是快返回/快失败）。

**触发条件**：①第一次出现「删会话后某个 fork 的会话文件损坏/变短」的反馈；②给
`test:api` 加 fixture provider 时（顺带补 26e：busy child 的字节在 DELETE 前后完全一致）。

**验收**：`test:api` 新增 26e —— 让 child 会话进入运行态（fixture provider 挂住 ≥5s），
DELETE 父会话，断言 child 文件字节完全一致（因为被跳过）；再加 26f —— DELETE 期间没有留下
`.*.tmp` 残留。

**出处**：2026-11-03 两轨评审 track-A P1-5；0.8.175 实现时自查（本项为该项唯一未自动化的一半）。

**已落地（0.8.180）**：`test:api` 26e 用 shell 模式的 `sleep 12` 把子会话真正跑起来
（`busyOperations.add("bash")`），**轮询 `GET /api/agent/<id>` 的 `running`** 直到 wrapper 就绪
（首个请求要加载扩展，等 900ms 是不够的 —— 第一版断言就是这么假绿的），再 DELETE 父会话，断言子文件
**字节完全一致**且 `parentSession` 仍指向被删父会话；26f 断言同目录没有 `.tmp` 残留。
**反向对照已做**：去掉 `isBusy()` 跳过（等价于旧实现）后恰好只有 26e 变红（`bytes=false`），其余 91 条全绿。
注意 26e 的 `parentSession` 比较必须用**字符串**而不是 `sameFile()` —— 后者走 `realpathSync`，父文件已被删除，
对"被跳过"的子会话也会返回 false（这是第二版断言假红的原因）。

## 20. ~~子 agent 观察层：三条已知限制~~ ✅ 已全部关闭（0.8.189）

**现状：三条都已关闭**（0.8.186 交付时记为已知限制，逐条实测后修掉或证明不存在）：

1. ~~fork-context 子会话布局无样本~~ → **实测**（2026-11-07，一次真实的 `context: "fork"` 运行）：扩展会同时创建
   `<parentBase>/<runId>/`（**空目录**，正是成员集检查需要的）与
   `<parentBase>/forks/<runId>/<ts>_<uuid>.jsonl`（fork 子会话，header 的 `parentSession` 指回父文件）。
   `locateChildSession()` 对真实样本命中、`hasSession: true`、时间线 11 条可读。**无需改代码**，只需把注释从
   "未验证"改成事实；`lib/subagent-artifacts.test.mjs` 增加了按实测形状（含空 run 目录、meta 无 `_<idx>_`）
   的回归用例。**并行 fork run** 会把多个子节点文件放进同一个 `forks/<runId>/` 且无法区分 → 仍然 fail-closed
   （只有恰好一个候选才返回）。
2. ~~页内一条 > 4 MB 的行让「加载更早」永久消失~~ → **已修**：`projectTimeline()` 新增 `degraded: "budget"`
   （因预算停住且未到文件头），并在"这次没翻到 offset 那么深"时仍报 `hasEarlier: true`；
   客户端的 `loadEarlier` 用 `stalled` 挡住同一 offset 的重试（避免用空页死循环），
   `SubagentRunDetail` 把按钮换成一句说明。实测：5 MB 单行的文件 `offset=1` → 空页 + `hasEarlier: true`
   + `degraded: "budget"`（修前是空页 + `hasEarlier: false`）。
3. ~~列表 memo 的键看不见同名就地重写~~ → **已修**：新增 `lib/subagent-memo-key.ts`，
   键里纳入 `*_meta.json` / `*_output.md` 的 `name:mtimeMs:size` 签名（≤200 个文件，溢出计数）；
   实测同名覆盖后 key 必变（同毫秒重写时 `mtimeMs` 不变，靠 `size` 生效，测试里写明了为什么）。

**触发条件**：无（三条都已处理）。并行 fork run 的"多候选"是**设计内的 fail-closed**，不是遗漏。

**验收**：`npm test` 909 → **920/920**（新增 4 条 timeline budget、6 条 memo-key、1 条实测 fork 形状）。

**出处**：2026-11-07 审计报告 F7/F8/F9；本轮实测记录见 `docs/plans/2026-11-05-subagent-three-layer-plan.md`。

## 21. ~~子 agent 观察层：三处覆盖缺口~~ ✅ 已关闭（0.8.193）

**原现状**：`v0.8.186` 新增测试强度整体高于仓库平均（审计做了 7 次变异，7 次全部指名道姓变红），
但三处仍无覆盖：

1. `lib/api-auth.test.mjs` 新增的那条只断言 `classifyApiPath("/api/sessions/<uuid>/subagents") === "session"`，
   而 `classifyApiPath` 的默认分支就是 `session`（fail closed）→ 无法区分"分类正确"与"没被考虑过"。
   应补：断言它不在 `PUBLIC_PATHS` / `GATEWAY_PATHS` 中，且子路径不会落进某个前缀规则。
2. `countOmittedSubagentRuns()` 的 `truncatedMetaFiles` 分支零覆盖。
3. 两个 route 文件的 `intParam` / `viewParam` / memo / `readParentSessionId` **一条单测都没有**
   （`npm test` 只扫 `lib/**/*.test.mjs`）。`""` / `"-1"` / `"1e3"` / `"+5"` 的行为目前只在 `test:api` 里间接摸到两点。

**触发条件（当时的）**：下一次改这两个 route 的参数校验或 memo；或有人重新审视 `/api/sessions/*` 的鉴权分类。

**关闭（0.8.193）**：三条都已补上，`npm test` 1088 → **1109**。

1. **`lib/api-auth.test.mjs`**：两条子 agent 路径都断言 `classifyApiPath() === "session"`（含末尾斜杠），
   并且断言它们**不在** `PUBLIC_PATHS` / `GATEWAY_PATHS`（`__testing` 的**真实**导出，不是猜的名字）、
   **不在** internal / memory 两个前缀通道下（独立复述前缀集合，不从 `classifyApiPath()` 的结果反推）；
   另加一条近亲路径的「前缀规则不许误吞」（`/api/sessionsfoo/…`、`/api/sessions-other/…`、
   `/api/session/…` 仍是 fail-closed 的 `session`，且与真路径**同类**）。
2. **`lib/subagent-runs.test.mjs`**：`truncatedMetaFiles: 3` → `omitted.children` +3（带「三项全 0」的基线），
   以及它与 `scanCapped` 互不污染（后者只进 `omitted.scanCapped`，`0` 时整个键不出现）。
3. **`lib/subagent-params.ts` + `lib/subagent-params.test.mjs`**：`parseSubagentIntParam()` /
   `parseSubagentViewParam()` 从 route 原样搬出（`""` / `"   "` / `"-1"` / `"1e3"` / `"+5"` / `" 7 "` / `"007"` /
   `"1.0"` / `"7px"` / 超上下界 / 非 safe integer / `"Timeline"` 全部有断言）；`readParentSessionId()`
   两份副本合并成 `lib/subagent-artifacts.ts` 的**一份**导出，两个 route 都改用它，3 条测试
   （正常 header / 无 id——含空 id、第一行不是 session header、半写 header / 文件不存在）。

**验收对照**：原文要求「参数校验抽成 `lib/subagent-params.ts`（纯函数）+ 单测；`api-auth` 补上面那条断言」，
已全部落地；变异验证（改坏即红）贴在提交说明与 `/tmp/subagent-plans/report-H3.md` §2。

**出处**：同上，审计报告 §3「测试强度抽查」的三条缺口。

## 22. ~~子 agent 控制面：两处"等构建 / 等真机"~~ ✅ 已全部关闭（0.8.192）

**现状：两条都已在 `v0.8.192` 之前补验并关闭。**

1. ~~`test:api` 的 30a–30j **写进脚本但从未执行**~~ → **已执行**：在克隆（`/tmp/annovibe-verify`，
   自己的 production build、端口 31299、throwaway agent dir）跑 `npm run test:api` → **103/103**。
   其中 30a–30d 覆盖钻取路由（未认证 401 / 未知 run 404 且不回显路径 / `view` 与 `limit` 闭集），
   30e–30j 覆盖控制面（未装 pi-subagents 时 `available:false, reason:"not-installed"`、`status` 501、
   空 `message` 422、`dir` 参数 422、无 cookie 401、跨站 Origin 403）。
2. ~~面板行的 `runId` 与 `asyncSnapshot.runs[].id` 是否同一 id 空间，未用真机数据验证~~
   → **已实测**（一次真实的 `async: true` 运行）：transcript 的 `details.runId` = `e41b87c9-…`，
   而 `async-subagent-runs/e41b87c9-…/status.json` 的 `runId` 与之**逐字符相同**，
   其 `steps[0].sessionFile` 落在 `<parentBase>/e41b87c9-…/run-0/session.jsonl` ——
   也就是说**同一个 id 既可用于 `steer/stop/interrupt`（status 回包按它寻址），也可用于磁盘钻取
   （`locateChildSession` 枚举的正是这个目录名）**。R4 报告里"两个 id 空间可能不一致"的疑虑不成立。
   顺带确认：`details` 里另有 `asyncId` / `asyncDir`（投影层已剥掉 `asyncDir`）。

**触发条件**：无（两条都关闭）。若 `pi-subagents` 改了异步运行的 id 命名，第 2 条需要重测。

**验收**：`npm run test:api` 103/103（需 production build）；异步 id 对齐的实测记录见
`docs/plans/2026-11-05-subagent-three-layer-plan.md` §11 的 P1 段。

**出处**：2026-11-07 审计 R4 §5「无法验证」与 R5 N1；本轮补验。

## 23. ~~子 agent capability ceiling：切到 `enforce` 之前必须做的 8 件事~~ ✅ 已全部关闭（0.8.200）

**现状**：`v0.8.195` 落地了 ceiling 的**机制**，默认 `dry-run`（只计算 + 打一行日志，不注册，
行为与之前完全一致）。`enforce` 由 `ANNOVIBE_SUBAGENT_CEILING=enforce` 显式开启，已实测生效：
注册 `allowedTools: ["read"]` 后，子会话 `session.jsonl` 里连 `"name":"bash"` 都不存在，
`status.json` 的 `capabilityAudit.removedTools` 含 `bash`；dry-run 下行为不变。

**切默认之前要补的（按重要性）**：

1. **可见性**（拆两半，两半都已完成）：loader 坏掉 = `status:"failed"` + 一行 `console.warn`，然后**什么都不限制**。
   - **前半（✅ 已完成，2026-11-08）**：(a) `box.snapshot()` 已经进了 `get_state`：
     `get_state.subagentCeiling`（`lib/subagent-ceiling-extension.ts` 的 `subagentCeilingSnapshot()`），
     `null` = 未接线，否则 `{ mode, status, allowedTools: <数量>, reason? }`；`status` 与审计行的 `policy`
     共用一张表（`subagentPolicyFromCeiling()`），`reason` 只允许闭集短码（load 失败的错误消息含绝对路径，
     已被 `sanitizeCeilingReason()` 吃掉）。读的是盒子内存快照，`get_state` 被轮询也不触发 RPC / import / fs。
     测试：`lib/subagent-audit.test.mjs`（dry-run / registered / loader 坏掉三态 + 路径不泄漏）。
   - **前半的补丁（✅ 2026-11-09，v0.8.197）**：`status` 原来从 `runtime.status` 反推，而运行时对象活得比
     `dispose()` 久 —— pi 的 `reload()` 就是 `session_shutdown` + 同一个 box 的 `session_start`，于是
     reload 之后**永不重新注册**而 `get_state` 继续报 `registered`、审计行写 `enforced`（R8-F1）。
     现在 `dispose()` 只释放 handle（在途 `sync()` 由 `epoch` 拦住），`session_start` 重新注册；
     快照多一个 `applied`（`handle !== null` 是唯一证据），`enforce` + 未注册 = 闭集新值 `not-synced`。
     测试：`lib/subagent-ceiling-extension.test.mjs` + `lib/subagent-wiring-guards.test.mjs`。
   - **后半（✅ 已完成，2026-11-09，P2-4）**：(b) 子 agent 面板上那行提示。没有它，fail-open 只存在于
     `get_state` 的 JSON 里（用户不会去翻）。
     - 服务端：`subagent_capabilities` 的应答多一个 `ceiling` 字段（`{ mode, status, allowedTools: <数量>,
       reason? } | null`）。面板本来就会因为**打开抽屉**发一次这个命令，所以零额外请求；读取的是同一个盒子
       内存快照（不发 RPC / 不 import / 不碰 fs）。投影走 `parseSubagentCeilingSnapshot()`
       （`lib/subagent-ceiling-model.ts`）：闭集、计数字、无路径，服务端与客户端**同一份**。
     - 客户端：`describeCeilingHint()`（`lib/subagent-control.ts`，纯函数）→ `{ text, tone } | null`，
       `tone` 是 `ok` / `warn` / `muted`；`components/SubagentPanel.tsx` 渲染
       `data-testid="subagent-ceiling-hint"` + `data-tone`。抽屉关着时整块不渲染。
     - 六种输入的文案钉在 `lib/subagent-control.test.mjs`：`off` / `dry-run` = muted（默认态不许画成告警），
       `enforce + registered` = ok +「N 个工具」，`enforce + not-synced` = **warn**，`too-old` /
       `unavailable` / `failed` = warn + 闭集短码，`null` / 畸形 / 自相矛盾的组合 = 不画且不抛。
     - 浏览器：`/smoke` 两个 props 驱动区块（`subagent-ceiling-dryrun` / `subagent-ceiling-notsynced`）+
       `npm run smoke:ui` 两条断言（74 → **76**，`--many` 77 → **79**）。
2. **项目信任接线** ✅ **已完成（2026-11-09，P2-5）**：`denyExtensions` 现在由项目信任喂。
   - **模型层**：`buildSubagentCeiling(activeToolNames, { projectTrusted })` →
     `denyExtensions: projectTrusted === true ? false : true`。`options` 是**必填参数**（不是可选带默认值）：
     这是一个安全开关，"调用方忘了传"不该有一个静默的安全默认值。语义上只有**肯定**的信任答案能打开
     扩展；`undefined` / `{}` / 非布尔一律取限制性方向（`true`）。模块仍然纯净（没有 fs / SDK /
     `ProjectTrustStore` import），信任是入参。
   - **决策源**：`createSubagentCeilingBox({ resolveProjectTrusted })`，闭包在 `lib/rpc-manager.ts` 里是
     `() => getProjectTrustStatus(cwd, agentDir).trusted`（`lib/project-trust.ts` 的既有 API，与
     `ProjectTrustBanner` 同一份 `ProjectTrustStore`）。**建盒子时读一次**：信任变化本来就会销毁该 cwd 的
     idle wrapper，逐回合读只会给 `before_agent_start` 加一次 fs 访问。
   - **fail-closed 两种形态**：没有 reader（盒子被别处建出来）= 未信任；reader 抛错 = 未信任 +
     `reason: "trust-unreadable"`（新增闭集短码，不含路径、不含消息）。两种都不会静默。
   - **可见性**：`box.snapshot()` / `get_state.subagentCeiling` / `subagent_capabilities.ceiling` 都多一个
     `denyExtensions: boolean`（wire 投影只认字面 `true`，老服务端不发 = 不声称关闭）；审计行只有在
     `true` 时多一栏 `denyExtensions`（排在 `truncatedTools` 之后、`piSubagents` 之前，`false` 不占 512 字节
     预算）。面板那句提示只在 `enforce + registered` 后面补「（项目未信任：扩展与 MCP 对子 agent 关闭）」——
     `dry-run` / `not-synced` / 不可用三态里没有任何注册可描述，说了就是拿字段冒充事实。
   - **行为不变**：默认 `dry-run` 仍然 0 次注册，这一条只让 dry-run 的日志行与快照能看出 `denyExtensions`。
   - 测试：`lib/subagent-ceiling-model.test.mjs`（trusted/untrusted/未答/非布尔）、
     `lib/subagent-ceiling-extension.test.mjs`（注册项的 `denyExtensions`、reader 抛错 → `true` +
     `trust-unreadable`、没接 reader 也 fail-closed、**只读一次**、dry-run 0 注册）、
     `lib/subagent-audit.test.mjs`（只有 `true` 占一栏 + 字段顺序）、
     `lib/subagent-control.test.mjs`（四种状态的文案）、`lib/subagent-wiring-guards.test.mjs`
     （`rpc-manager` 真的喂了 `getProjectTrustStatus(cwd, …)`；盒子自己不 import `project-trust`）。
3. **默认值落点** ✅ **已完成（2026-11-09，P2-4）**：`lib/annovibe-settings.ts` 多一个
   `subagentCeiling: "off" | "dry-run" | "enforce"`（默认 `dry-run`，写进 `annovibe-settings.json`），
   normalize 时做闭集校验：非法值 → `dry-run` + **一次** `console.warn`（绝不抛，绝不升级成 `enforce`）。
   解析顺序是 **`ANNOVIBE_SUBAGENT_CEILING` > settings > `dry-run`**
   （`resolveSubagentCeilingMode({ env, settings })`，两个入参都可注入；纯函数）；
   盒子在创建时读一次设置并把结果通过 `deps.mode` 交给运行时，所以 `lib/subagent-ceiling-runtime.ts`
   （及它的单测）不依赖开发机的真实设置文件。
   顺带修掉一处：`ANNOVIBE_SUBAGENT_CEILING=dry-run`（文档里的默认值**拼写完整**时）原来落进 unknown 分支
   → 告警 + **off**，正好是说反。`dry-run` 现在是被认识的取值。`dry-run` 作为可回退中间态保留一个版本。
   测试：`lib/subagent-ceiling-model.test.mjs`（env 优先 / settings 生效 / 非法值降级 / 两者都缺 / off 与
   enforce 透传）、`lib/annovibe-settings.test.mjs`（默认值落盘 / 三值往返 / 非法值降级 / 无关写入不丢值）、
   `lib/subagent-wiring-guards.test.mjs`（盒子真的调了解析器）。
4. **审计行 + 不依赖构建的契约测试** ✅ **已完成（2026-11-09，P2-4）**：`lib/subagent-ceiling-contract.test.mjs`
   在 `npm test` 里直接调用已安装 `pi-subagents` 的 `resolvePiLaunchToolPlan()`（入口按包的 `exports`
   解析 `pi-subagents/child-tool-plan`，退回 `bundle/child-tool-plan.js`），断言
   `capabilityAudit.effectiveTools === ["read"]`、`removedTools` 含 `bash`、`allowedTools: []` 会移除**全部**
   工具，并带一条**反向对照**（不传 ceiling → 工具全留、`capabilityAudit` 为 `undefined`）。
   这条是"不依赖 Next 构建"的契约：它是 ceiling 的唯一真实生效点，探针结论搬进门禁之前，
   一次上游重命名就能让子 agent 静默拿回 `bash` 而所有门禁全绿。pi-subagents 未安装时 **skip**（不 fail）。
5. **空 ceiling 的用户可见后果** ✅ **已完成（2026-11-09）**：父会话把工具全关时，
   pi-subagents 的 `requireReadTool` 会让某些 agent **启动失败**（而不是"子 agent 没工具"）。
   现在服务端快照多一个 `allowsRead`（**三态**：`true` / `false` / 缺字段=未知），
   `describeCeilingHint()` 在 `enforce + registered + allowsRead === false` 时追加
   「父会话未开 read：需要读取 skill 的子 agent 会启动失败」并升为 **warn** —— 在失败发生**之前**说。
   缺字段**不**当作 `false`（那会把"服务器没说"变成"子 agent 一定失败"）。原记录：
   *（2026-11-09 更新）* 行为已按上游真函数实测：`[]` + 无 skills → 正常启动（`tools: []`）；
   `[]` + `requireReadTool` → **抛** `Capability ceiling from annovibe excludes required tool 'read' …`。
   真正可达的形状是"父保留 `subagent` 但关掉 `read`"。代码注释、测试名与 `AGENTS.md` 已改成事实
   （v0.8.197）；**面板/报错里的提示仍未做**，所以本条继续记账。
6. **MCP 死角** ✅ **已核实不成立（2026-11-09，P2-5）**。原条目说"`mcp:` 选择器**不受**
   `allowedTools` 约束，只有 `denyExtensions` 能拦"，**实测是错的**。已安装的 `pi-subagents@0.84.0`
   (`src/runs/shared/child-tool-plan.js`) 用同一个 `allowedToolSet` 过滤 MCP 选择：
   `effectiveMcpSelections = resolvedMcpSelections.filter(s => !allowedToolSet || allowedToolSet.has(s.name)
   || isLegacyUnderscoreMcpToolAllowed(...))`，`effectiveMcpTools` 再并进 `effectiveToolAllowlist`。
   四组实测（`lib/subagent-ceiling-contract.test.mjs` 已作为门禁，pi-subagents 缺失时 skip）：
   - `allowedTools: ["read"]` + `mcp__demo__query` → `effectiveMcpTools: []`，`removedTools` 含
     `mcp__demo__query`（**子 agent 拿不到**）；
   - `allowedTools: ["read","mcp__demo__query"]` → 保留；
   - 无 ceiling → 保留、无 `capabilityAudit`（反向对照）；
   - `denyExtensions: true` → 清空 + `extensionsDenied: true` / `removedExtensionCount: 3`
     （1 个 tool-path 扩展 + `extensions[]` + `subagentOnlyExtensions[]`）。
   真正超出 `allowedTools` 能力的是**另一条机制**：子 agent 的**环境扩展**（例如 MCP adapter）可以自己
   注册 MCP server —— 那不是选择器过滤的漏洞，正是第 2 条 `denyExtensions` 存在的理由。
   唯一残留是一个上游过宽分支（实测，未进门禁）：`isLegacyUnderscoreMcpToolAllowed` 是 #1685 之前的
   下划线拼写兼容 —— `allowedTools: ["demo_server_query"]` 会放行 `demo-server_query`。它不是逃生口
   （那个下划线名字必须**已经**在 ceiling 里），且有 `resolvedMcpNames.has(...)` 去歧义守卫；但它是
   一次"名字不同、服务器也不同"的过准。`mcp__*`（pi 内置 MCP）路径上这个别名根本不会触发
   （`builtinMcp` 时 `legacyMcpNameCounts` 是空 Map）。要不要关掉它属于上游行为，不在本仓库改。
7. **文档**：`AGENTS.md` 补机制/默认值/`0.83.1` 版本门槛/`jiti` 不能用 `new Function` 这两条。
   ✅ 已完成（2026-11-08，AGENTS.md「The capability ceiling is dry-run, and its audit line is one line」）。
8. **会话 meta 落审计行** ✅ **已完成（2026-11-08）**：一行 launch 决策落 `~/.pi/agent/subagent-audit.jsonl`
   （`lib/subagent-audit.ts`：`action` / `agent` / `taskCount` / `decision` / `policy` / `allowedTools` ≤40 /
   可选 `piSubagents`），**绝不记 payload**（只读 `args` 的键名与长度）；单行 ≤512 字节，超过 1 MiB 写一行
   `detail:"audit_disabled"` 后停写。写点：`rpc-manager` 的 `tool_execution_start`（`setImmediate` 延迟，
   热路径不碰磁盘），`ANNOVIBE_SUBAGENT_CEILING=off` 时连构建都不做。
   注意：这条**不是**真正剩下的 `removedTools` 字段——那个仍只能从子会话的 `status.json` 读。

**触发条件**：任何人想把 `ANNOVIBE_SUBAGENT_CEILING` 默认改成 `enforce`；或 `pi-subagents` 升级到
`< 0.83.1` 的旧版本（此时 ceiling 只拦前台 launch）。

**验收：8 条全部关闭（0.8.200）**。第 6 条是**核实后不成立**——`mcp:` 选择器确实被 `allowedTools`
过滤（用已安装的 `resolvePiLaunchToolPlan()` 四组实测，落在 `lib/subagent-ceiling-contract.test.mjs`），
不是"实现了"；第 5 条用 `allowsRead` **三态** + `describeCeilingHint()` 的 warn 文案在**失败之前**说清
（缺字段不当作 `false`，否则"服务器没说"会变成"子 agent 一定失败"）。
切默认到 `enforce` 现在是一个**策略决定**，不再缺前置。

**出处**：2026-11-07 P2-2 实现报告 §6 与探针 E 组（jiti 里 `new Function("return import(...)")` 直接抛
`A dynamic import callback was not specified.`，导致**静默 fail-open**——子 agent 照旧拿到 bash）。


## 24. ~~把 ceiling 切到 `enforce` 之前：预设里缺协作工具~~ ✅ 已解决（0.8.201）

**现状**：`docs/plans/2026-11-09-enforce-impact-assessment.md` 实测：本机 31 个真实子会话里
**5 个（16%）会失去它们实际用过的工具**——`contact_supervisor`（2 个用过）与 `watchdog_diff`（3 个）。
两者都是 pi-subagents 注册的**扩展工具**，都没出现在 `lib/tool-presets.ts` 的任何预设里，
而 ceiling 按"父的 active tools"构造。Annovibe 下 `PRESET_AGENT = 7 个 builtin + subagent`，
所以 enforce 会把它们从子 agent 手里拿走——**不报错，静默少一个能力**。
（用 `resolvePiLaunchToolPlan()` 复算过：`removedTools: contact_supervisor, watchdog_diff`。）

**触发条件**：任何人把 `ANNOVIBE_SUBAGENT_CEILING` 或 settings 的 `subagentCeiling` 改成 `enforce`。

**验收**：
1. `PRESET_AGENT` 补上子 agent 合法需要的协作工具（至少 `contact_supervisor`；
   `watchdog_diff` 要先确认它是否只对 watchdog 类 agent 有意义），并有一个断言钉住"预设覆盖协作工具"；
2. 或 ceiling 的构造改成"父 active ∪ pi-subagents 注册的协作工具"，并在审计行里能看出差别；
3. 切之前先有一批真实 `subagent-audit.jsonl` 数据，能看到 `allowedTools` 覆盖了子会话实际用到的工具。

**出处**：2026-11-09 影响评估（`docs/plans/2026-11-09-enforce-impact-assessment.md`），
数据源为本机 31 个真实子会话的 toolCall 统计 + 已安装 `pi-subagents@0.84.0` 的
`resolvePiLaunchToolPlan()`。


### 24.1 验收记录（0.8.201）

**改的是 ceiling 的构造，不是预设。** `buildSubagentCeiling()` 现在分两支：
父的 loadout 里有 `subagent` → `allowedTools` = 父的工具 ∪ `SUBAGENT_CHILD_COORDINATION_TOOLS`
（`contact_supervisor` / `intercom` / `bg_wait` / `structured_output` / `watchdog_diff`）；
没有 `subagent` → 与之前完全一致。**`[]` 仍然是 `[]`**（"父没有工具"是断言，不是缺席）。

**为什么不动预设**：把 `contact_supervisor` 加进 `PRESET_AGENT` 会给**父**一个它不需要的工具；
而 ceiling 是**许可清单**，许可子 agent 的上行通道不需要父自己持有它。语义正确 -> 改动更小 -> 影响面更窄。

**复测**（同一个脚本、同一批 31 个子会话）：`children that would lose at least one tool: 0/31`
（修前 5/31）。测试：`lib/subagent-ceiling-model.test.mjs` 的两条新用例（能委派 / 不能委派 / 空 loadout）。

---

## 25. models.json 的跨进程写者互斥

**现状（0.8.202 收窄过一次）**：`PUT /api/models-config` 的管线是
`lib/models-config-write.ts` 的**一个同步函数**（`writeModelsConfigSync()`），所以**同进程内**
的并发已经不存在竞态：路由唯一的 `await` 是 `req.json()`，之后「读盘 → 比对 revision → merge →
写盘」一口气跑完。两个标签页各自 GET 到同一个 revision 再先后保存时，第二个读到的是第一个落盘后的
字节 → `409 MODELS_CONFIG_CONFLICT`，不会静默覆盖。这条由
`lib/models-config-write.test.mjs` 的「two saves from the same base revision」直接钉住。

**仍未堵住的是跨进程**：两个 `next start` / 一个 dev server + 一个生产实例共享同一个
`~/.pi/agent` 时，两侧的临界区可以真正并行 —— 双方都通过 revision 比对，后 `rename` 的胜出
（文件本身不会损坏：临时文件 + rename 是原子的；丢的是一次编辑）。

> **对 §15 与 2026-11-10 审稿的一处修正（记录当时的判断，避免后来者照着错的推论证）**：
> §15 的「接受风险」只说了 compare 与 rename 之间的毫秒窗口，这是准的；但那轮审稿里我另外写过
> 「两个标签页都带同一个合法 revision → 双方都通过 → 后写的静默覆盖」，**这句是错的**（前提是
> 两侧的 read 都发生在两个 write 之前，而同进程内不可能）。真实的 lost update 需要**两个进程**。

**触发条件（什么时候做）**：①同一台机器上出现第二个进程写同一个 agentDir（dev + 生产并存、
两台 annovibe 共用挂载卷）；②收到过一次「我的保存被别处的保存悄悄吃掉」的真实反馈；
③IM 网关或其他 sidecar 开始写 models.json。

**方案**（照 deepseek-harness `packages/util/atomic-write` 的形状，不抄代码）：写盘前用 `wx`
创建 `<models.json>.lock`，把「读盘 → 比对 revision → merge → 写盘」整段放进锁内；锁内记录
`pid`，持有者进程已消失（信号探活）时接管；`EPERM`/`EEXIST` 有界重试后放弃并回滚。

**验收**：

- `lib/models-config-write.test.mjs` 新增「锁被别人持有时写入等待并最终成功」「持锁进程消失后
  接管」「进程崩溃留下的锁不会永久阻塞」三条（用子进程或注入的假 pid）；
- `npm run test:api` 新增一条：并发两个 PUT（同一 revision）→ 一个 200、一个 409，磁盘字节等于
  200 那一侧的结果；
- 崩溃路径：`kill -9` 一个持锁进程后，下一次 PUT 仍能成功（残留 `.lock` 被接管）；
- 回退：删掉锁的调用即恢复 0.8.202 的行为，其余断言不变。

**出处**：2026-11-10 的 models.json 损坏面审稿（与 §10/§13/§15 同一片代码）；对照
`pi-web/lib/models-config-store.ts`（只有读闸门，没有锁）与
`deepseek-harness/packages/boot/config-editor`（`withFileLock` + 写后 reconcile 失败回滚）。

---

## 26. 保存 models.json 会丢掉手写的注释与格式

**现状（0.8.202，刻意接受）**：读盘口径已与 pi 一致（BOM / `//` 注释 / 尾逗号都能读，
`lib/models-config-json.ts`），但写回是 `JSON.stringify(..., 2)`，所以**保存一次之后**注释、
尾逗号、键顺序、自定义缩进都没了。pi 不需要它们（它的加载器会把它们去掉），但手写文件的人在意。

补偿是**明说**而不是装作没发生：`GET /api/models-config` 在文件含注释/尾逗号时回一个
`configNotice`（UI-only 键，见 `UI_ONLY_KEYS`），编辑器在顶部显示一行
「保存时会写回标准 JSON，这些会被去掉」。保留注释需要 JSONC 往返编辑器（注释挂在节点上而不是
文件里），成本与收益不成比例 —— deepseek-harness 之所以能保留，是因为它的配置是 YAML 并且用
`yaml` 的 document API 原地改，不是整份重新序列化。

**触发条件**：第一次收到「我的注释没了」的反馈，且当事人表示重排 diff 带来了实际麻烦。

**方案（若触发）**：不改序列化器；在写盘前把注释/格式落一份 `<models.json>.bak`
（一次性，覆盖写，保留上一次），或者给「只读打开」加一个分支：文件含注释时按钮变成
「以标准 JSON 保存（注释会丢）」的二次确认。

**验收**：`configNotice` 的浏览器断言（`npm run smoke:ui`）仍在；新增一条
`test:api` 断言 `.bak` 的内容等于保存前的原始字节（若走备份方案）。

**出处**：同上；`docs/tech-debt.md` §10 的「抄结构不要抄代码」同一条方法论。

## 27. ~~`prompt-admission` 探针自 pi 1.4 起永久挂起~~ ✅ 已修复（0.8.214）

**现状**：`app/api/smoke/prompt-admission/route.ts` 用一个假会话驱动 `send({type:"prompt"})`，
断言"第一次不 busy / 第二次 busy / runId 递增"。它的假 `prompt()` 只返回一个由外部 resolve 的 Promise。
但 pi 1.4 起 `send({type:"prompt"})` **要等 SDK 调用 `options.preflightResult()` 才返回 `{runId}`**
（`lib/rpc-manager.ts:866-912`）——假会话不调它，于是路由永不响应。
实测（2026-11-11，克隆里 `ANNOVIBE_ENABLE_SMOKE=1`）：`curl -m 10` → `http=000 time=10.002s`，无 body。

**触发条件**：任何人跑 `app/api/smoke/prompt-admission`（含 `scripts/smoke_prompt_admission.py`）。
两者都**不在 CI 里**（`.github/workflows` 无引用），所以它是"静默坏了半年"的形态。

**已修（0.8.214）**，四条一起做：
1. 假 `prompt` 调用 `options.preflightResult?.("started")`（与 pi 的 `(disposition) => void` 同签名）；
2. 场景包进 `Promise.race` + 5 s 上限，超时返回 500 `{passed:false, error:"timeout"}` ——
   **实测 5 s < `rawRequest` 的 15 s**，所以回归会变成一条 FAIL 而不是挂住的脚本；
3. 超时后 `scenario()` 仍在跑：每个 `await wrapper.send()` 前 `assertAlive()`，
   否则会给已销毁的 wrapper 重装 idle 计时器（`send()` 第一行就是 `resetIdleTimer()`）；
4. 接进 `npm run test:api`（`15aa`，同时断言 `elapsedMs < 5000`），并把 `ANNOVIBE_ENABLE_SMOKE=1`
   加到那个一次性服务器上 —— 没有这一步，路由在 `test:api` 环境里本来只回 404，
   这正是它"静默坏了半年"的第二层原因。

**这条检查证明的边界要说清楚**：假会话**自己**调 `preflightResult()`，所以 `15aa` 覆盖的是
「探针不再挂」+「wrapper 的 admission 语义没变（第二个 prompt 仍 busy、runId 递增）」，
**不**覆盖「pi 1.4 真的会回调 preflightResult」—— 后者由真实 prompt 路径与
`lib/rpc-manager.ts` 的「prompt 自己 resolve 也算接受」兜底负责。

**出处**：`docs/plans/2026-11-10-automation-design-v2.md` §5.5 / §12.0 的 C0-2 实测。
它同时是定时任务那包的直接教训：**假会话必须调用 `preflightResult()`**，否则 `waitForRunSettled` 的单测也会挂。

## 28. ~~`tools: "full"` 复用旧会话时继承只读 loadout~~ ✅ 已修复（0.8.212）

**现状（已修复，0.8.212）**：旧实现在这里返回 `null` 表示"不传 `toolNames`，沿用项目 preset"。
但会话第一次是用 `read-only` 建的时候，`startRpcSession()` 会从 session meta 继承上一次的 loadout，
于是后续 `full` 运行**仍然只有只读工具**。方向是 fail-closed（安全），但不是用户直觉 ——
他把任务改成 `full` 之后，任务依旧不能写盘，而且状态里没有任何提示。

**修法（两个函数，两条断言）**：

- `lib/automation-decisions.ts` 的 `resolveTaskToolNames(task, { projectTrusted })` 是这条规则的**唯一**
  出处（纯函数）：`read-only` → `read/grep/find/ls`；`full` + 已信任 → `getToolNamesForPreset("full")`
  （`PRESET_FULL`，**显式**给出）；`full` + 未信任 → 只读 + `downgraded: true`（不阻断，只留痕）。
- `lib/automation-runner.ts` 的 `executeRun()` **无论新建还是复用**会话，拿到 wrapper 后都
  `send({ type: "set_tools", toolNames })`。这样 `full` 才真的放宽（不再依赖“继承”），
  `read-only` 也真的收窄（复用来的旧 loadout 会被覆盖）。`set_tools` 是 idle-gated 的，而这一轮
  由 runner 独占（prompt 还没发），所以不会撞 `SESSION_BUSY`。

**触发条件**：同一任务先用 `read-only` 跑过一次，之后被改成 `full` 且项目已信任。
（C4 的 `PATCH /api/automations/[id]` 开始接受 `tools` 变更，这条路径现在真的可达。）

**验收（已满足）**：上面这条断言 —— `lib/automation-routes.test.mjs` 的第六条
（`resolveTaskToolNames: full needs trust (else read-only + downgraded), and names PRESET_FULL explicitly`）：
`full` + 已信任返回的数组**就是** `PRESET_FULL` 且包含 `write`，`full` + 未信任/非布尔 `true` 一律
回只读四件套 + `downgraded: true`；`test.mjs` 的第四条另钉住 `applyTaskPatch` 的 `tools` 落地。
真机侧的同一条验收（先 read-only 跑一次、改 full 再跑一次，第二次的 `get_state.activeTools`
必须包含 `write`）就是设计 §11 的手动验收第 4 项（写进 `docs/manual-verify-checklist.md` 的定时任务
那一节仍待做；本包不改那份清单）。

**已修（0.8.212）**：`resolveTaskToolNames(task, { projectTrusted })` 成为唯一判定，
runner 拿到 wrapper 后**无论新建还是复用**都 `send({ type: "set_tools", toolNames })` —— 
`full` 用 `getToolNamesForPreset("full")`（`PRESET_FULL`），`read-only` 用四件套，未信任则降级并留痕。
验收落在 `lib/automation-routes.test.mjs`（两条：`read-only` → 四件套；`full`±信任 → 放宽/降级）。

**顺带发现（不是缺陷，但别指望用它验收）**：`set_tools` 分支里的
`updateSessionMeta(..., { lastToolNames })` 对**任务会话是空操作** —— `updateSessionMeta()` 在
`getSessionMeta()` 没有记录时直接 return，而 `createSession()` 不写 meta 记录。
所以任务会话的 loadout 只在审计行里有痕迹（`tools: "read-only" | "full"`，记的是**意图**）。
要用"实际 loadout"来验证，只能靠 `get_state` 之外的路径 —— 别去读 `session-meta/`。

**出处**：`docs/plans/2026-11-10-automation-design-v2.md` §5.7；C3 真机验证时的实测观察。

## 29. ~~"Off" preset 仍暴露能力工具~~ ✅ 已修复（0.8.218）

**现状**：`ToolPanel` 把 `preset: "none"` 描述成「无工具，纯聊天」，但
`mergePresetAndMemoryTools("none", memoryTools, { automation: true })` 会返回
`["retain","recall","reflect","automation_create"]`（memory 工具**在这次改动之前**就已经如此）。
于是"关掉全部工具"的会话里，模型仍然能写项目记忆、能提出一条将来会被无人值守执行的任务。

**触发条件**：任何用户把工具预设切到 Off 之后与模型对话。

**已修（0.8.218）**，选的是 ②：**改文案，不改行为**。理由 —— 记忆工具在 Off 下的可用性是**既有行为**
（把它收走等于"用户什么都没做、功能没了"，正是 `PRESET_FULL` 那个坑的同款），而 `automation_create`
的产物恒为 `paused`（要人点一下才跑），不属于"动手"。

**这条条目本身一开始就写错了归属**：它引用的「无工具，纯聊天」是 `components/ChatInput.tsx` 的
`TOOL_PRESET_DESC.off`（composer 下拉那一行），**不是** `ToolPanel` 的文案。主控第一次把
`ToolPanel.tsx` 改了 —— 那是个**没有渲染点**的组件（见 §31），改了个寂寞；审核子 agent 把这层揭出来了。
所以真正的修复落在 `ChatInput.tsx`：`off: "无内置工具（记忆与任务提案仍可用）"`
（另加 `— the agent cannot touch files or run commands` 那句改在死组件里，只作为将来复用的样板）。

**验收（已落地）**：
- `lib/tool-presets.test.mjs` 第 5 条：`mergePresetAndMemoryTools("none", memory, {automation:true})`
  保留记忆与提案、且 `getToolNamesForPreset("none") === []`（钉源头，不用硬编码名字表）。
  突变验证过：把"Off 时不并入能力工具"或把工具塞进 `PRESET_NONE`，两个方向都会红。
- `lib/tool-presets.test.mjs` 第 6 条：**静态**读 `components/ChatInput.tsx` 的
  `TOOL_PRESET_DESC.off`，断言它不含「无工具」「纯聊天」且含「内置」。这条治的是"文案退回去" ——
  它今天在 Off 档是假的。突变验证过：改回旧文案两条否定断言都红。
  （注意正则要錨在 `TOOL_PRESET_DESC` 块上：`TOOL_PRESET_MAP` 里也有一个 `off:` 键，
  錨错位置会读到 `"none"` 然后因为别的原因变绿。）

**出处**：`docs/plans/2026-11-11-automation-create-tool.md` 的审核记录（审核子 agent 指出，
它同时确认这不是本次新增的类别）。

## 30. ~~`normalizeTask` 的 `state` 兜底是 `active`（fail-open）~~ ✅ 已修复（0.8.217）

**现状**：`lib/automation-store.ts` 的 `normalizeTask()` 在 `state` 缺失或非法时兜底成 `"active"`。
手写 JSON 里一个拼错的 `state`（或将来任何让该字段写歪的改动）会让任务变成**可无人值守运行**的，
而不是"不跑"。这条兜底就在模型第一条可写路径的旁边。

**触发条件**：`automations.json` 里某条任务的 `state` 字段缺失/拼错/被新版本改名。

**验收**：兜底改成 `"paused"`（fail-closed），并补一条断言："`state` 缺失的任务读出来是 `paused`
且 `selectDueTasks()` 不会选中它"。注意这条会改变既有行为，发版说明里要写一行
（"状态字段坏掉的任务现在会停下来等人看，而不是继续跑"）。

**已修（0.8.217）**：兜底改成 `"paused"`，并在**真的改写**时打一条 warn（每任务一次，`readAutomationStore()`
每 15 秒跑一回，刷屏等于没警告；上限 50 条）。断言写在 `lib/automation-store.test.mjs`：
「缺 `state`」「`state: "Active"`（大小写错）」读成 `paused`，显式 `active` 不动，
且 `selectDueTasks()` 只选中显式的那一条 —— 后半不是前半的复述，它单独钉住"§30 的症状是**跑了起来**"。
真机验证：同一个 `nextRunAt`（10 分钟前）下种三条任务，25 秒后 `t-missing` / `t-corrupt` 仍是
`paused` 且 `lastStatus` 为空，`t-active` 结算成 `ok`（那一次还顺带跑通了完整成功路径：
`recentRuns[0] = {status:"ok", durationMs:22267}`，审计行一行、无 prompt）。

**顺带发现两条轻微 fail-open（未改，方向都是"削弱安全网"而不是"放开执行面"）**：
- `consecutiveFailures` 兜底 `0` ⇒ 一个坏掉的计数器把"连续 10 次失败自动 disabled"归零重算，
  让一个一直在失败的任务多跑最多 10 轮。要改就得先定"计数器坏了怎么办"，那是语义变更。
- `createdBy` 兜底 `"hand"` ⇒ 逃掉「每会话 ≤3 / 全局 ≤20」的工具创建配额。
  它由工具自己写，只有手写坏值才命中。

**出处**：`docs/plans/2026-11-11-automation-create-tool.md` 的审核记录。

## 31. ~~`components/ToolPanel.tsx` 没有渲染点（死代码）~~ ✅ 已修复（0.8.219）

**现状**：`ToolPanel` 导出组件、`hooks/useAgentSession.ts` **只**从它 import 一个类型
（`import type { ToolEntry }`），全仓库没有任何 `<ToolPanel`/`ToolPanel(` 调用。活的工具预设下拉在
`components/ChatInput.tsx`。它造成的实际伤害不是"多一个文件"，而是**把人引到错的地方**：
`docs/tech-debt.md` §29 一开始就把文案归属记成它，主控也照它改了一次（改了个寂寞）。

**触发条件**：任何人（人或多 agent）按 §29 那类"UI 文案与行为不一致"的线索去找，就会被它带偏。

**验收**：要么删掉组件并把 `ToolEntry` 类型搬到 `lib/`（`hooks/useAgentSession.ts:73` 只借类型），
要么在文件头写明"未挂载"。**不做**的是第三种：留着它同时又让文档引用它。

**出处**：`docs/tech-debt.md` §29 的审核记录（2026-11-11）。

**已修（0.8.219）**，选的是「删掉组件」这一支：

- `components/ToolPanel.tsx` **整个文件删除**（组件、`getPresetFromTools()` 的转发、`PRESET_*` 的
  转发导出一起走）。全仓库从来没有渲染点，`getPresetFromTools()` 也只是它自己的内部调用，
  删掉不改变任何行为。
- `ToolEntry` 类型搬到 `lib/tool-presets.ts` —— 它本来就是"工具预设"这个概念的一部分，和
  `ToolPreset` / `ToolEntryLike` 同处最自然；`hooks/useAgentSession.ts` 的
  `sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" })` 改为从同一模块 import（并合并进
  已有的那条 `@/lib/tool-presets` import，不留两条）。
- **`ToolEntryLike` 保留**，写成 `Pick<ToolEntry, "name" | "active">`。它没有被类型搬移顺手吞掉，
  因为 `getPresetFromToolEntries()` / `getMemoryToolSelectionFromEntries()` 只读这两个字段，
  而 `get_tools` 之外的调用方（按名字表构造的假数据、测试夹具）不必编一个 `description`。
  反过来也**不要**把它并进 `ToolEntry`：那会让"少一个字段"从类型错误变成"多写一个死字段"。

## 32. ~~`components/ProjectContext.tsx` 没有渲染点（死代码）~~ ✅ 已修复（0.8.220）

**现状**：与 §31 同型 —— 组件存在但没有 `<ProjectContext` 调用点，也没有被测试引用。
§31 收尾时由审核子 agent 顺手扫出来（扫描口径：`components/*.tsx` 里既无渲染点、也无测试引用的）。

**触发条件**：任何人顺着"项目上下文"这个线索去找实现，或又要把 UI 文案/行为对齐时，
会像 §31 那次一样改到一个不会渲染的文件上。

**验收**：先确认它是否还有**类型**层面的消费者（§31 的 `ToolEntry` 就是这种情形）——
有就把类型搬到 `lib/`，然后把文件删掉；没有就直接删。**不要**只是加一句"未挂载"注释了事：
§31 的教训是"留着它又让文档引用它"才是最贵的那种。

**出处**：`docs/tech-debt.md` §31 的审核记录（2026-11-11）。

**已修（0.8.220）**，走的是「确认没有类型消费者 → 直接删」这一支（与 §31 不同）。
**删除前的事实（审核补记，别只靠 `git show` 反推）**：
- 它原本在侧栏渲染一个可折叠的 **Context** 区块：Global 段的 `SOUL.md` / `HARNESS.md`、
  Project 段的 `AGENTS.md` / `MEMORY.md`，各带存在标记与文件大小，可点开。
- 它访问过**三条**接口（不是一条）：`GET /api/soul`、`GET /api/harness`、
  `GET /api/files/<cwd>/{AGENTS,harness…}.md?type=read`。**三条路由都没变成孤儿**
  （前两条今天的消费者是 `components/GlobalFileEditor.tsx`，第三条是一堆）。
- 但 `AGENTS.md` / `MEMORY.md` 今天有入口（cwd 就是文件根，FileExplorer 能开），
  **`SOUL.md` / `HARNESS.md` 没有**：`~/.pi/agent` 不在任何文件根里（`lib/file-access.ts`），
  唯一那条 `__soul__` 伪路径页签**没有生产者**（`GlobalFileEditor` 因此也不可达）。
  也就是说这次删除连同"一个从未接上的功能"一起关掉了门 —— 它**没有**改任何线上行为
  （组件从来没挂载），但"SOUL/HARNESS 在 UI 里没有入口"这件事，从今天起只能从这条记录知道。
- （原稿还写过"`tsconfig.tsbuildinfo` 里留了旧路径记录"；审核实测该文件里 `ProjectContext` 命中为 **0**，
  且它本就在 `.gitignore` 里。这句已删。另外原稿写"唯一 `GET /api/soul`"也是错的，已按上面三条更正。）

- `components/ProjectContext.tsx` **整个文件删除**（252 行）。它只 `export function ProjectContext(...)`，
  文件内 `Props` / `ContextFile` 都是**未导出**的本地接口 —— §31 那种「`hooks/useAgentSession.ts`
  只借一个类型」的消费者在这里不存在，所以没有要搬去 `lib/` 的东西。删掉不改变任何行为。
- 删除前做了三项核对，范围逐级放大，全部零命中（或只命中自身）：
  1. **代码层**：`grep -rn "ProjectContext" --include=*.ts --include=*.tsx --include=*.mjs .`（排除 `node_modules`）
     —— 只命中 `components/ProjectContext.tsx:26` 自己的定义行，无渲染点、无 `import`、无测试引用。
  2. **导出层**：`grep -n "^export" components/ProjectContext.tsx` —— 只有一行 `export function`，
     没有 `export interface` / `export type`（这一项是 §31 之后新增的核对，专门用来判断「有没有类型要搬」）。
  3. **全仓库层**：`grep -rn "ProjectContext" . --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.next`
     —— 除自身外只剩**文档与历史叙述**（`CHANGELOG.md`、`docs/NEXT-SESSION-HANDOFF.md`、
     `docs/plans/2026-10-29-*`）以及被 `.gitignore` 忽略的 `tsconfig.tsbuildinfo`（增量编译缓存里的一条旧路径记录，
     不是消费者，下一次 `tsc` 会自行丢掉）。历史文档保留原文：它们是「当时发生过什么」的记录，
     改掉反而会让审计链断掉。
- `AGENTS.md` 的文件地图里从来没有 `ProjectContext.tsx` 这一行（§31 的 `ToolPanel.tsx` 也没有），
  所以本次不动 `AGENTS.md`。
- 一个**不在**本工作包范围内、但很容易被顺手破坏的事实：这个组件唯一会访问的接口是 `GET /api/soul`，
  而该路由仍被 `components/GlobalFileEditor.tsx` 使用（`"__soul__"` → `/api/soul`），
  **不要**因为组件没了就去删路由。

## 33. ~~`lib/im/` 里三个文件是死代码（400 行）~~ ✅ 已修复（0.8.221）

**现状**：`lib/im/wecom.ts`（342 行）、`lib/im/reply-clean.ts`（25 行）、`lib/im/cancel-commands.ts`（33 行）
**零消费者**：指向它们的 import / `require` / `export … from` 是 0 条；从 77 个 route、8 个页面、
`instrumentation.ts`、`proxy.ts`、`bin/`、`scripts/`、135 个测试做可达性搜索都到不了；
构建产物 `.next/` 里搜不到它们的独有符号（`extractWeComInboundMessage` 等），而发布物只含 `.next`
（`package.json` 的 `files` 不含任何源码 `.ts`），所以**仓库外也不可能有消费者**。

它们不是"被删掉的功能"，是**被复制走的实现**：真正在跑的是 `bin/annovibe-im-gateway.js`（纯 JS），
`collapseBlankLines` / 命令词表 / 取消回复文案在那边各有一份内联副本。

**触发条件**：任何人改 IM 相关逻辑时按名字找到 `lib/im/*.ts`，改到一个不参与运行的文件上
（与 §31/§32 同型，只是这次是 `lib/`）。三份 2026-10-29 的复审文档已把它们列为"删除 TS 副本；
gateway 保留"。

**验收**：删掉这三个文件（`bin/` 与 `ws` 依赖不动），并在同一次提交里确认
`npm test` / `tsc` / `lint` 全绿、`grep -rn "im/wecom\|reply-clean\|cancel-commands"` 无代码命中。
**不要**顺手删 `bin/annovibe-im-gateway.js` —— 那才是活的实现。

**出处**：2026-11-11 审核 B 的全仓库扫描（`docs/tech-debt.md` §32 的收尾）。

**审核补充（0.8.221）**：
- **`lib/im/` 自己也有符号级多余导出**（与 `components/` 那批同型，**不是**本包造成的、也没删）：
  `config.ts` 的 `clearProjectImSecrets` / `writeGatewayState` / `toPublicImConfig` / `toGatewayImProject`、
  `session.ts` 的 `readProjectImModelInfo`、`system-prompt.ts` 的 `IM_CHANNEL_SYSTEM_PROMPT`、
  `turn.ts` 的 `IM_TURN_TIMEOUT_MS`、`gateway-status.ts` 的 `ImGatewayStatusTone`，以及若干只在本文件内
  出现的导出类型。下次扫描会把它们"重新发现"一遍，所以先记在这里。
- **`bin/annovibe-im-gateway.js` 是活的**：`bin/pi-web.js` 在 `annovibe start` 时 spawn 它，
  另有 `annovibe im-gateway` 入口；被删的每个函数在它里面都有等价内联实现（`cleanImReplyText` / 命令词表 /
  取消文案 / WeCom 帧解析 / 300ms 节流推送）。**不要删它**，`ws` 依赖也因为它而必须保留。
- **顺带发现一处既有的语义漂移**（与本次删除无关）：`chat_id` 的空白处理两边不同 ——
  被删的 TS 版会 trim 并排除空白串，gateway 直接取字符串，所以空白 `chat_id` 在 gateway 里是真值、
  会被当群聊处理。两份实现已经只剩一份，但这条 drift 曾经存在过，记一笔防后人"照 TS 版恢复"。

**同一批扫描里"文件活着但符号多余"的候选**（不阻塞，留给组件 owner 判断，**不要**当成死代码直接删）：
`components/ThinkingPanel.tsx` 的 `export const ThinkingPanel = Thinking`、
`components/ToolCallPanel.tsx` 的 `ToolCallPanel = ToolCall`、
`components/ToolCallContent.tsx` 的 `ToolCallExpandedContent`（全仓库 0 次提及）、
以及 `MessageShell` / `ProcessIcon` / `ThinkingTrigger` 这三个"只在定义文件内部用"的导出。
另有几条**有 handler 但仓库内零调用方**的路由（`/api/default-cwd`、`/api/plot-kernels/{status,stop}`、
`/api/sessions/new` 的 410 墓碑），删之前需要确认对外 API 合同 —— 那是产品决定，不是死代码判定。

**已修（0.8.221）**：三个文件**整个删除**，共 **400** 行 ——
`lib/im/wecom.ts`（342）、`lib/im/reply-clean.ts`（25）、`lib/im/cancel-commands.ts`（33）。
它们没有任何 `export interface` / `export type` 的借用者（§31 那种「只借一个类型」的情形在这里不存在），
所以没有要先搬去 `lib/` 的东西；删掉不改变任何行为。

- **`bin/annovibe-im-gateway.js` 是活的实现，不要删。** 这一条最容易误伤：真正在跑的 IM 网关就是那个文件，
  `collapseBlankLines` / 命令词表 / 取消回复文案在那边各有**内联副本**，跟被删的三个 `.ts` 是两份代码、
  不是一份被引用一份被运行。`package.json` 的 `dependencies` 里的 `ws` 也是它在用。本次只删 `.ts` 副本，
  gateway 与 `ws` 依赖都没动。
- 删除前的核对口径（四条，全部零命中）：
  1. **代码层**：`grep -rn "im/wecom\|reply-clean\|cancel-commands" --include=*.ts --include=*.tsx --include=*.mjs --include=*.js .`
     —— 指向它们的 `import` / `require` / `export … from` 是 **0** 条（`bin/annovibe-im-gateway.js`
     自己 `require("ws")` 等，从不 import 这三个文件；`lib/im/` 其余 9 个文件也不引用它们）。
  2. **可达性层**：从 77 个 route、8 个页面、`proxy.ts`、`instrumentation.ts`、`bin/`、`scripts/`、
     134 个测试做一次全仓库可达性扫描 —— 到不了这三个文件。
  3. **构建产物层**：`.next/` 里搜不到它们的独有符号（`extractWeComInboundMessage` 等），
     所以「跑了构建才会用上」这一支也被排除。
  4. **发布物层**：`package.json` 的 `files` 白名单不发布任何源码 `.ts`，所以仓库外也没有调用面。
- 上面那段「符号级候选」（多余的别名导出、有 handler 但零调用方的路由）**不在本包范围内，原文保留**：
  那些是「文件活着但符号多余」与「对外 API 合同待产品决定」，判定口径和死代码不是一回事。
- 本次不动 `AGENTS.md`：它的文件地图里没有 `lib/im/*` 这一级条目。

## 34. ~~`@types/ws` 是孤儿 devDependency~~ ✅ 已修复（0.8.222）

**现状**：`package.json` 的 `devDependencies` 里有 `@types/ws`，但仓库内**已经没有 TypeScript 文件
引用 `ws`** —— 唯一的消费者是 §33 删掉的 `lib/im/wecom.ts`（`import WebSocket from "ws"`）。
真正用 `ws` 的是 `bin/annovibe-im-gateway.js`（纯 JS，`require("ws")`），它不参与类型检查
（`tsconfig.json` 的 include 只有 `**/*.ts|tsx` + `next-env.d.ts` + `next.config.mjs`）。

**触发条件**：`npm audit` / 依赖体积复核 / 有人再问"这个 @types 是谁在用"。

**验收**：删掉 `@types/ws`（`package.json` + `package-lock.json`）后 `tsc --noEmit` / `npm test` /
`npm run build` 三绿。**不要**顺手删运行时依赖 `ws` —— `bin/annovibe-im-gateway.js` 与
`scripts/check-npm-pack.mjs` 的 `ALLOWED_RUNTIME_DEPENDENCIES` 都依赖它。

**出处**：`docs/tech-debt.md` §33 的审核记录（2026-11-11）。

## 35. ~~`SkillsConfig` 的 `saveError` 是裸字符串，迟到响应会挂到新选中项上~~ ✅ 已修复（0.8.222）

**现状**：`components/SkillsConfig.tsx` 的 `saveError` 只存一句话，没有记它属于哪个技能。
`toggle()` 的 PATCH 在飞行中时切到另一个技能：`[selected]` 的 effect 已经清过一次，随后旧请求的
`setSaveError(d.error)` 落在**新选中项**的详情头上，而不会再有 `selected` 变化来清它 —— 读者会以为
当前这个 SKILL.md 有 frontmatter 形状问题（409 的两句话都是"这个文件哪里不对"）。另有绘制时序问题：
`useEffect` 在绘制之后跑，切过去的第一帧仍显示上一个技能的红字。

**触发条件**：技能列表里连续切换选中项，且上一项有一个 PATCH 在飞行（本地 npx 慢、或网络抖动）。
单技能、无并发的正常使用不会出现。

**验收**：`saveError` 存 `{ filePath, message }`，渲染时只在 `filePath === selected` 时显示；
`SkillDetail` 的 prop 随之改成该形状。手验：点开技能 A 的开关（请求未回）→ 立刻切到 B →
B 的详情头**不出现** A 的 409 文案；切回 A 时也不残留。

**出处**：2026-11-13 的 P1 落地审核（第三轮），`components/SkillsConfig.tsx:165-172` 与 `:829-872`。

## 36. 自动化单实例锁不是排他锁（接管竞态）

**现状**：`startAutomationRunner()`（`lib/automation-runner.ts:865-916`）先 `readAutomationLock()`，
经 `lockHolder()` 分类（**有**真实活性探测：`isProcessAlive()` 用 `process.kill(pid, 0)`，`EPERM`
视为存活，`:223-231`），再 `writeAutomationLock()`（`:233-243`，temp + chmod + rename）。
**没有 `wx` 排他创建、没有写后复读、没有 fencing token**：两个进程在启动瞬间可以同时判定
`none`，各自 rename 上自己的 PID，然后都进 claim/run 循环。`claimTask()` 的同步读改写
（`lib/automation-decisions.ts:190-199`、`:340-353`）只在**单进程内** fencing，跨进程没有 CAS。
手动运行路径只拒绝 `holder === "other"`，`none` 不能证明没有竞争者。

**可达性有限，别按默认部署理解**：产品形态是单进程（`instrumentation.ts:29-35` 每进程注册一次；
`bin/pi-web.js` 只 spawn 一个 next 子进程）。要触发需要 dev + prod 并行、双开实例，或两个实例
共享同一个 `~/.pi/agent` —— 与 §25 同一类触发条件。

**触发条件**：同一 `~/.pi/agent` 上出现第二个实例；或有人报告重复执行 / 重复模型费用。

**验收**：`openSync(lockPath, "wx", 0o600)` 排他创建（或经过验证的文件锁库）；锁内容含 PID +
实例 ID + 启动时间；陈旧锁的清理也走排他 fencing，不能 unlink 后重来；释放只删自己持有的锁；
手动 run 与 runner 共用同一套锁语义；**真实双进程测试**，而不是对锁函数做静态源码断言。

**出处**：`docs/plans/2026-11-10-automation-design-v2.md` §6.2「不做：`flock` 与接管竞态 ——
记为债，与 §25 同一类」（当时说了记债但台账里没有条目，2026-11-30 补上）；
审核意见 §4.6（原方案 R1 的机制属实、可达性夸大）。

## 37. 结算用 claim 时的旧 schedule 覆盖 `nextRunAt`

**现状**：`settleRun()`（`lib/automation-runner.ts:615-658`）用 **claim 时的** `task` 算
`nextRunAt`（`nextRunAtAfter()`，`:601-613`），但写回走
`updateStoreTask(task.id, current => settleTask(current, …))`（`:626`），`settleTask` 展开的是
**新鲜的 `current`**（`lib/automation-decisions.ts:233-272`）。所以运行中被 PATCH 的
`name` / `schedule` / `tools` / `prompt` / `state` **不会丢**；任务被删除时 `updateStoreTask`
返回 `null`，**不会复活**。真正被覆盖的只有 `nextRunAt`：PATCH 已按新网格重算过它，结算又用旧
schedule 算了一个。后果是**最多一次错点执行**，下一轮 claim 捕获新 schedule 即自愈
（`reconcileSchedules()` 只在启动时跑，修不了运行中的这一次）。
附带一条：运行中被暂停的任务，结算仍会写 `nextRunAt`，与「paused 冻结 `nextRunAt`」的不变量相悖。

**触发条件**：长任务运行期间改 schedule / 暂停，且在意那一次错点；或给任务加 revision 时顺手做。

**验收**：结算基于**当前** task 的 schedule 计算 `nextRunAt`（或加 schedule 版本做 CAS，冲突时
保留用户的新排期）；`state === "paused"` 时不写 `nextRunAt`；补一条「运行中 PATCH schedule →
结算后 `nextRunAt` 仍在新网格」的用例。

**出处**：2026-11-30 审核意见 §4.5 —— 原方案 R5 写成「用旧排期覆盖新设置」，与代码不符，已修正。

## 38. 显示路径不应用 `context_edit`（UI ≠ 模型上下文）

**现状**：**已安装的 1.4.0** 就有 `ContextEditEntry` 与 `buildSessionProjection()`
（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts:120`、`:200`），
`buildSessionContext()` 内部已委托投影（`dist/core/session-manager.js:235-285`）。
`context_edit` **今天就会被写入**：失败恢复的 `_omitRecoveryAttempt()` 会
`appendContextEdit(targetId, null)`（`dist/core/agent-session.js:843-866`），扩展 boundary draft
也能写（`:589`）。而本仓的**显示**路径走 `buildContextEntries` + `sessionEntryToContextMessages`
（`lib/session-tail.ts:876-877`、`:945`），**不经过 edit 应用**；`lib/types.ts:215-224` 的 union
也没有 `context_edit`。于是一次恢复省略之后，UI 仍显示被省略的消息，模型上下文里却没有它。
**尚未真机复现**，先写用例确认再动手。

**触发条件**：写一条恢复场景的回归用例确认分叉；确认即修 —— **不必等 1.7.0 升级**，
API 在当前版本就存在。

**验收**：显示路径改用 `buildSessionProjection()`，`entryIds` 取每条 projected message 的
`sourceEntry.id`；一个来源产生零条 / 一条 / 多条都要对齐；保留 compaction 与 `:extra:` 映射规则
（`realEntryId()` 仍是对外唯一出口）；`context_edit` 进类型、读取、分页与缓存失效路径；
replace / omit / 分页 / compaction 的组合用例。

**出处**：2026-11-30 审核意见 §1.2 —— 原方案 R14 把它当成「1.7.0 新增投影」，归因错误：
缺口对当前版本就成立。

## 39. ~~transcript widget 可以替用户发出 prompt~~ ✅ 已修复（0.8.223）

**现状：已修复。** 原缺口：`components/WidgetRenderer.tsx` 收到 `widget:sendMessage` 后直接
调用 `ChatWindow` 的发送回调，于是一段**模型自己写的** widget 代码在 iframe 加载时调用
`window.__widgetSendMessage("…")` 就能发起一次用户从未输入过的 prompt（附带工具权限与费用）。
`widget:link` 把任意 href 交给 `window.open`（`javascript:` / `data:` 未过滤），
`widget:publish` 对 topic 与 payload 没有任何上限。

**为什么 nonce / origin 校验都不成立**：iframe 是 `sandbox="allow-scripts"` + `srcdoc`，
origin 是 opaque（`e.origin === "null"`），任何来源都是同一个值；而放进 iframe 的 nonce
恰恰能被要防范的那段脚本读到。唯一真实的边界是**宿主对每条消息做什么**。

**修法**（三层，都已落地）：
1. `e.source === iframeRef.current.contentWindow` —— 身份校验，不是来源校验；
2. `lib/widget-message-policy.ts`（纯模块 + 单测）：`widgetSendText()` 限 string/trim/非空/≤500；
   `resolveWidgetLink()` 只放行 `http:` / `https:`（相对链接按页面解析）；
   `widgetPublishPayload()` 限 topic ≤200、`JSON.stringify` ≤64 KiB，循环引用 / BigInt 拒绝；
3. **`widget:sendMessage` 只填充输入框**（`ChatInput.insertText()`），永不发送。
   用户按下 Send 才是授权。`lib/widget-guidelines.ts` / `lib/widget-prompt.ts` 里模型可见的
   文案同步改成「fills the composer; the user decides whether to send」。

**验收（已满足）**：`lib/widget-message-policy.test.mjs` 8 例；`npm run smoke:ui` 两条新断言
（fixture 会话 `…b1a7` 的 widget **加载即调用** `__widgetSendMessage`）：composer 被填充 **且**
全页零条 `type:"prompt"` 的 POST。iframe 渲染成功那一半是**阴性对照** —— 没有它，widget 根本没跑
时断言同样会通过。

**阴性对照已实测**（2026-11-30，克隆 `/tmp/annovibe-verify-08222`）：把 `ChatWindow` 的回调改回
自动发送后重新构建，同一套冒烟 **86/88** —— 失败的正是这两条（`composer=""`、`promptPosts=1`）。
改回只填充后 **88/88**。断言不是摆设。

**不要回退**：不要恢复自动发送、不要加「可信 widget」标记、不要做「确认后自动发送」的捷径。

**出处**：2026-11-30 审核意见 §4.2（原方案 R3 的 nonce 方案无效）+ §5 第 1 批热修。

## 40. ~~prompt 准入窗口没有栅栏（Stop / destroy 落在 await 里）~~ ✅ 已修复（0.8.223）

**现状：已修复。** 原缺口：`send("prompt")` 先占位 `activePromptRunId`，**然后**才
`await navigateTree()` / `await applyModelSelection()`。这两个 await 是一个窗口：
用户按 Stop（`abort` 只设 `abortedPromptRunId` 并调 `inner.abort()`，此时没有 prompt 在跑，
等于空操作），或者 wrapper 被 destroy（空闲计时 / 信任变更 / DELETE）。占位本身察觉不到，
于是窗口结束后照样 `inner.prompt()` —— 一次用户已经取消的 prompt，跑在一个可能已经死掉的
wrapper 上。原有的唯一栅栏在**事后**（prompt 的 `.catch` 里用 `abortedPromptRunId` 抑制错误事件），
拦不住「已经开始跑」。

**修法**：`lib/prompt-admission.ts`（纯模块 + 6 例单测）给出封闭判定
`proceed / aborted / superseded / destroyed`（死亡优先于 abort，abort 优先于「占位已释放」——
abort 路径也会 `finishPromptRun`，否则真实原因会被 `superseded` 盖掉）。
`assertPromptStillAdmitted()` 在**每个 await 之后**以及 `inner.prompt()` **正前方**复检。
`aborted` / `destroyed` 静默（不发 `prompt_error`：按 Stop 不是失败），`superseded` 仍然报。
路由回 **422**（`PROMPT_ADMISSION_CANCELLED`），**不是 409** —— 客户端把 409 读成
「另一个标签页在跑」，会去接一个根本不存在的 run。
顺带：`resetIdleTimer()` 在 `_alive === false` 时直接返回，避免死后的结算重新挂起十分钟计时链。

**验收（已满足）**：`lib/prompt-admission.test.mjs` 6 例；`test:api` **15ac 两条** ——
`/api/smoke/prompt-admission` 探针把 navigation 的 await 挂住，在窗口内取消，断言
**send 被拒** 且 **`inner.prompt()` 从未被调用**（只断言前者会漏掉「拒绝了但照样跑」）。

**阴性对照已实测**（2026-11-30，克隆）：把三处 `assertPromptStillAdmitted()` 去掉后重新构建，
探针直接 **timeout**（被取消的 prompt 真的跑了起来、永不结算），15aa 与两条 15ac 全红；
补回后 **118/118**。

**不要回退**：那段代码里新增任何 await，都要补一次复检。

**出处**：2026-11-30 审核意见 §5 第 1 批热修 R4。

---

## 41. ~~wrapper 销毁不释放 SDK 自己的资源（`inner.dispose()` 从未被调用）~~ ✅ 已修复（0.8.223）

**现状：已修复。** 原缺口：`AgentSessionWrapper.destroy()` 只做本仓这一侧的清理
（控制面 / ceiling / 计时器 / `unsubscribe` / pendingUi / `session_detached`），
**从不调用 SDK 的 `AgentSession.dispose()`**。pi 1.4 的 `dispose()`
（`dist/core/agent-session.js:1011-1030`）会中止 retry / compaction / branchSummary / bash /
`agent.abort()`、`_extensionRunner.invalidate()`、断开 agent 事件、清 `_eventListeners`、
取消 `_cacheWarmer`，最后跑 `cleanupSessionResources(sessionId)`。
今天唯一的注册者是 `closeOpenAICodexWebSocketSessions`
（`pi-ai/dist/api/openai-codex-responses.js:711`）—— 也就是说：**用 Codex provider 的会话，
wrapper 销毁后那条 WebSocket 一直开着**，直到进程退出。空闲计时（10 分钟）、信任变更、
DELETE 三条路都会走到这里。

**修法**：`destroy()` 在 `unsubscribe` / pendingUi 清理之后、`notifyDetached()` **之前**
调用 `this.inner.dispose?.()`，**try/catch 包住**（`cleanupSessionResources` 会抛
`AggregateError`）。`lib/pi-types.ts` 的 `AgentSessionLike` 补 `dispose?(): void`（可选：
探针里的 fake session 与老版本 SDK 都没有它）。

**验收（已满足）**：`test:api` **15ad 两条**（`/api/smoke/prompt-admission` 探针）——
① `destroy()` 之后 fake inner 的 `dispose` 恰好被调用 **1 次**，再 `destroy()` 一次仍是 1
（`_alive` 早退）；② 一个 `dispose()` 抛 `AggregateError` 的 wrapper，`session_detached`
**仍然送达**监听者。

**阴性对照已实测**（2026-11-30，克隆，两次重新构建）：
- 删掉 `inner.dispose?.()` → `disposeCalls=0`，15ad 第一条红（115/120）；
- 保留调用但**去掉 try/catch** → 探针整个 500（`{"error":"threw","message":"cleanup failed"}`），
  15aa / 15ac / 15ad 全红（115/120）—— 生产里这就是「一个 closer 失败 ⇒ `notifyDetached()`
  没跑 ⇒ 浏览器挂在一个没人发布的监听列表上」。
- 补回后 **120/120**。
第二条断言的阴性对照是**第二种**改坏法，不是第一种：dispose 不存在时它平凡为真。

**顺带更正一条归因**（审核意见 §4.3 写错了）：本仓的 `fork` **从不调用 `inner.fork()`**
（`lib/rpc-manager.ts` 里 `.fork(` 零命中），它用 `SessionManager.create/newSession` 或
`SessionManager.open(...).createBranchedSession()` 直接建新文件，所以 fork 之后
`this.inner` 仍指向**原会话**，在 fork 分支调 `dispose()` 是安全的。
`AGENTS.md` 里「fork 会就地改写 wrapper 内部状态」说的是 **pi 自己的 `AgentSession.fork()`**，
本仓不走那条路；fork 后立刻 destroy 的理由是「下一次请求要从原文件重新加载」，不是那条陷阱。

**残余**：`destroy()` 是同步的，进程退出钩子（`lib/rpc-manager.ts` 的 exit hook）里同样同步调用；
SDK 的 `dispose()` 也是同步的，所以这条链没有悬空 Promise。若上游哪天把它改成 async，
这里要一起改（现在 `dispose?(): void` 的类型声明会让 tsc 报错，属于会响的失败）。

**出处**：2026-11-30 审核意见 §5 第 1 批热修 R8。

---

## 42. ~~子进程 env 把宿主密钥交给用户命令 / 第三方包~~ ✅ 已修复（0.8.223）

**现状：已修复。** 原缺口：SDK 的 bash 用 `getShellEnv()` = `{ ...process.env }` 起子进程
（`utils/shell.js`），而 `bin/pi-web.js` 把 `ANNOVIBE_INTERNAL_TOKEN` 注入服务进程、
读完 `ANNOVIBE_PASSWORD` 也不清除。于是 `!echo $ANNOVIBE_INTERNAL_TOKEN`（shell 模式）
或模型自主 bash 就能把**内部令牌 / 登录密码**读进模型上下文与会话转录。
`npx` 那条路同样在漏：skills 的 install / update / search 把整份 env 交给第三方包 `npx skills`。

**修法**：新纯模块 `lib/command-env.ts`（零 import，8 例单测）——
`sanitizeCommandEnv()` 拷贝后 delete，剥两类：**宿主密钥** 6 个
（`ANNOVIBE_INTERNAL_TOKEN` / `ANNOVIBE_AUTH_SECRET` / `PIDEX_AUTH_SECRET` /
`ANNOVIBE_GATEWAY_TOKEN` / `ANNOVIBE_PASSWORD` / `PIDEX_PASSWORD`）
与**宿主运行时**（`PORT` / `NODE_ENV` / `NEXT_*`）；其余 `ANNOVIBE_*` / `PI_*` 保留。
Windows 大小写不敏感（`platform` 可注入，单测不读真实平台）。
`lib/external-app-guard.ts` 的 `EXTERNAL_APP_ENV_DENY` 改为从这份名单派生，不再有两份。

四个注入点（`lib/command-env-runtime.ts` 是 SDK 半边）：

1. **shell 模式**：`executeBash(..., { operations: createSanitizedBashOperations({ shellPath }) })`。
   包装层还**补回 SDK 托管 `bin/` 的 PATH 前置**（`withAgentBinPath()`）——
   `getShellEnv()` 做了这一步却不从主入口导出，漏掉它会让 shell 模式里 `pi` / `rg` 静默不可达。
2. **模型 bash 工具**：inline 扩展用 SDK 原生 `BashToolOptions.spawnHook`
   （在 `getShellEnv()` **之后**调用，env 已含 `bin/` 与 `PI_*`，所以只净化不补 PATH）。
   名字保持 `bash`（preset 推断是精确集合比对），`defaultActive: false`（扩展工具默认注册即激活，
   会绕过用户的工具开关）。
3. **`bin/pi-web.js`**：`maybeSetupAuth()` 读完两个密码名**立即 delete**，放在
   「auth 文件已存在则 return」**之前**——那条分支从不用密码，却照样把它漏给服务进程。
4. **`lib/npx.ts`**：`runNpx` / `spawnNpx` **无条件**净化 `opts.env ?? process.env`
   （四个调用方全都显式传 env，「不传时才净化」永远不会触发）。

**用户扩展优先：用 SDK 原生的 `replaceable`，不移植 pi-web 的 `preferUserBashExtension()`。**
inline 扩展排在用户扩展**之后**，直接注册同名 `bash` 会覆盖用户接管 bash 的扩展（沙箱 / 远程）
并报 `Tool "bash" conflicts with …`。实测（`DefaultResourceLoader` 探针，2026-11-30）：
`{ name, factory, replaceable: true, hidden: true }` 在用户扩展已拥有 `bash` 时**整条被丢弃、零诊断**；
不加 `replaceable` 则两条都在、inline 赢、报冲突。这条实测已固化成
`lib/command-env-runtime.test.mjs` 的第 4 例。

**验收（已满足）**：`npm test` 新增 12 例（`command-env` 8 + `command-env-runtime` 4，
后者真的 spawn 一次 bash，Windows 跳过）；`test:api` **15ae 两条**：
shell 模式输出必须是 `TOKEN=[]` / `PWD_ENV=[]`，且 `PATH=[<agentDir>/bin:` 仍在。

**阴性对照已实测**（2026-11-30，克隆）：
- 去掉 `spawnHook` / `replaceable` / `withAgentBinPath` 三处 → 运行时 4 例**全红**；
- 去掉 shell 模式的 `operations` 包装并重新构建 → `TOKEN=[test-internal-token]`，15ae 第一条红
  （121/122）。第二条（PATH）在这种情况下平凡为真：它防的是**包装层自己重建 env** 那种改坏法，
  由单测第 3 例覆盖。
- 补回后 `npm test` **1406**、`test:api` **122/122**、冒烟 **88/88**（`--many 300` **91/91**）。

**出处**：2026-11-30 审核意见 §5 第 1 批热修 R2，按 `docs/plans/2026-11-30-review-followup-v2.md` WP2 施工。

---

## 43. 子进程 env 净化的两处残余面（SDK 内部包管理器 / powershell 工具）

**现状**：§42 覆盖了本仓能注入 env 的全部路径，剩两处**够不着**：

1. **SDK `DefaultPackageManager` 的 npm / git 子进程**（`/api/plugins` 的 install/update/remove）。
   包管理器在 SDK 内部 spawn，宿主没有 operations / hook 可以传 env。
   pi-web 也只净化了自己的路径。泄漏面与 §42 同型：第三方包的 install 脚本能读到
   `ANNOVIBE_INTERNAL_TOKEN`。纵深防御已部分生效——`bin/pi-web.js` 现在不再留密码 env，
   但 internal token 必须留在服务进程里（sidecar 要用）。
2. **`powershell` 工具**（Windows）。`createAllToolDefinitions()` 无条件注册它，
   走同一份 `process.env`。本仓**从不激活**它：全仓零引用，五个 preset 都是闭集，
   没有它的位置。所以今天是「注册了但够不着」，不是活着的漏洞。

**触发条件**：① SDK 给包管理器提供 operations / env hook，或上游自带净化；
② 本仓哪天把 `powershell` 放进某个 preset / 让用户能自由勾选工具名。
任一发生就必须同批覆盖，别等 Windows 用户报。

**验收**：① 有一条断言证明插件安装子进程的 env 里没有 `ANNOVIBE_INTERNAL_TOKEN`；
② `powershell` 与 `bash` 走同一个 `spawnHook`（注意 `replaceable` 是**整条扩展**让位：
用户只接管 `bash` 时，我们的 `powershell` 覆盖也会一起消失，届时要拆成两条扩展）。

**出处**：2026-11-30 R2 施工时的实测残余（v2 WP2「残余面（记录不做）」）。

## 44. ~~Node 版本没有声明，CI 与本机各自写死~~ ✅ 已修复（0.8.223）

**原状**：`package.json` 没有 `engines`，仓库没有 `.nvmrc` / `.npmrc`，四个 `actions/setup-node`
步骤各自写 `node-version: "22"`。于是「这个包要什么 Node」只存在于口头：用户 `npm i -g` 之后
在 Node 18 上启动，拿到的是运行期报错而不是一句版本声明；本机默认 shell 的 node 恰好就是
18.19.1，`npm test` 的 `--experimental-strip-types` 在它上面直接起不来，症状看起来像「命令坏了」。

**修法**：一个来源 `.nvmrc`（`22`），三处消费它 ——
- `package.json` / `package-lock.json` 的 `engines.node: ">=22.19.0"`（**下界取自 pi SDK 自己的
  `engines`**，不是猜的：`@earendil-works/pi-coding-agent` 声明 `>=22.19.0`，Next 16 只要 `>=20.9`）；
- `.npmrc` 的 `engine-strict=true` —— 否则 `engines` 只是一行警告，装得上、跑不动；
- 四个 setup-node 步骤改成 `node-version-file: ".nvmrc"`，不再各自写死。

**验收**：`lib/node-engine-floor.test.mjs` 五条（下界形状 / 不低于 SDK 下界 / `.nvmrc` 满足下界 /
每个 setup-node 都读 `.nvmrc` 且不再出现 `node-version:` / `engine-strict` 打开）。
实施前五条全红，实施后全绿；`npm test` 1406 → **1411**。

**顺带实测到的一个环境陷阱**：主树 `node_modules/next` 是 **16.4.3**，而 `package.json` /
`package-lock.json` 已是 **16.4.6**（克隆 `/tmp/annovibe-verify-08222` 里是 16.4.6）。
主树只跑 `tsc` / `lint` / `npm test` 时这份漂移是**静默**的。规则不变：黑盒门禁一律在克隆里
`npm ci` 之后跑；升级依赖那一批必须在主树也装一次，否则纯模块测试测的是旧 SDK。

**出处**：2026-11-30 全面审查 R12（`docs/plans/2026-11-30-comprehensive-review-and-remediation-plan-review1.md` §4.9）。

## 45. ~~`annovibe stop` 在 Windows 上报成功却什么都没停~~ ✅ 已修复（0.8.223）

**原状**：进程身份有三个来源 —— `/proc/<pid>/cmdline`、`ps`、`lsof` —— Windows 上一个都没有。
`getProcessSummary()` 于是返回 `{cmdline:"", cwd:""}`，`looksLikeAnnoVibeProcess()` 把
「查不出来」读成「确认不是 annovibe」，state 里的候选 pid 全被 skip；`verifiedCount = 0`、
`stopped` 保持 `true` → **删掉 state、退出 0**，而服务还在跑。`findListeningPids()` 在
Windows 上无条件返回 `[]`（那是「没查」，不是「没有」），所以端口兜底也补不上。
`restart` 因此会「停成功」再去 start，撞 EADDRINUSE。

**修法**：把「无法确认」与「确认不是」分成两个判定，落在 `bin/stop-policy.cjs`（纯 CJS，
`bin/` 整体发布，`npm test` 用 `createRequire` 直接加载）：
- `classifyStopCandidate()` → `stop` / `skip` / **`unverified`**（只有 win32 会给出第三个）；
- `canConfirmNoListener()` —— 无 state 分支不再猜「already stopped」；
- `unverified` 一律**保留 state 文件**、非零退出，并打印 `taskkill /PID <pid>` 的手动指引。

macOS / Linux 行为**逐字不变**（有身份来源 → 仍是 skip）。

**验收**：`lib/cli-stop-policy.test.mjs` 七条（三平台分类 / 端口可确认性 / 退出码 /
两处接线 / `bin` 仍在 `files` 里）。另做了运行时对照，用 `-r` 预载把 `process.platform`
改成 `win32`，state 指向一个活着的无关 pid：
- 修复后：`cannot verify pid … ; keeping …/annovibe.json`，**exit 1**，state 保留，进程存活；
- 阴性对照（把分类改回 `looksLikeAnnoVibe ? stop : skip`）：**exit 0**，state 被删，进程仍存活
  —— 即原来的假成功。
- Linux 真实运行：无关 pid → `does not look like annovibe; not stopping it` + exit 0（未变）。

**出处**：2026-11-30 全面审查 R10（审核意见把范围收窄到 Windows 分支）。

## 46. ~~三处「门禁看起来绿、其实没测」~~ ✅ 已修复（0.8.223）

**原状**（三条同型：失败数是 0，但断言根本没跑）：

1. **`scripts/api-smoke.mjs` 只看失败数**。一条 `check()` 因为提前 return / fixture 没种上 /
   分支改名而没跑，`failed.length` 照样是 0。`scripts/ui-smoke.mjs` 早就有 `expectedChecks`
   严格等值闸门，这边一直没有。
2. **ceiling 契约测试在 CI 里一次都没跑过**。`lib/subagent-ceiling-contract.test.mjs` 是全仓
   唯一能发现上游 `resolvePiLaunchToolPlan()` 改名 / 忽略 `allowedTools` 的断言，而它在
   pi-subagents 缺席时 **skip** —— CI 从不装它。`lib/subagent-ceiling-runtime.test.mjs` 的
   真实加载器那条同理，且它要的是 `ready`（**installed 且 configured**），只装不配仍然 skip。
3. **打包后没有安装启动冒烟**。`scripts/check-npm-pack.mjs` 只验 tarball 的**形状**
   （文件 / 依赖允许列表 / 体积）。所有门禁都从仓库树跑，"装完起不起来"没有一条断言看得见。

**修法**：
1. `expectedChecks = 122` + `process.exit(failed.length || report.length !== expectedChecks ? 1 : 0)`；
2. preflight 的 Typecheck job 把 `pi-subagents@0.90.0` 装进 `$RUNNER_TEMP/pi-agent-contract/npm`
   （`lib/subagents.ts` 解析的布局），写一份 `settings.json` 让它 `ready`，再用
   `PI_CODING_AGENT_DIR` 指过去跑 `npm test`。**不进仓库依赖** —— 应用必须能在没有它时运行；
3. 新增 `scripts/pack-install-smoke.mjs`（`npm run smoke:pack`）：`npm pack` → 真实
   `npm install` 到临时 prefix → 启动 → 四条断言（auth/status 是**我们自己的**载荷形状 /
   `/` 返回 HTML / 启动日志没有 SWC 回退 / 安全响应头还在）。preflight 末尾消费它。

**验收**：`lib/ci-gates.test.mjs` 四条 + 克隆里的实测：
- `test:api` **122/122**（等值闸门生效）；临时 agent dir 下 `npm test` **1422 全过、0 skip**
  （只装不配时是 1 skip —— 就是上面第 2 条的后半）；
- `smoke:pack` **4/4**；阴性对照：占住 31296 端口 → `FAIL server exited 1 before becoming ready`。

**施工中实测到的两件事**（都写进了脚本注释）：
- 裸 `node bin/pi-web.js --port …` 是**后台 start**，打印 pid 后 exit 0；冒烟必须用
  `__server`（前台 supervisor，也就是 `start` 真正 spawn 的那个进程）。
- 「200」不等于「是我们的服务」：占端口的假服务器同样答 200，所以探针要校验载荷形状。
- 去掉 tarball 里的 `next.config.mjs` **仍然 4/4**：安全头在 build 时编译进了 routes manifest，
  运行期不读那个文件。所以这条断言证明的是「**发布出去的 build** 带头」，不是「配置文件在包里」。

**出处**：2026-11-30 全面审查 R11。

## 47. SIGTERM supervisor 时 `child.on("exit")` 抢先退出，IM gateway 成孤儿

**现状**：`bin/pi-web.js` 的 `runServerProcess()` 里，`shutdown()` 先 `await terminatePid(child.pid)`
再停 `imGatewayChild`；但 next 子进程退出会触发 `child.on("exit")` → `process.exit(code)`，
**抢在 shutdown 走到 gateway 那一步之前**。直接 `kill <supervisor>` 时 gateway 活下来。
实测（2026-11-30，`scripts/pack-install-smoke.mjs` 第一版）：冒烟结束后 orphan gateway 仍在跑，
并不断重建已被删除的临时目录。`annovibe stop` 不受影响 —— 它随后会按 `im/gateway.json` 再停一次。

**触发条件**：任何直接给 supervisor 发 SIGTERM 的路径（systemd / docker stop / 脚本 / 冒烟）。

**验收**：`shutdown()` 期间置一个 `shuttingDown` 标志，`child.on("exit")` 在该标志为真时不
`process.exit`；补一条断言证明 SIGTERM 之后 gateway 进程也没了（可放在 `smoke:pack` 里）。
冒烟脚本目前用**进程组**收尾（`detached: true` + `kill(-pid)`）绕开它，那是 harness 的自保，
不是修复。

**出处**：2026-11-30 R11 施工时的实测。

## 48. ~~发版不消费门禁，且跑在与门禁不同的镜像上~~ ✅ 已修复（0.8.223）

**原状**：`npm-publish.yml` 的行为门禁只有 `npx tsc --noEmit` + `npm run build`。
lint / `npm test` / `audit-prod` / `test:api` / 浏览器冒烟全在 `release-preflight.yml` 里，
而那个 workflow **红了也照样发得出去** —— tag 一推就发。另外 publish 用 `ubuntu-latest`，
preflight 钉 `ubuntu-24.04`：跑门禁的机器和发版的机器不是同一台（2026-11-11 的事故正是
`ubuntu-latest` 静默滚到 26.04 预览）。

**修法**：publish 新增 `Require Green Preflight For This Commit`，排在 `Publish To npm`
**之前**：按 `head_sha=$GITHUB_SHA` 查 `release-preflight.yml` 的 run，
- 有 `conclusion == "success"` → 放行；
- 有 run 且**全部** completed 却无一成功 → 立刻失败并打印 run 链接；
- 否则（还没触发 / 还在跑）轮询，上界 25 分钟 —— tag 常常紧跟 main push，查一次就判会误杀。
job 加 `actions: read`，`runs-on` 对齐 `ubuntu-24.04`，timeout 30 → 45 分钟。

**验收**：`lib/ci-gates.test.mjs` 四条（权限 + 按 SHA 查 + 闸门在发布之前 + 有超时上界 /
所有 workflow 同一个 runner）。另把那段 shell 抽出来用 stub `gh` 跑了四种输入：
success → 0；全 completed 且 failure → 1；无 run 且 deadline 0 → 1；
in_progress 两轮后转 success → 0。

**出处**：2026-11-30 全面审查 R9。

## 49. ~~SSE `message_end` 整条转发 base64 工具结果图片~~ ✅ 已修复（0.8.223）

**原状**：delta-only 投影把 `message_update` 压成了 O(delta)，但 `message_end` 是**整条**转发的
（`lib/rpc-manager.ts` 的 `forwardEvent()`）。一条带内联 base64 图片的工具结果因此变成：
一个同样大的 SSE 帧 + 200 条回放环里一个同样大的条目 —— 断线重连会把刚刚避开的载荷再下载一遍。
HTTP 侧的 `deferMedia=1` 对这条通道**完全不适用**。实测一张 400 KiB 图片 → 线上帧 **409955 字节**。

**修法**：`lib/agent-event-wire.ts` 的 `projectClientEvent()` 末尾对 `role: "toolResult"` 的
`message_end` 累计**整帧**内联图片字符数（`data` 与 `source.data` 都算；`path` 承载的不算），
超过 `MAX_INLINE_IMAGE_CHARS = 256 * 1024` 就走 `applyContextDeferral(message,
{ deferToolResultImages: true })` —— 与 HTTP 路由**同一个**剥离器，所以块下标不变，
客户端 `DeferredImageTile` 照旧用 `kind=image&blockIndex=&toolCallId=` 去 `/media` 取。
是拷贝不是就地改：源 message 对象与 session 读路径共享。`bash_done` 不设预算（SDK 已截断输出）。

**验收**：`lib/agent-event-wire.test.mjs` +7（小图原样 / 超限剥离且下标不变 / 多张小图累计超限 /
`source.data` 形态 / `path` 不算 / assistant 不受影响 / 源对象不被改）；`test:api` **15af** 两条
（`/api/smoke/sse-image-budget`：监听者收到的是小帧 361 字节 / 回放环里也是小帧）。
**阴性对照**：把 `forwardEvent()` 里的 `this.sequenceEvent(projectClientEvent(runEvent))` 换成
`this.sequenceEvent(runEvent)` —— 13 个单测**全绿**，15af 两条红（409955 字节）。这正是加探针的理由：
单测只能证明投影本身做了什么，证不了调用点真的走了它。

**残留**：SSE 仍没有 `desiredSize` 背压 / 字节 accounting / `cancel()` 回调 / 最大生命周期
（`app/api/agent/[id]/events/route.ts`）。已有的缓解是 15 s 心跳、`req.signal` abort 清理、
`session_detached` 终止、10 分钟 idle 销毁。本条只收了「最大的那一类帧」，不是通用高水位；
真要上高水位，必须同时满足稠密内容不变量（丢 delta 后的重连恢复）。

**出处**：2026-11-30 全面审查 R6（审核意见 §4.7 把目标从「队列高水位」收窄到 `message_end` 图片载荷）。

## 50. ~~磁盘上非法的 models.json 读起来是「一个模型都没有」，没有任何解释~~ ✅ 已修复（0.8.223）

> **状态：已落地** —— `/api/models` 现在读 `modelRuntime.getError()`，把 pi 自己的结论翻译成一句
> 固定提示；列表为空时按总失败下发（**不带 `modelList`**）。见下方「现状（已修复）」。

**现状（已修复）**：`models.json` 里一个类型写错（实测 `"contextWindow": "32000"` 写成字符串）曾让
`GET /api/models` 返回 `models: {}` / `modelList: []` / `defaultModel: null`，**不带 `modelError`**，
用户看到的是空模型菜单，没有任何线索指向那个文件。根因不是「校验没跑」，而是 **pi 在这种文件上
不抛错**：`ModelConfig.load()` 校验失败就整份配置作废，`getAvailable()` 正常返回空列表，而我们
只把抛错当失败。

- `lib/models-config-diagnostic.ts`（纯函数、零 import）把 `ModelRuntime.getError()` 的原文分成三类：
  文件级（`Failed to load/parse models.json:` / `Invalid models.json schema:`）、provider 合成级
  （`Provider "…":`）、以及**瞬时**的 `Availability refresh:`（网络 / OAuth 刷新，不清空列表 ⇒ 不出提示）。
  availability 段排在最后，先整段切掉再判定，否则它的错误文本里一行 `Provider "x": …` 会被误判。
  认不出来的非 availability 错误 **fail-closed**，给一句笼统但真实的话。
- 文案固定、不带路径（SDK 原文里有 `File: /abs/path` 与字段路径），符合 `modelError` 的既有契约。
- **没有**复用 `validateModelsConfigFields()`：那份规则故意与 SDK schema 不等价（contextWindow 只收整数、
  cost 非负是额外约束，`models[].input` 的枚举外值交给 sanitize），当读路径判据会两头出错 ——
  pi 能加载的文件被说成非法，pi 拒绝的文件被说成没事。
- `lib/models-cache.ts` 新增 `ModelsCatalogFailure` / `ModelsPayload`：总失败快照「故意不带 modelList」
  这件事以前只存在于 route 的外层 catch，类型上表达不出来。

**验收（已满足）**：`lib/models-config-diagnostic.test.mjs` 10 例（含对着**装着的** SDK 源码钉住四个
错误前缀的契约例 —— 上游改措辞先红这条）；`test:api` **15ag** 三条走真路由
（`/api/smoke/models-config-diagnostic` 临时改写 `PI_CODING_AGENT_DIR`，结束后恢复并清缓存）。
**阴性对照实测**：删掉 route 里那一行 `classifyModelsRuntimeError(modelRuntime.getError())`，
`npm test` **1449 全绿**，而 15ag 三条全红且 `invalidOmitsList: false` —— 也就是说旧行为不仅无解释，
还真的下发 `modelList: []` 去覆盖客户端上一份好列表。

**残留**：`GET /api/models-config` 仍不返回 `configError`（编辑器里看不到原因，只有 composer 的 banner 说）。
`GET /api/debug-models` 的 `errors` 同样仍是 `[]`。两处都不影响「用户看得见原因」这条验收，
真要补就在编辑器 GET 里复用同一个分类器（需要一次 `ModelRuntime.create()`，成本要单独衡量）。

**出处**：2026-12-01 pi SDK 1.7.0 真实模型回归（`docs/pi-1.7-upgrade-notes.md`）。

## 51. ✅ 已关闭 — cross-spawn 上游 advisory 落在 pi SDK 的精确钉版上

**关闭（2026-12-04，0.8.229）**：走的是当时的「正路」1 —— pi SDK `1.7.0` → `1.8.0`，
1.8.0 自己钉 `cross-spawn@7.1.2`，`GHSA-GHV9-86VM-4V8M` 与后来新出的
`GHSA-M6QR-M48X-3XHH`（反斜杠参数注入，high）**一起消失**；`scripts/audit-prod.mjs` 的例外已删，
白名单归零。**override 那条没走**，理由是它不解决发布包：`overrides` 只对本仓库根生效，
用户 `npm i -g` 仍会拿到 SDK 钉的旧版 —— 那只会把门禁刷绿。
`lib/sdk-pin.test.mjs` 现在钉三个退役 id 不许回来，并**读磁盘**断言 cross-spawn >= 7.1.0。
详见 `docs/pi-1.8-upgrade-notes.md`。

以下为关闭前的现场记录（留档）。

**现状**：2026-12-01 上下文圆环工作包跑门禁时，`node scripts/audit-prod.mjs` 首次变红：
`cross-spawn 7.0.0–7.0.6` 的 Windows 批处理命令注入（critical）。pi SDK 1.7.0 的
`pi-coding-agent` / `pi-mcp` 都**精确钉死 `cross-spawn: 7.0.6`**；npm 给的唯一 "fix" 是
`npm audit fix --force` **降级**到 pi-coding-agent 0.75.3 —— 违反 SDK 三包同版精确钉住
（`lib/sdk-pin.test.mjs`），不可接受。已修补版本存在（7.1.0+，最新 7.1.2 / 8.0.0）。
本工作包 diff **零依赖变更**，该红与 UI 改动无关，未动的 0.8.223 基线今天跑同样红。

**裁决（2026-12-01，船长批准）**：走第 3 条——`scripts/audit-prod.mjs` 已加带复审触发的显式例外
（理由含「npm 的唯一 fix 是破坏性降级 SDK」与「攻击面仅 Windows，部署为 Linux」）。
`lib/sdk-pin.test.mjs` 的断言从「白名单不许有任何 GHSA」收窄为「minimatch 那条
（GHSA-G3HV-75WG-M249）不许回来」——与 AGENTS 的既有表述对齐，别的带触发例外是门禁脚本
自己文档化的机制。**关闭条件**：pi SDK 钉 cross-spawn >= 7.1.0 时删例外（或 override 实测后删）。

**原三选一（留档）**：
1. pi SDK 发布钉 `cross-spawn >= 7.1.0` 的新版 → 升级（正路，minimatch 例外的同款收场）；
2. 顶层 `overrides: { "cross-spawn": "7.1.2" }` —— spawn 工具补丁级升级，语义风险低，
   但 AGENTS 对 minimatch 的警告（override 改 SDK 行为）要求先实测 SDK 的 spawn 路径；
3. 在 `scripts/audit-prod.mjs` 加**带复审期限的显式例外**（理由 + 触发条件「pi SDK 钉
   cross-spawn >= 7.1.0 时删除」），形状同已删除的 minimatch 例外。注意 `lib/sdk-pin.test.mjs`
   钉的是 GHSA-G3HV-75WG-M249 不许回来，不是禁止一切例外。

**验收**：`node scripts/audit-prod.mjs` 绿，且白名单条目（若走 3）带明确复审触发；
不许用降级 SDK 或 `--force` 路由。

**后续加固（2026-12-01 review）**：白名单只按 advisory **id** 匹配，不重查 `fixAvailable`，
所以一条**触发条件已经满足**的例外会静默续期。现在 ALLOWED 行额外打印 npm 当前的
`fixAvailable`（`fixAvailable now → cross-spawn: npm suggests @earendil-works/pi-coding-agent@0.75.3 (BREAKING)`）——
SDK 真的出了干净 bump 后，这行不再说 BREAKING downgrade，过期胉目可见。
**故意不做硬门禁**：「算出来的 fix 是否可接受」是人的判断（降级 SDK 不算 fix），
写成断言只会把「no fix available」那句措辞再发明一遍。AGENTS 的规则句已同步改成
「no **acceptable** fix exists」（原句「only when npm reports no fix available」与本例外相矛盾）。
同时修正了两份**首读文档**的事实错误：`docs/prompts/00-context-primer.md` 与本文同目录的
`NEXT-SESSION-HANDOFF.md` 当时仍写「白名单为空 / prod 0 vulnerabilities」，而实测是
**1 条 advisory / 3 个包 critical**。

**出处**：2026-12-01 上下文圆环工作包门禁实测（克隆构建，`/Volumes/data/tmp-review`）；
加固与文档修正来自同日的 review（克隆 `/tmp/annovibe-verify-08224`）。

## 52. ~~会话级上下文预算覆盖：设计稿的注入点不可用~~ ✅ 已按修正设计实施（含一处活体抓到的真缺陷）

**现状**：`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §6.2 方案 (b) 写的是
「`ScopedModel.model` 是完整 `Model` 对象，会话创建时克隆并改写 `contextWindow` 注入
（scopedModels 路径）」。**2026-12-01 读 pi SDK 1.7.0 源码实测，这条路走不通**，三条独立证据：

1. **`createAgentSession` 给 `findInitialModel` 传的是硬编码空数组**
   （`dist/core/sdk.js:105`：`scopedModels: []`）。annovibe 走的
   `createAgentSessionFromServices` → `createAgentSession`，所以 `options.scopedModels`
   **根本不参与初始模型选择**——新旧会话都不参与。
2. 即便参与，`findInitialModel` 也只在 `!isContinuing` 时用 `scopedModels[0]`
   （`model-resolver.js:387`），而**每个已存在会话都是 continuing**。
3. `scopedModels` 的 SDK 注释就是 “Scoped models for **cycling** (from --models flag)”；
   它喂的是 `_scopedModels`（`cycleModel` 用），不是活动模型的 limits。
   另外 annovibe 只在 `enabledModels.length > 0` 时才构造它，本身就是条件性的。

**真正可用的杠杆（同样实测）**：
- `createAgentSessionFromServices({ model })` 的**显式 `model`** 优先于会话恢复
  （`sdk.js`：`if (!model && hasExistingSession && sessionModel)`），而
  `_limitsModel()` 返回 `this.model`，`getContextUsage()` 与 `shouldCompact()` 都读它的
  `contextWindow`。所以**克隆 Model 改写 contextWindow 后作为 `model` 传入**是可行的注入点。
- 会话中途改：`setModel()` 会 `appendModelChange()`（**context-visible 条目**）并跑
  `checkAuth`，所以中途改应走**空闲门控下重建 wrapper**（trust 变更已有先例），不是 `setModel`。
- 另一条「提前压缩」的杠杆 `reserveTokens` 是 **全局 / 按模型** 的 settings
  （`getCompactionTokenSetting`），**没有会话级**，改它会影响所有用该模型的会话。

**裁决与实施（2026-12-01，船长授权用真实凭据做活体验证）**：按修正后的设计**已实施**。

- 纯函数 `lib/context-budget.ts`：`clampContextBudget` 只缩不涨；相对档位 1 / 0.5 / 0.25
  （`budgetForTier`），1 永远是 `null`；`withContextBudget` **克隆**而非就地改写
  （`getModel()` 给的是共享目录对象）。
- 持久化：`SessionMeta.contextBudget`。
- 注入：`startRpcSession` 用 `resolveBranchModel()`（镜像 SDK 的 `getSessionContextSettings`：
  最后一条 `model_change` 或 assistant 消息胜出）解析出模型，克隆后作为**显式 `model`** 传入；
  `applyModelSelection()` 也按新模型窗口重新钳制，覆盖换模型与新会话首次 `set_model`。
- 中途改：`set_context_budget`（idle-gated）落盘后由路由**重建 wrapper**。
  **不用 `setModel()`**：实测它会 `_getThinkingLevelForModelSwitch()`，把用户本会话选的
  推理强度重置回默认——改预算不该顺手改掉推理强度。
- 客户端改完用 **POST `get_state`** 主动重建并取回生效值：**GET 与 `?includeState` 都只读
  活着的 wrapper**，不会启动，靠它们刷新会读到空 state。

**活体验证抓到的真缺陷（单测与 API 探针都看不见）**：缩小 `contextWindow` 会连带**饿死回复**。
pi-ai 的 `clampMaxTokensToContext()` 用同一个窗口算回复预算
（`room = window - input - max(4096, input*0.15)`，再 `max(1, room)`）。实测窗口 4096、输入 ~939
⇒ `max_tokens: 1`，assistant `stopReason: "length"`，回答被截成一个 token。
因此 `MIN_CONTEXT_BUDGET` 定为 **32768**（覆盖 pi 的 4096 安全边际 + 压缩 reserve 16384 + 可用回答），
且抬到下限后若 ≥ 模型窗口则返回 `null`（小窗口模型的诚实答案是「跟随模型」）。
修正后同一活体脚本回答完整（`stopReason: stop`）。

**验收（全部实测）**：
- `test:api` **15aj–15am**：钳制并回报生效值 / **覆盖真的改了 `contextUsage.contextWindow`**
  （524288 vs 声明 1048576）/ 超窗口请求被拒不放大 / 非数值 422。
  负控：删掉显式 model 注入那一行 ⇒ 15ak 变红（窗口仍是 1048576 而 meta 说 524288）。
- **真实模型活体**（deepseek-v4-flash，隔离 agent dir）：同设置同会话，预算 32768 + reserve 32000
  ⇒ 阈值 768 < tokens ~1000 ⇒ **压缩触发**（`compaction` 条目 +1）；取消预算 ⇒ 窗口 1000000
  ⇒ 阈值 968000 ⇒ **压缩不再触发**。这是「提前压缩」的直接观测，不是推断。

**剩余**：无阻塞项。UI 目前只给相对档位（自定义输入未做，`clampContextBudget` 已支持任意值）。

**出处**：2026-12-01 读 SDK 源码实测（`dist/core/sdk.js`、`model-resolver.js`、`agent-session.js`、
`settings-manager.js`、`pi-ai/dist/api/simple-options.js`）+ 隔离 agent dir 的真实模型活体验证。

## 53. 骨架缓存命中时，页面装配仍是一次性同步阻塞（~54ms）

**现状**：0.8.227 的 A 包让**冷扫**分片让路了（51MB 会话：整趟 130ms → 最长连续阻塞 9.1ms），
但**骨架缓存命中**那条路径没有 yield 点。实测（同一份 51MB 会话，instrument = 调用前挂一个
0ms 定时器，看它在调用结束后多久才触发 —— 这个工具比 `setInterval` 统计可靠，
本机第一次用 `setInterval` 测出「0ms」是假绿）：

- 冷扫：`total 184ms`，最长阻塞 **9.1ms**（让路 13 次）✓
- 骨架缓存命中：`total 54ms`，**全部 53.9ms 连续阻塞** ✗

**成因**：`assembleSkeletonPage()` 里对可见页需要的每个 skeleton 做 `pread + JSON.parse(整行)`，
再 `projectProducingMessages()`。这些行里有 4.5MB 的 inline base64 图片（见 §0/§C-1），
`JSON.parse` 要为它们分配 4.5MB 的 JS 字符串，即便紧接着 `applyContextDeferral` 就把它们剥掉。

**触发条件**：只在**已经打开过的会话**（进程内骨架 LRU：16 文件 / 8MB）二次打开时走这条。
54ms ≈ 3 帧，单用户本地工具可接受，所以没有立即修。

**验收**：把 `assembleSkeletonPage` 的条目循环也分片（每条目一个让路点），
用同一个 0ms 定时器 instrument 断言命中路径最长阻塞 < 16ms。

**出处**：2026-12-02 A 包实测（`/tmp/probe-order.mjs`：run0 冷扫 9.1ms / run1 命中 53.9ms）。

## 54. 全新会话的**第一次** `startRpcSession()` 拿不到图片缩放上限（首轮仍可能写 4.5MB 图）

**现状**：图片缩放上限（C-1）的注入点是「解析出会话模型 → 克隆 → 作为显式 `model` 传给
`createAgentSessionFromServices()`」。而 `resolveBranchModel()` 只能从**转录**里解模型
（最后一条 `model_change` 或 assistant 消息），`resolveDefaultModel()` 只读 settings 的默认模型。
一个既没有转录模型、settings 里也没有默认模型的会话，第一次启动时我们**不传 `model`**，
SDK 自己按 `findInitialModel()` 挑一个目录模型 —— 那个模型身上带着 pi-ai 目录数据预置的
`2000 / 2000 / 4718592 / 80`。实测（同一台机器、同一个目录模型）：

- 被 wrapper 重启过一轮之后（pi 在创建时已写入 `model_change`，第二次启动能解出模型）：`1568 / 1MB / 82` ✓
- 未覆盖的那条路径（全新会话第一次启动）：`2000 / 4718592 / 80` ✗

也就是**首轮**仍可能 `read` 出一张 4.5MB 的 inline PNG —— 那正是 51MB 会话的来源。
注入规则本身（只看用户 `models.json` 的声明，忽略目录预置）没问题，缺的是「模型还没解出来」这一刻。

**触发条件**：全新会话（转录里没有 `model_change` / assistant 消息）**且** settings 没有默认模型，
两者同时成立，且只影响**第一次**启动的那一轮。Web UI 建会话会带 `provider`/`modelId`
（`lib/session-create.ts` 随后走 `set_model` → `applyModelSelection()`，覆盖生效），
任何被恢复的会话都能从转录解出模型，所以这条路径在浏览器里不可达；它能被 CLI 建的会话、
脚本、以及 api-smoke 的 fixture（`POST /api/agent/new` 不带模型）走到。

**验收**：一条 15an 等价的探针跑在**真正的全新会话**上（第一次 `startRpcSession`，不重启），
断言 `get_state.modelImageResizeLimits` 是 1MB / 1568px；负控（去掉注入那一行）必须变红。
`test:api` 15an 覆盖不到它：那条探针读的是 15aj 重建过之后的那次启动（见
`scripts/api-smoke.mjs` 15an 的注释）。

**出处**：2026-12-02 C-1 修正实测。进程内 harness（真实 `startRpcSession()` + `POST get_state`，
隔离 agent dir）：目录模型首启 `2000/4718592/80`，重启后 `1568/1000000/82`；
负控去掉 `withImageResizeLimits()` 调用后重启路径回到 `2000/4718592/80`。

## 55. 生产审计门禁红了两轮而台账说它绿；`overrides` 能悄悄把 SDK 的精确钉版降级

**现状（2026-12-02 已修，留档是为了记住它怎么红的）**：`node scripts/audit-prod.mjs`
在 0.8.227 上 `exit 1`，4 条未豁免 advisory：`GHSA-37G9-W4HG-H9QR`（`ws` 8.0.0–8.22.2，
无界 pong 导致内存耗尽）、`GHSA-CF2H-PXJQ-68XW` / `GHSA-C859-JR93-M5J4` /
`GHSA-HQMV-QGP3-JX75`（`minimatch` 7.4.0–11.0.7）。而 `NEXT-SESSION-HANDOFF.md`、
`00-context-primer.md`、`AGENTS.md` 三处首读文档都写着「通过，1 allowlisted / 0 blocking」。
`release-preflight.yml` 跑的就是这个脚本，所以 main push 与发版链一起红。
**这不是「门禁太严」，是台账与门禁脱钩**：advisory 数据在 registry 上随时会新增，
手写结论不会因此变红，只有真的跑一遍才知道。

**修法（顺序即优先级）**：

1. **有真修法就直接修**：`ws` 是本仓的**直接依赖**（只有 `bin/annovibe-im-gateway.js:300`
   的 client 用法，所以服务端 pong 那条路径不可达 —— 但门禁按 advisory id 判，不讲可达性），
   升 `^8.23.1` 即可，`npm audit fix` 也判定无破坏性变更。
2. **被 SDK 精确钉住时用同 major 的 `overrides`**：`minimatch` 由 pi-coding-agent 1.7.0
   精确钉在 `11.0.3`，三个 advisory 的修法是 `11.0.8` / `11.0.10` —— **同 major 的 patch**，
   `minimatch` / `Minimatch` 两个入口的语义不变（`model-resolver.js` 用前者，
   `tools/find.js` 用后者）。在 `package.json` 加 `overrides: { "minimatch": "11.0.10" }`。
   `AGENTS.md` 里那条「不要给 minimatch 加 overrides」已改写：禁的是**跨 major**，
   同 major patch 需要实测（本次：全量 `npm test` + 直接调用两个入口 + 装上的版本断言）。
3. **顺手把已经变成「降级」的 override 删掉**：`undici: 8.12.3` 是 SDK 1.4 时代留下的，
   1.7.0 已经钉 `8.12.4` —— override 优先级更高，于是**悄悄把 SDK 的选择降了一级**，
   而 `npm ls` 只显示 `overridden`，没有任何门禁会红。删除后装回 8.12.4。

**新守卫（`lib/sdk-pin.test.mjs`，+2 例）**：

- 装上的 `minimatch` >= 11.0.8（读 `node_modules/…/package.json`，**不是**读 SDK 的声明 ——
  声明仍是 11.0.3，只读它就会得到「>= 11.0.1」的假绿）；
- **任何 `overrides` 都不得低于 SDK 用精确版本声明的同一个包**（同版或更高允许，
  高于它正是 minimatch 那条的形态）。负控实测：把 `undici: 8.12.3` 加回去，该用例恰好变红。

**仍未关闭的部分**：加一个新 `overrides` 时「必须实测」这件事仍然是人的纪律，
没有门禁能证明 override 没有改变 SDK 的行为（只能证明版本关系）。
`docs/tech-debt.md` §25/§36 是同一类「跨进程/跨版本互斥靠纪律」的债。

**触发条件**：再出现一次「台账说绿、跑一遍是红」；或 pi SDK 真的发布钉 `minimatch >= 11.0.8`
的版本（那时删 override，改回依赖 SDK 自己的钉版）。

**验收（已满足）**：`node scripts/audit-prod.mjs` 绿（1 allowlisted / 0 blocking）；
`npm test` 1509；`npm ls undici minimatch ws` 显示 8.12.4 / 11.0.10 / 8.23.1。

**出处**：2026-12-02 全仓 review 的门禁实测（本机 `node scripts/audit-prod.mjs` → exit 1）；
CHANGELOG 0.8.140 记着 `undici: 8.12.3` 是随 SDK 1.4.0 一起加的。

## 56. 文件根的「唯一例外」把 `~/.pi/agent` 也放进了可达范围（已修，2026-12-02）

**现状（已修）**：AGENTS.md 一直写着不变量「`lib/file-access.ts` 的 roots 不含 `~/.pi/agent`」，
依据是「加进去会让 `auth.json` / `models.json` 能通过 `/api/files` 读出」。但**根不是唯一入口**：

- `POST /api/projects`（选择器 / `{create:true}`）→ `upsertProject()` → `allowFileRoot(cwd)`，
  **没有任何 deny-list**；`allowFileRoot` 还是永不过期的 `globalThis` Set；
- 只要有一个项目的 cwd 是 `$HOME`（或任何 `~/.pi/agent` 的祖先），`~/.pi/agent/auth.json`
  就已经在某个允许根里了 —— 不需要任何额外动作；
- 后果是 `/api/files` 能读 `auth.json`（各 provider 的 API key / OAuth token）、
  `web-auth.json`（bcrypt hash，可离线爆破）、`models.json`；写入面同理（`file-tree/write`）。

对「单用户本机工具」这是同一个用户的文件，风险有限；但对密码保护的共享实例，一个 cookie
就能把主人的 provider 凭据与口令哈希拿走。

**修法（分层，都在访问层，不在路由里）**：

1. `lib/path-security.ts` 新增 `isPathWithinAgentDir(target, agentDir)`：纯函数，参数化 agentDir，
   先词法判定，再走 `resolveNewPathCanonical()` + `realpathForSecurity()` 的核语义
   （根内的符号链接指向它、以及「父目录是链接 + 新文件」都拦得住）；
2. `lib/file-access.ts` 的六个出口统一在**最前面**拒绝（四个 `is*Allowed`、
   `canonicalizeAuthorizedWritePath`（抛 `ProjectAccessDeniedError`）、`isProjectCwdAllowed`），
   `assertProjectWriteAllowed` 额外校验 cwd 与每个写入目标；`allowFileRoot()` 直接忽略它；
   `isAgentDirTarget()` 同时拒绝 `PI_CODING_AGENT_DIR=~/...` 的**展开形式**（`resolveAgentDir()`
   返回字面量，SDK 会展开波浪号，只判字面量等于漏掉真实目录）；
3. `POST /api/projects` 对 agent 目录回 **403**：接受它只会得到一个空树 + 一串 403；
4. `/api/file-index` 用同一子树的词法过滤，否则 `@` 菜单会列出 `/api/files` 拒绝的路径名。

**验收（已满足）**：`lib/file-access.test.mjs` +4 例 —— 父目录作根时 `auth.json` /
`web-auth.json` 仍被拒（并带正控：同级 `notes.txt` 仍可读）、根内符号链接与「链接父目录下的
新文件」被拒、`allowFileRoot(agentDir)` 不入集、cwd 是 agent 目录时 `isProjectCwdAllowed` 为
false 且 `assertProjectWriteAllowed` 抛错；`npm run test:api` 15y 断言 `POST /api/projects`
回 403。负控实测：把 `isAgentDirTarget()` 改成恒 `false`，新增的 4 条全红（其余仍绿）。

**连带发现（两个 fixture 都踩到，都改了）**：`scripts/api-smoke.mjs` 与 `scripts/ui-fixture.sh`
原来把**项目**建在 agent 目录**里面**（`mkdtemp(PI_CODING_AGENT_DIR + "/cwd-a")`），只是为了
「一个临时根装下所有东西」。加 deny 之后第一次跑 `test:api` 就是 **132/137**：15q/15t 的
`?cwd=` 与 19d–19f 的文件树断言全部变红 —— 幸好它们变红，因为**另一条路是静默变绿**
（若这些断言期待 403，路径被拒会让「越界被拒」因为错误的原因通过，那是最难发现的一类退化）。
两个脚本都改成 `sandbox/agent` + `sandbox/cwd-*`（`UI_FIXTURE_PROJECTS`，默认
`${UI_FIXTURE_DIR}-projects`），`release-preflight.yml` 的清理同步。实测：`test:api` **137/137**，
`smoke:ui` **104/104**、`--many 300` **107/107**。

**未覆盖**：`GET /api/projects/browse` 仍会列出 `~/.pi/agent` 的**目录名**（选择器必须能浏览
任意位置，这是设计上的例外）；列名不泄露内容，且选它已被 403 拦住。`auth.json` 里的凭据
在 `~/.pi/npm` 之类的**兄弟**目录里仍有变体（包缓存），但那是第三方代码，不是本模块能定义的边界。

**出处**：2026-12-02 全仓 review（读到 `POST /api/projects` 的 `allowFileRoot` 调用链，
与 AGENTS 的不变量直接矛盾）。

## 57. `get_tools` / `get_commands` 的迟到响应没有会话归属复检（已修，2026-12-02）

**现状（已修）**：`hooks/useAgentSession.ts` 的 `loadTools(sid)` 与 `loadSlashCommands(sid)`
在 `await sendAgentCommand(...)` **之后**直接写 state，不校验 `sessionIdRef.current === sid`。
`SkillsConfig` 的 `saveError` 出过一模一样的缺陷（§35），修法也一样。

**为什么不是显示错**：`toolPreset` + `memoryTools` 经 `getPromptToolNames()` →
`mergePresetAndMemoryTools()` 直接成为**下一次 prompt 的 `toolNames`**（以及
`POST /api/agent/new` 的 `toolNames[]`）。切 A→B 时 A 的 `get_tools` 比 B 的晚回来，
B 就以 A 的权限集合运行，且不会自愈（B 的响应早已写过了）。

**同一条链上还有一个更实的**：挂载流程 `await loadTools(session.id)` 之后到
`connectEvents(session.id, { replay: true })` 之间没有复检 —— 用户在 `get_tools` 期间切到 B
时，effect cleanup 刚 `disconnectStream()`，这段代码又把 **A 的 SSE 接回来**，界面却是 B。
两处都补上 `if (sessionIdRef.current !== sid) return;`（与 `reconcileAgentState` 同一判据），
`loadSlashCommands` 的成功与 `catch` 两条路都要复检（否则一次迟到失败会清空当前菜单）。

**验收**：`lib/session-switch-guards.test.mjs` 3 例源码守卫（没有 DOM 测试环境；
`hooks/` 的单测为零，这正是「删掉一行守卫、全绿」的形态）。负控实测：把
`if (!tools || sessionIdRef.current !== sid)` 改回 `if (!tools)`，第 1 条恰好变红。

**仍未覆盖**：这是一组**接线**守卫，不是行为断言 —— 它能证明那行代码在，不能证明竞态真的不会
发生。真正的行为测试需要一个能控制 `get_tools` 解析时序的 React 测试环境，
见 `docs/tech-debt.md` §1（组件层测试的边界）。

**出处**：2026-12-02 全仓 review 读 `hooks/useAgentSession.ts:1039-1060` 与 `:2018-2024`。

## 58. 持久投影索引只增不删，且反向查找是全表扫描（已修，2026-12-02）

**现状（已修）**：`lib/session-projection-cache.ts` 的 `<agentDir>/session-projections/index.json`
只在 `invalidateProjection()` 时删条目，而它只被 `DELETE /api/sessions/[id]` 调用 ——
`pi` CLI 删除、手工 `rm`、换机器都不会触发。本机实测 **757 条 / 833 KB，其中 1 条文件已不存在**。
两处代价：

1. **整份 JSON 在请求路径上同步 parse**（首次访问），每次变更再同步 `stringify` + `writeFileSync`
   —— 5000 会话 ≈ 5.5MB，万级会明显阻塞事件循环；
2. `findProjectionPathsById()` 每次 `Object.entries` 全表扫描，而它是 `resolveSessionPath()`
   的冷启动快路径（`lib/session-reader.ts` 的 `projectedPath` 分支）。

**修法**：

- `writeIndex()` 落盘前做一次**按次有界**的清扫（`MAX_PRUNE_CHECKS_PER_WRITE = 256` 次
  `existsSync`，用轮转游标 `pruneCursor` 保证多遍能覆盖全表）；写盘本来就要重建整份字节，
  清扫是搭车，不会变成请求路径上的目录扫描；
- `sessionId → paths[]` 改为**派生**索引（`byId`，只在内存里，`entries` 仍是唯一真源；
  任何写/删/清扫都把它置 null 后懒重建），冷查找从 O(n) 变成一次建表 + O(1)；
- 新增 `flushProjectionCacheForTests()` —— 与 `clearSessionEntriesCacheForTests` 同一种
  测试缝（等 2 秒防抖的测试比这贵得多）。

**验收**：`lib/session-projection-cache.test.mjs` 3 例 —— 同 id 多路径都返回 + 覆盖写换 id +
`invalidate` 立刻消失 + identity 栅栏（size 改一位就不命中）；已删除文件的条目在写盘时消失而
活条目保留；**一次 flush 最多清 256 条**（300 条伪造条目第一遍不可能清完，第二遍继续推进）。
负控：把 `pruneMissingEntries` 调用改成 `const removed = 0`，第 2／3 条恰好红。

**仍未覆盖**：索引仍是「整份重写」，没有按需分片。触发条件不变 —— 单机会话数到万级、
或 `bench:session-open` 的冷开时间被这份 parse 拖起来时，再考虑按目录分桶。

**出处**：2026-12-02 全仓 review（本机 `~/.pi/agent/session-projections/index.json` 实测
757 条 / 833KB / 1 条悬空）。

## 59. IM 的配置写盘不是原子的（已修，2026-12-02）

**现状（已修）**：`lib/im/config.ts` 的 `writeJsonFile()` 用裸 `writeFileSync`，服务
`<cwd>/.annovibe/im.json`、`im-sessions/<sha1>.json`，以及 `clearProjectImSecrets()` 的
`writeFileSync(path, "{}")`。凭据文件（`im/gateway.json`、`im-secrets/*.json`）一直走
原子的 `writePrivateJsonFile()` —— 所以这不是「没想到」，是**同一份文件家族里两种写法**。
`writeFileSync` 先截断再写：进程死在中途留下半份 JSON，而 `readJsonFile()` 把解析失败当成
「没有配置」，于是项目 IM 绑定与配对状态静默消失，用户只看到「需要重新配对」。

**修法**：`writeJsonFile()` 改 `writeFileAtomicSync(path, json, 0o600)`，清空改
`writeFileAtomicSync(path, "{}")`。**显式 0600** 而不是让它继承 umask：`im.json` 里有
pairing code（能把一个 IM 用户绑进项目的凭据），`im-session.json` 里有内部 session id；
文件头注释里那句「safe to commit」是旧的 —— `.gitignore` 早就把 `/.annovibe/` 当成
「可能含配对码的运行时配置」忽略了，注释随之改正。

顺带：`lib/im/*.ts` 之间的相对 import 原来没有扩展名（`../atomic-file`、`./paths`），
`node --experimental-strip-types` 解析不了 —— 整个 `lib/im/` 因此**无法被单测导入**。
`lib/im/` 与它链上的 `lib/projects.ts` 已补 `.ts`（与 AGENTS 记的「值导入必须带扩展名」一致）。
全仓还有 86 个文件是这种写法，没有顺手扫（那是另一个 commit，且会与在飞的工作冲突；
`lib/**` 里被单测导入的模块早已带扩展名，所以今天不影响 `npm test`）。

**验收**：`lib/im/config.test.mjs` 4 例 —— `im.json` 落盘是完整 JSON、权限 0600、
无 `.tmp` 残留、覆盖写保留其它字段；`im-session.json` 同样；清空 secrets 写的是合法 `{}`
而不是空文件；半份 JSON 读成 `null`（前提验证）。负控：把 `writeJsonFile` 改回
`writeFileSync`，第 1／2 条恰好红（664 且 .tmp 不保证）。

**出处**：2026-12-02 全仓 review；`lib/im/` 的 import 扩展名问题在写这条测试时被
`ERR_MODULE_NOT_FOUND` 直接顶出来。

## 60. 外部应用的子进程会变成孤儿；端口探测与 spawn 之间有 TOCTOU（已修一半）

**现状**：`lib/external-app-manager.ts` 用 `spawn()` 起 h5adexp / R `stexp` 两个本地服务。
原来只有 `stopExternalApp()` 会杀它们，**进程自己退出时什么都不做** —— `next start` 被
SIGTERM / Ctrl-C 停掉之后，这些子进程继续占着端口和内存，而它们的注册表（`globalThis`）
随进程消失，UI 再也看不到它们，只能 `ps` 手动清。另外 `findFreePort()` 是
「listen(0) → 取端口 → close」，`spawn` 发生在 close **之后**，并行启动两个应用（或外部
进程同时抢）可能选中同一个端口，子进程起来就 `EADDRINUSE` 死掉。

**修法**：

- `process.once("exit", killAllChildren)`（`ensureExitHooks()`，每次 start 确保装一次）——
  正常退出与「有 handler 的 SIGTERM」都会经过它。**故意不注册 SIGINT/SIGTERM 监听器**：
  注册会去掉 Node 对该信号的默认终止，`next start` 自己也有 handler，为省一个子进程换来
  一个不响应的服务是更坏的交换（`lib/external-app-lifecycle.test.mjs` 把这条决定钉住了）；
- 端口被抢时按次重试（`MAX_START_ATTEMPTS = 3`），触发条件**只看本次尝试的日志**
  （`app.logs.slice(logStart)`）—— 累计日志里的旧 `EADDRINUSE` 会让重试条件永远成立；
- 两次尝试共用同一个 `app` 对象，所以每个 child 事件都先过 `childStillOwns(app, child)`：
  被放弃那次的迟到 `exit` 否则会把新一轮的 `running` 改写成 `error`；
- `stopExternalApp()` 用 **child 的** `exitCode`/`signalCode` 判断是否真的退出（`pid` 会被
  回收/复用），SIGKILL 之后仍活着就报 `error`，不再无条件写 `stopped`。

**仍未覆盖（触发条件：收到一次真实孤儿报告，或某台机器 OOM 后端口被长期占用）**：
`SIGKILL` / OOM 杀死本进程时**没有任何 handler 能跑**，子进程仍然会活下来。真正的解法是
子进程侧的死因感知（Linux `PR_SET_PDEATHSIG`，需要原生模块）或启动时按持久化的 pid 文件
回收上一轮的残留 —— 两者都比这一轮的范围大，先留档。

**验收**：`lib/external-app-lifecycle.test.mjs` 4 例源码守卫（这套路径每条都要 spawn 真实
进程，CI 里 h5adexp 与 R 都不存在，所以这是接线守卫而不是行为断言）。负控逐条实测：
删掉 `process.once("exit")`、把 `slice(logStart)` 改回整份日志、删掉某个 handler 的
`childStillOwns`、把 SIGKILL 后的 `error` 改回 `stopped` —— 各自恰好一条变红。

**出处**：2026-12-02 全仓 review（读 `startExternalApp` / `stopExternalApp` / `findFreePort`）。

## 61. 手动压缩期间的发送有两种互不一致的错误行为

**现状**：独立手动压缩（`/compact`）期间发消息有两种错误行为，稳态是②（`trackBusy("compact")` 立即
`notifyRunningChange()`，`lib/rpc-manager.ts:1741` ⇒ running-feed 推送 ⇒ `running_feed_start` reconcile，
`hooks/useAgentSession.ts:2127-2129` ⇒ `agentRunning=true`；①只是初始竞态窗口）：
① `agentRunning` 尚 false：走普通 `type:"prompt"` ⇒ `isBusy()`（含 `isCompacting`，`rpc-manager.ts:435-437`）抛
`SessionBusyError` ⇒ 409 ⇒ 客户端一律解释成「另一个 tab 抢了 run」（`hooks/useAgentSession.ts:1541-1552`）——
用户在同一 tab 里既没开第二个 tab、也没在跑任何东西，这句话是假的；
② `agentRunning=true` 后 `ChatWindow` 接上 `onSteer`（`components/ChatWindow.tsx:532-533`），发送改走 `steer`，
而 SDK 的 `steer()` **没有压缩门**（`dist/core/agent-session.js:1875-1890` / `:1918-1929`）⇒ 静默排进 steering 队列，
等用户**下一次** prompt 起的 run 才作为「第一轮之后的注入」投递。
另：`set_auto_compaction` 已实现（`lib/rpc-manager.ts:1299`）但**零调用者**，自动压缩无法从 UI 关闭。

**触发条件**：独立手动压缩期间发一条消息（任一路径），或有人去找「关掉自动压缩」的入口。

**验收**：独立手动压缩（`busyOperations.has("compact") && activePromptRunId === null`）期间的提交被客户端持有，
在 **compact POST 落定 / reconcile `running=false`** 后经**正常** `handleSend` 投递（零 `type:"prompt"` / `type:"steer"` POST
直到落定；`agentRunning` 两种取值下都成立；**不挂 SSE `compaction_end`** —— 它在 `inner.compact()` 返回前就发出，
早于 `trackBusy` finally，此刻 flush 会撞 409）；**run 内自动压缩的 steer 不被误伤**（仍 200 正常排队）；
`SessionBusyError` 带 `reason: "compacting" | "running"`，只有 `running` 走「另一个 tab」分支，独立手动压缩中的
`steer` / `follow_up` 也回 409 `compacting`；「关掉自动压缩」要么有 UI，要么写成产品决定。
方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P1（证据与审核轨迹见同目录 comparison 稿）。

**出处**：2026-12-05 三方压缩对比（annovibe / pi-web / dsh）+ v2 设计审核。

## 62. 压缩的可观测性缺三块：重试、成本、不收缩

**现状**：① SDK 1.8 会发 `summarization_retry_scheduled` / `_attempt_start` / `_finished`
（`dist/core/agent-session.d.ts:93-106`、`agent-session.js:3199-3213`），annovibe **一个都不处理**；
`projectClientEvent()` 对未知事件透传（`lib/agent-event-wire.ts`），所以这是**纯客户端缺口**，退避期间只显示「压缩中」。
② `hooks/useAgentSession.ts:574-586` 的 `sessionStats` 只累加 `role==="assistant"` 的 usage，且遍历的是
**投影后、分页加载的** `messages`，三个症状叠加：漏算每一次摘要调用（`CompactionEntry.usage` 在 SDK 有，
`session-manager.d.ts:53`；本仓 `lib/types.ts:173-180` 连字段都没有）+ 压缩把被摘要历史移出投影 ⇒ **计数回落**
+ 分页窗口外的更早历史不算（pi-web `lib/session-stats.ts:116-138` 注释记着同一条教训）。
③ 摘要不收缩时无任何提示；且**不能做成「拒绝」**：`appendCompaction` 在结果返回前已落盘
（`agent-session.js:2432` → `:2435` 才算 `estimatedTokensAfter`），事后 throw 是谎报失败；before（usage 锚定）
与 after（chars/4 高估，`compaction.js:198-200`）计量单位也不一致。

**触发条件**：压缩遇到 provider 退避；有人用「会话消耗」算成本；一次摘要没有真正缩小上下文。

**验收**：三条重试事件进 `lib/agent-event-model.ts` 的 reducer（无需改服务端 wire），并在 `compaction_end` 一并清空；
重试信息显示在 `ContextBreakdown` 面板内（单一压力面）；`sessionStats` 统计基准改为**全量 entry**
（含 compaction / branch_summary / usage），压缩前后总数**单调不减**、不随分页窗口变化（用例断言）；
「不收缩」默认路径**只报告不拒绝**，真正的 pre-append 收缩门只在 P4 扩展路径实现。
方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P2。

**出处**：2026-12-05 三方压缩对比 + v2 设计审核。

## 63. 没有「不花模型调用」的先行裁剪

**现状**：工具结果文本只能靠摘要消化。annovibe 唯一的预算是 SSE 帧上的内联图像上限
（`MAX_INLINE_IMAGE_CHARS` 256 KiB），那是**传输**预算，不影响 `shouldCompact`。dsh 有一层确定性裁剪
（`compaction-tool-result-pruner`）：先裁，若因此降到阈值以下就**完全跳过摘要**。
本项**前置依赖 §38**：写 `context_edit` 是 SDK 认可的降压力手段（`compaction.js:152-157` 对它失效 usage 缓存，
`getContextUsage()` 与 `shouldCompact` 看同一投影），而显示路径目前不应用 `context_edit`；§38 落地必须区分
`replacement: null`（省略，跟随投影）与 `replacement: {content}`（替换，仍显示原文 + 徽章），否则被裁剪内容的原文会从 UI 消失。
写路径已核实可行：`_applyBoundaryDrafts` 处理 `context_edit` draft（`agent-session.js:661-662`），
`appendContextEdit` 接受 `toolResult` 目标（`session-manager.js:1019-1021`）；`ctx.sessionManager` 是 Readonly，只能走 boundary draft。

**触发条件**：长会话里工具结果文本占当前 context 的比例被测得 **≥ 25%**（先测；< 25% 收益不足，不做）。

**验收**：`planToolResultPrune()` 纯模块 + `ANNOVIBE_TOOL_RESULT_PRUNER`（`off` / `dry-run` 默认 / `enforce`）；
首批只覆盖纯读工具（`read` / `grep` / `find` / `ls`，`bash` 可能有副作用不可重跑，不在首批）；dry-run 不写 entry；
`enforce` 下 `get_state.contextUsage.tokens` 相比 `off` 同场景**下降**（探针须在助手回复后读 ——
`getContextUsage()` 在最新 compaction 后尚无助手回复时返回 `tokens:null`，`agent-session.js:3644-3652`），
显示仍是原文 + 「已裁剪」徽章。方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P3。

**出处**：2026-12-05 三方压缩对比 + v2 设计审核。

## 64. ~~本地免鉴权端点没有一等表达~~ ✅ 已实现（2026-12-15）

**核实结论（动手前必须先问的那一问，已答）**：pi **没有**免鉴权模式——`pi-ai` 的
`getClientApiKey()`（openai-completions）要求非空 `apiKey` 或一个 `authorization` header，
否则抛 `No API key for provider`；`authHeader` 标志只控制 Bearer 形状，不是跳过鉴权。
对空 key 的 provider，`ModelRuntime.getAuth()` 返回 `undefined`（契约测试第二例钉住）。
所以这是「包装」而非「SDK 层约束」：本地端点（ollama / vllm）会忽略 bearer token，
写一个占位 key 就能走通。

**已落地的实现**：
- `lib/model-wizard.ts`：`NO_AUTH_PLACEHOLDER_KEY = "unused"`（沿用 pi 自家 `getClientApiKey()`
  在有 authorization header 时返回的同一个占位值）+ `resolveWizardApiKey(apiKey, noAuth)`。
- `components/ModelWizard.tsx` 步骤①：复选框「无需鉴权（本地端点，如 ollama / vllm）」——
  勾选后 key 输入框禁用清空、提示如实写「将写入占位 key「unused」…pi 要求非空 key，
  无真正的免鉴权模式」；测试队列与 `onImport` 均用 `effectiveApiKey`。
- `components/ModelsConfigFields.tsx`：`SecretTextInput` 补 `disabled` 属性。
- 契约测试 `lib/no-auth-key-contract.test.mjs`（用装好的 SDK 验证）：占位 key 能被 pi 干净
  加载且 `getAuth` 解析为字面量 key；无 key 的 provider 解析为 **undefined**（若未来 pi 允许真空
  key，这一例先红，提醒把这层包装收掉）。
- `lib/model-wizard.test.mjs` +1（`resolveWizardApiKey`）；`smoke:ui` +2（勾选禁用/提示 /
  导入后编辑器 payload 为 `unused`）；负控：复选框 `onChange` 置空 → 恰好这两条红。

**触发条件**：已实现（由用户下令「继续 P4」触发）。
**不借鉴**「改连接强制重填 Key」——本仓按 provider 名沿用凭据对中继切换是期望行为
（`lib/models-config-secrets.ts` 语义），强制重填是倒退。

**出处**：Qoder 规格书 S3 字段 4；2026-12-15 借鉴方案 v2 P4a（`docs/plans/2026-12-15-qoder-model-settings-borrowings-v2.md`）。

## 65. ~~`enabledModels` 的可见性没有可视化写入口~~ ✅ 已实现（2026-12-15）

**现状**：`enabledModels` 是 glob/fuzzy 文本（`lib/model-scope.ts`），普通用户不可发现；不匹配的 pattern
回退全量并返回 `modelScopeWarnings`。Qoder S1/S8 用 per-model 显示开关（写入偏好）+「至少保留一个可见且可用模型」
约束表达同一意图。本仓没有等价的可视化写入口。

**触发条件**：用户反馈「隐藏某些模型」需求 ≥1 次真实出现。（2026-12-15 由用户「继续 P4」触发实施。）

**已落地的实现**：
- `lib/model-visibility.ts`（纯逻辑，11 单测）：`enabledModels` **没有排除语法** → 任何切换把当前
  可见集合**物化为显式 `provider/id` 列表**（保留 `:level` pin）；隐藏最后一个被拒（`last-visible`）。
  UI 如实告知「之后新增的模型默认不可见」。
- `GET/PUT /api/models/visibility`（session 类，`lib/api-auth.test.mjs` 强断言）：GET 新鲜读（不走 60s
  缓存，glob 手改立即反映）；PUT 用 `SettingsManager.setEnabledModels` + `flush()` + `drainErrors()`
  只写 `enabledModels` 字段（SDK 自己的文件锁 + merge 写），写完 `invalidateModelsCache()`；
  项目级 `.pi/settings.json` 的 `enabledModels` 覆盖全局时 409 `MODEL_VISIBILITY_PROJECT_OVERRIDE`
  （不写一份没效果的全局值）。无 revision fence（§65 已裁定不复用 models-config 的）。
- `loadModels` 从 `app/api/models/route.ts` 抽到 `lib/models-load.ts`（同一份清单不漂移），
  `includeVisibility` 选项仅 visibility 路由传，`/api/models` 响应形状不变。
- `components/ModelVisibilityDialog.tsx`：composer 模型菜单底部「模型可见性…」打开；开关即存；
  当前规则 / 告警 / 逐模型复选框（最后一个可见项的勾选禁用）。
- 探针 `test:api` 15au ×6（鉴权 / GET 全可见 / PUT 隐藏 + 预热缓存后 /api/models 反映 / 全关 422 /
  重新打开还原 / 项目级 glob 读侧反映 + 写侧 409）；smoke ×2（对话框打开列表 / 勾选 PUT 回显）。
  负控：删 `invalidateModelsCache()` → 恰好 PUT-hides 那条红；断接线 → 冒烟对话框等待超时。

**设计难点（已答）**：① 手改 glob 后开关态正确反映（读侧走同一 SDK resolution）；开关写入会覆盖
  已有 fuzzy/glob pattern——**物化为显式列表并告知**（不试图保留 glob）；② 全关被拒（纯函数 + 服务端
  422 + UI 禁用三重）；③ 写 settings.json（非 models.json）走 SDK SettingsManager 而非 models-config
  revision fence + `invalidateModelsCache()`。

**出处**：Qoder 规格书 S1/S8；2026-12-15 借鉴方案 v2 P4b。
