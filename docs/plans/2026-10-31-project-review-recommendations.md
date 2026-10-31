# AnnoVibe 全仓 Review 建议（2026-10-31）

> **目的**：全仓架构/质量审查结论，写成可施工的建议债单（只建议，本会话不改实现）。  
> **审查对象**：`main` @ `0.8.159`（`a3047cb` / 其后 `20d0fa0` audit allowlist；与 `origin/main` 一致）。  
> **关联**：`AGENTS.md`、`docs/adr/0001`–`0004`、`docs/component-split-plan.md`、`docs/roadmap-0.9.md`（顶部基线已滞后）、历史全面 review `docs/plans/2026-10-29-comprehensive-review*.md`（v1–v3 施工已关闭）。  
> **本轮验证**：`npm test` **592/592**；`node scripts/audit-prod.mjs` 通过（1 条 minimatch allowlist）；`tsc`/lint 未在本轮全量重跑（以 CI `release-preflight` 为准）。`test:api` / `smoke:ui` 以 CHANGELOG 0.8.159 记录为准（39/39、33/33），本轮未重跑生产构建。

---

## 1. 总评

AnnoVibe 是**不变量驱动**的本地 Agent Web UI：安全与会话正确性有 ADR、集中实现、单测 + API/UI 冒烟 + CI。0.9 工作包 A–G 已关闭；0.8.146–0.8.159 连续加固说明工程纪律健康。

**当前最大问题不是「架构错了」**，而是：

1. **交接文档仍停在 `0.8.152`**，会误导后续 session（重复做已完成包、漏读 0.8.153–159）；
2. **巨型模块在拆分后又回涨**（尤其 `ModelsConfig`）；
3. **高回归价值路径尚未进冒烟**（fork / in-session branch / file-tree symlink HTTP）；
4. **依赖 audit 叙事过时**：prod 门禁已改为 allowlist 脚本；全量树仍有 mermaid→DOMPurify critical 等需 triage。

在不动安全内核与 SSE 归约的前提下，按风险做增量债务清理即可；**不宜全面重写**。

---

## 2. 证据快照

| 项 | 值 |
|---|---|
| 版本 | `0.8.159`（`package.json`） |
| pi / next | `1.4.0` / `16.4.3` |
| `npm test` | **592** pass / 0 fail（本轮实测） |
| prod audit | `scripts/audit-prod.mjs`：**通过**（allowlist `GHSA-G3HV-75WG-M249` minimatch，传递自 pi-coding-agent / pi-kernel-plot） |
| `npm audit --omit=dev` | 3 moderate（同上 minimatch 链；无直接 fix） |
| 全量 `npm audit` | critical 1（`dompurify`，mermaid 链）+ high 若干（brace-expansion、js-yaml、linkify-it、pdfjs-dist、postcss、browserslist…，多数在 dev/传递树） |
| `test:api` / `smoke:ui` | CHANGELOG：39/39、33/33（0.8.159）；本轮未重跑 |
| 巨型模块行数（本轮 `wc -l`） | `ModelsConfig` **2569** · `useAgentSession` **2283** · `ChatInput` **2253** · `rpc-manager` **1927** · `SessionSidebar` **1450** · `AppShell` **882** · `ChatWindow` **853** |
| fork 后 destroy | `lib/rpc-manager.ts` `case "fork"` 末尾仍 `this.destroy()`（约 L991）——与 AGENTS 不变量一致 |
| `lib/rpc-manager*.test.mjs` | **不存在** |
| ui-smoke 含 fork/branch | **否**（`scripts/ui-smoke.mjs` 无匹配） |
| api-smoke 含 file-tree delete/rename | **否**（`scripts/api-smoke.mjs` 无 `file-tree`） |

文档漂移：

| 文件 | 仍写 | 实际 |
|---|---|---|
| `docs/prompts/00-context-primer.md` | `0.8.152`、434 测例、`test:api` 26 | `0.8.159`、592、39 |
| `docs/NEXT-SESSION-HANDOFF.md` | 同上 +「tag 待 CI」 | 已到 159 且与 origin 同步 |
| `docs/roadmap-0.9.md` 顶部 | A–G 刚关、152 待发版 | A–G 早已关；后续应另开债单或指向本文 |
| `AGENTS.md` Next Work | 仍指向 roadmap A–G / prompts 05–11 | A–G 完成；下一步应是本文 R0–R6 |
| `docs/component-split-plan.md` | 「下次抽 format-tokens」 | `lib/format-tokens.ts` 已在用（0.8.157 一带） |

---

## 3. Findings

### 3.1 Critical（运营级 — 无活跃安全洞）

抽样未发现**正在破坏**已记录安全/会话不变量的活跃代码缺陷（`classifyApiPath`、file-access/realpath/entry ops、fork 后 `destroy()`、`entryIds` 同源、delta-only SSE 与 AGENTS traps 一致）。10-29 全面 review 的 P0/P1（reveal、auth fail-closed、SVG/HTML 等）已合入 0.8.148+。

| ID | 项 | 严重度 | 说明 |
|---|---|---|---|
| C1 | 交接基线严重滞后 | **Critical（运营）** | 新 session 会按错误前提开工。**最小改法**：刷新 handoff / primer / roadmap 顶部 / `AGENTS.md` Next Work（版本、门禁数、下一步指向本文债单）。 |

可降为 Important，但仍建议下一会话第一件事做完。

### 3.2 Important

| ID | 项 | 风险 | 建议 |
|---|---|---|---|
| I1 | 巨型模块回潮 | 回归面大、难审、易再引入 hook 身份不稳定类 bug | `ModelsConfig`（headers/凭据 UI）优先按职责再拆；`ChatInput` / `useAgentSession` / `rpc-manager` 仍巨。**禁止**为行数拆散 `handleAgentEvent`。`MessageList`/`AppToolbar` props 穿透优先于再砍 `AppShell` 行数。 |
| I2 | `rpc-manager` 无对应单测 | fork/`destroy`、preflight、queue、`projectClientEvent` 靠集成与人工 | 抽可测纯逻辑（event 投影、busy 门闩、fork 返回契约）加最小单测；不必 mock 整个 AgentSession。 |
| I3 | 冒烟覆盖缺口 | 高价值路径回归靠手工 | **ui-smoke**：补 fork、in-session branch（`navigate_tree`）；可选 compaction / deferred media。**api-smoke**：补 file-tree delete/rename **symlink 逃生** HTTP 级 4xx；可选 `ANNOVIBE_TRUST_PROXY_HEADERS` 关时 XFH 不改变同源结果。 |
| I4 | 依赖 audit 叙事与 triage | 文档仍写「audit 0」会误导；全量 critical DOMPurify 在模型输出渲染链上 | 文档统一写「`audit-prod.mjs` + allowlist」；prod 3 moderate 保持 allowlist 并跟上游；**单独 triage** mermaid→DOMPurify（及 pdfjs-dist high 若 PDF 预览会走到）。升依赖后必须跑 widget + markdown smoke。 |
| I5 | `models.json` 的 `!cmd` | 已认证用户 → 服务端 `execFileSync` | `lib/model-config-value.ts`：只解析**磁盘**值；请求体字面量不 exec（正确）。保持 ADR/手册显式 + 回归「请求体 `!…` 绝不执行」。 |
| I6 | Accepted risks 仍锋利 | 误把例外「修掉」或扩展路径漏分类会复现 ADR-0004 类事故 | 项目 picker / 部分 IM 路径故意绕过 roots；无密码 LAN；discovery 允许私网（有 link-local 黑名单）。**扩展 `classifyApiPath` 必须配 `api-auth` 单测 + api-smoke**。 |

### 3.3 Minor

| ID | 项 |
|---|---|
| M1 | 同步 `docs/component-split-plan.md`：划掉已完成的 format-tokens；更新行数；明确「下一步」为 ModelsConfig/ChatInput 职责拆 + MessageList props 分组 |
| M2 | ADR-0003 Consequences 仍写「升到 0.84 需 port delta reducer」——pi 已是 1.4.0 且 wire 仍 strip `partial`；补一句现状，避免后人误以为要改 wire |
| M3 | `/api/apps`（若仍存在）补一条 api-smoke：未登录 401 / 越界 403 |
| M4 | 模型 UI 推迟的 a11y / 新交互，择一条钉进 smoke，避免纯手工回归 |
| M5 | `docs/` 顶层仍有多份「进行中」语气路线图（`roadmap-omp-extensions.md`、`roadmap-pi-web-alignment-v2.md`、`process-panel-design.md` 等）——标注状态或迁 archive，降低「先读」噪音 |

### 3.4 明确健康（禁止借审查 churn）

- `lib/api-auth.ts` + `proxy.ts` 分类开关  
- `path-security` / `realpath`（`realpathSync.native`）/ `file-tree-entry-ops` / `isFileEntryAllowed`  
- `request-security` Host/Origin + `ANNOVIBE_TRUST_PROXY_HEADERS`  
- fork 后立刻 `destroy()`；`entryIds` 与 SDK context 同源  
- `agent-event-model` 纯归约 + stream delta batcher I1/I2  
- `projectClientEvent` delta-only（继续 strip `message`/`partial`）  
- CSP-lite（**不要**加 `default-src` / `script-src`）  
- project trust 与 `bindExtensions` 顺序  
- `apiErrorResponse` 默认不 expose；models.json 凭据写-only  
- `release-preflight`：tsc / lint / build + api-smoke + ui-smoke（含 WASM config 与 `--many`）  
- `scripts/audit-prod.mjs` 窄 allowlist（优于下调 `--audit-level`）

---

## 4. 建议工作包（施工顺序）

```
R0  刷新交接文档基线（C1）
 │
 ├─ R1  冒烟补洞：fork / branch /（可选）compaction     ← I3
 ├─ R2  api-smoke：file-tree entry/symlink +（可选）TRUST_PROXY / apps
 │
 ├─ R3  audit triage：文档修正 + mermaid/DOMPurify 评估   ← I4
 │
 ├─ R4  ModelsConfig / ChatInput 按职责再拆（禁止改行为） ← I1
 ├─ R5  useAgentSession 边界再评估；rpc-manager 抽测     ← I1/I2
 │
 └─ R6  小文档：split-plan / ADR-0003 / !cmd 显式风险     ← M1/M2/I5
```

| 包 | 风险 | 依赖 | 预计 | 验收要点 |
|---|---|---|---|---|
| **R0** | 低 | — | &lt;1h | primer / handoff / roadmap 顶部 / AGENTS Next Work = `0.8.159`；测例 592 / api 39 / ui 33；下一步指向本文 R1+，不再写「发 152 / 做 A–G」 |
| **R1** | 中 | 生产构建冒烟环境 | 1 会话 | ≥1 条 fork + ≥1 条 in-session branch 进 `smoke:ui` 且绿；不破坏现有 33 |
| **R2** | 中 | — | 0.5–1 会话 | symlink delete/rename 逃生 → 期望 4xx；可选 TRUST_PROXY off 时 XFH 不影响同源 |
| **R3** | 中 | 上游版本 | 0.5–1 会话 | 文档不再声称「npm audit 0」；若升 mermaid/dompurify，widget + markdown smoke 仍绿 |
| **R4** | 中 | R0；建议有 ui-smoke | 1–2 会话 | 对外 API/UI 行为不变；ModelsConfig 边界清晰或行数明显下降；lint/tsc/test 全绿 |
| **R5** | 中 | 可与 R4 评估并行 | 1 会话 | 新增 rpc-manager 相关纯函数测若干条；不拆散 event switch |
| **R6** | 低 | R0 | &lt;1h | 计划/ADR 与代码一致 |

**默认顺序**：R0 → R1 → R2 → R3 → R4 → R5 → R6。  
人力紧时只做 **R0 + R1**；模块拆分可另开版本。

### 明确不做

- 不重写 SSE 协议、`entryIds` 对齐、Fork/Continue 语义。  
- 不为行数把 `handleAgentEvent` 拆成十几个 handler 文件。  
- 不在开发工作区跑 `next build` 污染 `.next`（冒烟用独立副本 / CI）。  
- 不把项目 picker 的 accepted risk「修成」走 file-access。  
- 不做 models.dev 价格目录、Aria 金标全集（除非另裁决）。  
- 不借审查名义重做 10-29 已关闭的 W0–W9。

---

## 5. Top 5（一页纸）

1. **刷新交接文档基线到 0.8.159**（C1 / R0）  
2. **为 fork / branch 各加生产构建冒烟**（I3 / R1）  
3. **api-smoke 补 file-tree entry/symlink（+ 可选 TRUST_PROXY）**（I3 / R2）  
4. **按职责再拆 ModelsConfig / ChatInput；rpc-manager 抽可测纯函数**（I1 / I2 / R4–R5）  
5. **冻结安全内核 churn；扩展 `classifyApiPath` 必须带测；audit 改写 + DOMPurify triage**（I4 / I6）

---

## 6. 与历史 review 的关系

| 文档 | 角色 |
|---|---|
| `2026-10-29-comprehensive-review.md` / `-v2` / `-v3` | 安全/大会话热修施工图；**已关闭**，勿再按未完成执行 |
| `2026-10-28-large-session-cross-repo-review.md` | 大会话专项；尾窗/投影已进 0.8.149+ |
| **本文** | A–G 与 10-29 热修之后的**下一轮债单** |

建议后续另开 `docs/roadmap-0.10.md`（或把本文升为「当前施工图」并在 AGENTS Next Work 链过去），避免继续改 `roadmap-0.9.md` 正文当活计划。

---

## 7. 审稿检查清单

- [ ] C1 严重度：维持 Critical（运营） / 降为 Important  
- [ ] I4：本轮必须 triage DOMPurify / 仅改文档 / 延后  
- [ ] R1 vs R4：冒烟优先还是拆分优先  
- [ ] R2 TRUST_PROXY / `/api/apps`：纳入本轮 / 下轮 / 不做  
- [ ] 「明确不做」是否需增减  
- [ ] 是否另开 `roadmap-0.10.md` 承接本文 R0–R6  

---

## 7.1 修订记录

| 日期 | 说明 |
|---|---|
| 2026-10-31 | 初稿：全仓 review 建议；未改实现代码 |
| 2026-10-31 | 定稿：补本轮 `npm test` 592、`audit-prod`、模块行数、fork destroy、冒烟缺口 grep 证据；划清与 10-29 review 的边界 |


---

## 8. 审稿裁决（2026-10-31，三个独立 review 后）

> 本节的结论**覆盖** §3–§6 的建议；§3 保留原始判断，便于对照「哪些被改判、为什么」。
> 事实核对：29 条可验证项 → 25 正确 / 4 部分偏差 / 0 错误。

### 8.1 必须修正的事实（已在上文改掉）

1. §0 提交号：审查时 `a3047cb` → 现为 `20d0fa0`（就是给 `minimatch` 加白名单的那个 CI commit）。
2. §2 全量审计：不是「另有 critical + katex critical」，而是 **33 项 = 1C/7H/20M/5L**，critical 只有 DOMPurify。
3. **跑 `npm audit fix` 必须带 `--include=dev`**：本机 `NODE_ENV=production` 下裸命令会把 devDependencies
   当 extraneous，`--dry-run` 会 `remove` 656 个包。
4. `roadmap-0.9.md` 原文是「A–G 全部关闭」，不是「刚关」；过期的是版本与门禁数字。

另：`docs/adr/0003:20` 现有句子「`projectClientEvent()` strips `assistantMessageEvent`」与实现不符
（实为转发该对象、只删其中的 `partial`，`lib/agent-event-wire.ts:47`）。M2/R6 要一并纠正，别在错句上追加注记。

### 8.2 最重要的改判：I4 不是「文案过时」，是「门禁盲点 + 实测有洞」

- 实测 `.next/static/chunks/*.js` 同时命中 `DOMPurify` 与 `mermaid`，而 `package.json` 的 `files` 发布 `.next`
  → 这两个 **devDependencies 会随生产构建发布**。
- `npm audit --omit=dev`（我们的闸门）**结构上看不见它们**；所以「prod 3 moderate」不等于「发布包干净」。
- 当前 `dompurify@3.4.11` 命中 critical（利用需 `SAFE_FOR_TEMPLATES`；mermaid 默认 `securityLevel: "strict"` 未开，
  所以不急），`mermaid@11.15.0` 另有一条 moderate（CSS 注入，11.16.1 修复）。
- 处置：**做一次 patch/minor 升级**（`npm audit fix --include=dev`：dompurify→3.4.17、mermaid→11.17.2），
  build + smoke 验证；文档记录盲点并约定每季度人工全量 audit。**不要**升 mermaid 大版本。

### 8.3 Finding 裁决

| ID | 裁决 | 关键理由 |
|---|---|---|
| C1 | **降为 Important（排序仍 P0）** | 无生产/安全/数据影响；且原「最小改法」漏了最贵的一处：`AGENTS.md` 的 **Next Work** 段仍指向 roadmap-0.9 A–G，而 primer 要求每个 session 先读它 |
| I1 | **改写** | 行数不是缺陷；「按职责拆」不可执行。改为「props 穿透记债务 + 只在下次功能性触碰时按 `component-split-plan.md` 的边界拆」，首步限定 `ModelsConfigTree` |
| I2 | **改写 + 降级** | `projectClientEvent` 已有 4 条单测（`lib/agent-event-wire.test.mjs`）；真正缺的是 fork=`destroy()`，由 R1 的「连续 fork 两次」覆盖更便宜 |
| I3 | **采纳（升 Top 1），范围重写** | `navigate_tree` 不是客户端路径（走 `GET /context?leafId=`）；compaction 需要真模型（fixture 只能测 too-short）；project-trust 需第三个 cwd 且会波及 `/api/models` 断言 |
| I4 | **采纳并升级**（见 8.2） | — |
| I5 | **降为 Minor** | 设计正确、边界已有测试；补一条「请求体 `!…` 绝不执行」断言 + 一句 ADR 即可 |
| I6 | **改写为规则** | 不列清单（会漂移）：「`classifyApiPath` 新增/改类必须在同一 commit 带 `api-auth.test.mjs` 与 api-smoke 断言」 |
| M1 | 采纳 | 与 R0 同批 |
| M2 | 采纳（含 ADR-0003 纠错） | 见 8.1 |
| M3 | **半采纳** | 401 是 `session` 默认分支，已被覆盖（重复）；**403**（`assertProjectWriteAllowed`）值得 10 行 |
| M4 | **驳回** | 无对象、无判据，且与「不做 Aria」自相矛盾 |

### 8.4 工作包裁决

| 包 | 裁决 | 说明 |
|---|---|---|
| R0 | **拆成 R0-lite（立刻）+ R0-full（最后）** | lite = 删「0.8.152 待发版 / tag 待 CI」+ 改 `AGENTS.md` Next Work 指针（10 分钟）；full 要等 R1/R2 改完断言数再一次性校准，否则刷两遍 |
| R1 | **做，且第一版放 api-smoke** | 浏览器版只证明「按钮存在」；api 版能钉 `destroy()` 契约且不受 SSE/侧栏时序影响。UI 版第二步：fixture 播种带对话 JSONL + `page.on("dialog")` |
| R2 | **做（只做 file-tree delete/rename symlink）** | TRUST_PROXY 已被 `request-security.test.mjs` 覆盖，e2e 收益≈0，砍到下一轮 |
| R3 | **改写**（见 8.2） | 不是「没有对象可 triage」 |
| R4 | **缓（trigger-based）** | 157–159 连续四版在同一片代码改行为；现在搬家=热区叠冲突，且风险落在凭据写-only 往返（组件层无冒烟） |
| R5 | **本轮不做** | 前提部分被证伪；可抽的 `classifyCompactionError` / `planFork` / busy 门闩表登记为债务 |
| R6 | **并入 R0-full** | 都是「一句话 + 一条断言」 |

### 8.5 「明确不做」增补 4 条

1. 冒烟里不引入真实模型调用/真实凭据（夹 provider 不可达是既有契约）。
2. 不给 `minimatch` 加顶层 `overrides` 硬升（会改 pi 的 glob 行为；已有白名单解释）。
3. 不动 `forkEnabled` 默认与 `forkSettingsVersion: 1` 迁移语义，不重新引入自动 fork。
4. 拆分/整理不得改动 models.json 的写-only 往返（空值=沿用、`headersRemoved` 墓碑、`apiKeyFrom` 带 key）。

### 8.6 修正后的执行顺序

```
0. R0-lite（10 分钟）
1. R1-api（连续 fork 两次 + branch context 两条断言）
2. R2（file-tree delete/rename symlink 逃生，两条）
3. R3（dompurify/mermaid patch + build/smoke）→ 文档记「bundled devDeps 盲点」
4. R0-full + R6（4 个文档校准 + ADR-0003 纠错 + I5 断言 + I6 规则）
5. R4 / R5 / M3-403 进 docs/tech-debt.md（带 trigger，不立项）
```

### 8.7 关于 roadmap-0.10

**不建。** 0.9 是已关闭的施工图；后续是债务清单，用 `docs/tech-debt.md`（每条带 trigger + 验收），
避免再造一份立刻过期的 roadmap。
