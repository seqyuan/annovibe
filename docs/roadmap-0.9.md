# 0.9 路线图与执行方案

> **CLOSED**：A–G 全部完成。本文保留为历史施工图；后续债务见 `docs/tech-debt.md`。
>
> 基线（关闭后现状，2026-10-31）：AnnoVibe `0.8.160`（`package.json`；`v0.8.160` 已打 tag 并发布）、
> pi SDK `1.4.0`、next `16.4.3`；`main` 与 `origin/main` 同步。
> 门禁：`tsc`、lint（0 warning）、`npm test` **613**；生产审计门禁是 `node scripts/audit-prod.mjs`（通过，
> 1 条 `GHSA-G3HV-75WG-M249` minimatch allowlist）——`npm audit --omit=dev` 仍报 **3 moderate**
> （同一条 advisory，上游无 fix，**不再是 0**），全量 `npm audit --include=dev` 为 **29 项**
> （0C/3H/18M/8L；剩余 high 是 `linkify-it` ×2 与 `pdfjs-dist`，需 major 6.x）。
> `npm run test:api` **62/62** 与 `scripts/ui-smoke.mjs` **45/45**（`--many 300` 时 **48/48**）为当前基线值。
> 0.8.146–0.8.152 已发布；0.8.153–0.8.155 见 `CHANGELOG.md`，0.8.156–0.8.159 是模型配置/凭据写-only 往返的连续加固；0.8.160 是 review 建议落地（覆盖/依赖/文档）。
>
> **下文各工作包内部的门禁数字（例如 `test:api` 26 项、`npm audit` 0）是各包关闭当时的快照，
> 不随基线漂移；要当前值只看本节。**

这份文档是**给后续 session 用的施工图**：每个工作包（A–G）都有边界、文件级步骤、验收标准与回滚方式，
并配一条可直接粘贴的提示词（`docs/prompts/05`–`11`）。

---

## 0. 为什么是这些（证据，不是感觉）

| 事实 | 证据 | 指向 |
|---|---|---|
| CI 只跑 typecheck + 单测 | `.github/workflows/release-preflight.yml` 只有 `tsc` 与 `npm test` | **A**：lint / 构建 / 浏览器冒烟从未在 CI 跑过；0.8.141 的会话选择死循环就是在本地漏检后发版的 |
| 会话规模已到 622 个 / 71 个项目目录，单文件最大 51 MB | `find ~/.pi/agent/sessions -name '*.jsonl' \| wc -l` | **G**：侧栏与 `/api/sessions` 的分页/虚拟化迟早要做 |
| `docs/` 有 40 篇文件 + 3 个目录，其中 26 篇是已删除的 Workbench UI 设计稿或 v1–v6 旧稿 | `ls docs` | **B**：文档噪音让新 session 的「先读」成本变高 |
| 71 个 API route 没有任何集成测试 | 测试全在 `lib/**/*.test.mjs`；UI 冒烟只覆盖浏览器路径 | **C**：凭据矩阵、文件边界、skills 写边界靠手工 curl |
| plot kernel / memory / goal / subagents 只验证了「注册与列出」 | `docs/pi-1.4-upgrade-notes.md` 的「未覆盖」段 | **D**：真实模型下的工具调用从未跑过 |
| `AppShell` 1283 行、`ChatWindow` 1059 行 | `wc -l` | **E**：最后一个大模块 |
| 主文档没有 CSP/安全响应头；widget iframe 的 srcdoc 自带 CSP | `next.config.ts` 无 `headers()`；`lib/widget-utils.ts:488-505` | **F**：srcdoc 会继承父文档 CSP，所以只能做「CSP-lite」 |

---

## 1. 工作包总览

| # | 工作包 | 风险 | 依赖 | 预计 | 提示词 |
|---|---|---|---|---|---|
| A | CI 守卫（lint + 构建 + 浏览器冒烟） | 低 | — | 1 次会话 | `05-ci-guardrails.md` |
| B | 文档收敛与归档 | 低 | — | 1 次会话 | `06-docs-consolidation.md` |
| C | API 集成测试（凭据矩阵 / 文件边界 / skills 写边界） | 中 | A（复用 CI job） | 1–2 次会话 | `07-api-integration-tests.md` |
| D | 扩展与子代理的真实模型验证 | 中 | 需要用户许可（真实凭据） | 1 次会话 | `08-extension-live-verification.md` |
| E | `AppShell` / `ChatWindow` 拆分 | 中 | 浏览器冒烟 | 1–2 次会话 | `09-appshell-chatwindow-split.md` |
| F | 安全响应头 + CSP-lite + 收口项 | 中 | 浏览器冒烟（必须含 widget 渲染） | 1 次会话 | `10-security-headers.md` |
| G | 会话规模（分页 / 虚拟化 / 冷启动预算） | 中 | — | 1–2 次会话 | `11-session-scale.md` |

**推荐顺序**：A → B → C → D → F → E → G。

理由：A 与 B 立刻降低后续所有工作的风险与阅读成本；C 把手工验证变成自动门禁；D 与 F 都属于「可能有真问题、
需要浏览器/模型才能暴露」的类别，放在冒烟与 CI 成熟之后；E 是纯可维护性，随时可做；G 只在会话数继续增长时才有紧迫性。

---

## 2. 详细方案

### A. CI 守卫

> **状态：已完成（纯 CI/测试脚本；随 0.8.146–0.8.152 发布）。** `release-preflight.yml` 现有
> `typecheck` / `lint` / `build-and-smoke` 三个 job；冒烟脚本已从 Python 移植为
> `scripts/ui-smoke.mjs`（`npm run smoke:ui`，关闭时 33 项：原 28 项 + 文件标签 4 项 + widget 1 项；现为 45 项）。

**背景**：CI 只跑 `tsc` 与单测。lint 曾长期不干净（0.8.135 才清零），浏览器冒烟是 0.8.142 才有的，
两者都没进 CI。结果：0.8.141 的「选择会话 → 无限 get_tools」在本地只影响 dev 模式（未水合），生产构建才复现，
发版后才被发现，紧接着补 0.8.142。

**目标**
1. `release-preflight.yml` 增加 `lint` job（≤1 分钟）。
2. 增加 `ui-smoke` job：`npm run build` → `next start`（专用端口）→ `scripts/ui-fixture.sh` → `scripts/ui-smoke.mjs`。
3. 让两个 job 在 PR 与 main push 上跑；`npm-publish.yml` 保持只做发布。

**步骤**
1. `.github/workflows/release-preflight.yml`：新增 `lint` job（`npm ci` + `npm run lint`）。
2. 新增 `ui-smoke` job：
   ```yaml
   - run: npx playwright install --with-deps chromium   # 系统依赖只在 ubuntu runner 需要
   - run: npm run build
   - run: |
       PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &
       npx wait-on http://127.0.0.1:31234/api/auth/status -t 60000   # 或循环 curl
   - run: scripts/ui-fixture.sh
   - run: npm run smoke:ui
   ```
   注意：冒烟脚本已经移植为 Node 版 `scripts/ui-smoke.mjs`（`playwright` 在 devDependencies），
   CI 只需要 Node 一个运行时。
3. `scripts/ui-fixture.sh` 支持 `UI_FIXTURE_DIR` / `UI_SMOKE_BASE`（已支持），确认在 CI 临时目录可用。
4. README「发布校验」段补一行：CI 现在会跑 lint 与浏览器冒烟。

**验收**
- PR 上三个 job 全绿；故意把 `components/ChatInput.tsx` 的 `data-testid`（或任一检查依赖的 title）改坏，
  冒烟 job 必须变红——用 `workflow_dispatch` 在临时分支验证一次（验证完还原）。
- 单个 job 超时 ≤ 20 分钟；`npm-publish.yml` 未改动（除必要的 concurrency）。

**风险/回滚**：只改 workflow + 测试脚本；回滚 = revert 一个提交。若 Node 版冒烟未就绪，先只上 lint job。

---

### B. 文档收敛与归档

> **状态：已完成（纯文档，不需发版）。** 25 篇移入 `docs/archive/`（另有 `README.md`），`docs/` 顶层现有
> 17 篇文件 + `adr/ plans/ prompts/ archive/`。`AGENTS.md` 新增 Docs Index；README 补技术栈/安全；
> primer 与 handoff 基线已刷新。

**背景**：`docs/` 40 篇。`workbench-*`（10 篇）对应 0.8.137 已删除的 UI；`session-list-live-refresh-design` v1–v6 是同一设计稿的 6 个旧版本（v7 是当前说明，保留）；`hello-halo-architecture-analysis*`（3 篇）是外部项目分析。新 session 要「先读」的清单太长。

**目标**
1. 归档（不是删除）与当前实现无关的文档到 `docs/archive/`，加 `docs/archive/README.md` 说明归档理由与时间。
2. `AGENTS.md` 增加一个「文档索引」小节：哪些是**必读**（AGENTS / handoff / roadmap / ADR）、哪些是历史。
3. `README.md` 更新：pi `1.4.0`、next `16.4.3`、安全模型指向 `docs/adr/0004`、`npm audit` 当时的 0
   （现状：prod 3 moderate + 全量 29 项，见顶部基线）。
4. `docs/prompts/00-context-primer.md` 更新到 0.8.144 基线（当前还写着 0.8.135 / pi 0.80.2）。

**步骤**
1. `mkdir docs/archive && git mv` 以下到 `docs/archive/`：
   `workbench-*.md`（10 篇）、`session-list-live-refresh-design` v1–v6（6 篇，v7 保留）、
   `hello-halo-architecture-analysis*.md`（3 篇）、`message-completion-truncation-fix-plan.md`、
   `upgrade-plan-pi-web-alignment.md`、`attachment-preview-plan.md`、`file-tree-plan.md`、
   `generative-ui-upgrade-plan_review1.md`、`process-panel-design-review1.md`。
   **保留**：`adr/`、`plans/`（当次施工记录）、`prompts/`、`NEXT-SESSION-HANDOFF.md`、`roadmap-0.9.md`、
   `component-split-plan.md`、`pi-1.4-upgrade-notes.md`、`manual-verify-checklist.md`、
   `release-package-guardrails.md`、`memory-architecture-comparison.md`、
   `session-architecture-upgrade-plan.md`、`SKILL_find_skills.md`。
2. `docs/archive/README.md`：一句话说明「归档 = 已完成/已废弃的设计稿，仅作历史参考，不要照此实现」。
3. 修死链：`grep -rn "docs/workbench-" AGENTS.md README.md docs/*.md`，把指向归档文件的链接改到新路径或删除。
4. 更新 `00-context-primer.md`：基线、必读清单、新增模块（`lib/agent-event-model.ts` 等）、常用命令。
5. `AGENTS.md` 加「文档索引」。

**验收**
- `docs/` 顶层 ≤ 18 个条目（归档后为 14 篇 + `adr/ plans/ prompts/`）；`git log --follow` 能查到移动历史（用 `git mv`）。
- 全仓无指向归档路径的失效链接（`grep` + 人工确认）。
- 新 session 按 `00-context-primer.md` 读完后能独立开工（自查：清单里每个文件都存在）。

**风险/回滚**：纯文档移动；revert 即可。不要删文件，也不要重写历史。

---

### C. API 集成测试

> **状态：已完成（脚本类，随版本发布）。** `scripts/api-smoke.mjs` / `npm run test:api`：临时 agent dir +
> 生产构建，当时 26 项断言（凭据矩阵 1–16、Host/Origin、skills 写边界、无密码模式、debug-models 缓存、
> IM cwd 校验、Secure cookie）全部通过；现脚本已扩到 **60 项**（尾部新增 fork / branch / file-tree
> symlink / `!cmd` 凭据等，见顶部基线）；
> CI 的 `build-and-smoke` job 复用同一次构建。故意从 `GATEWAY_PATHS` 移除 `/api/im/projects`
> 后（当时的 18 项脚本）变为 17/18，已还原；该包关闭时脚本为 26 项（现 **60 项**）。

**背景**：78 个路由只有手工 curl 验证（`docs/manual-verify-checklist.md` §E 的凭据矩阵）。
历史上两次严重问题（`Host: localhost` 认证绕过、`PATCH /api/skills` 任意文件写）都是**路由级**的，单测覆盖不到。

**目标**：把凭据矩阵、文件边界、skills 写边界变成自动化测试，并在 CI 里跑。

**步骤**
1. 新建 `scripts/api-smoke.mjs`（Node，无第三方依赖）：
   - 用 `fs.mkdtemp` 建临时 agent dir，写入 `web-auth.json`（bcrypt 密码固定）、`im/gateway.json`（token）、
     `models.json`（两个假 provider），以及一个项目目录与一个会话（直接写 `.jsonl`，格式见 AGENTS.md）。
   - 以 `PI_CODING_AGENT_DIR=<tmp> PORT=31299 npx next start` 启动（`child_process.spawn`），轮询 `/api/auth/status`。
   - 断言矩阵（来自 `manual-verify-checklist.md` §E，用 `fetch` + 手改 `Host` 头的方式
     通过 `http.request` 发原始请求，因为 `fetch` 不允许改 Host）：
     无 cookie → 401；`Host: localhost` → `/api/im/gateway-token` 401；`/api/im/turn` 401；
     `PATCH /api/im/project` 401；`/api/memory/promote` 401；`X-Forwarded-For: 127.0.0.1` 401；
     正确 Bearer → `/api/im/projects` 200；错误 Bearer → 401；internal token → `/api/internal/runtime` 200；
     `Host: evil.example` → 403；跨站 Origin → 403；登录后 `PATCH /api/skills` 越界路径 403、真实 SKILL.md 200；
     `/api/debug-models` 未登录 401；无密码模式（删 auth 文件重启）→ `/api/sessions` 200。
   - 结束时 kill 子进程并删除临时目录（`finally`）。
2. 加 `package.json` 脚本：`"test:api": "node scripts/api-smoke.mjs"`（需要先 `npm run build`）。
3. CI：把 `test:api` 并进 A 的 `ui-smoke` job（同一个 build 产物，省一次构建）；
   `ui-smoke` job 名字改为 `build-and-smoke`。
4. 文档：`docs/manual-verify-checklist.md` §E 顶部改为「已自动化：`npm run test:api`；此矩阵保留为人工复核用」。

**验收**
- `npm run test:api` 本地全绿，且**故意打破一处**（例如把 `classifyApiPath` 里 `/api/im/turn` 改成 `session`）
  时该脚本变红。
- 不触碰真实 `~/.pi/agent`（脚本内断言 `PI_CODING_AGENT_DIR` 指向 mkdtemp）。
- CI 上 `build-and-smoke` job 同时跑 API 与 UI 冒烟，总时长 ≤ 20 分钟。

**风险/回滚**：脚本独立；CI 只加一个 step。端口固定 31299 可能与本地冲突 → 选 `0` 让系统分配（需要解析日志或
改用 `PORT` 探测），或在 CI 用固定端口即可。

---

### D. 扩展与子代理的真实模型验证

> **状态：已完成（真实模型验证）。** 用 `deepseek-flash` 跑通 plot `kernel_plot_run`、memory、
> subagent，UI 无 pageerror/console error；goal 先验证并修复了 session-meta 同步，随后按用户决定
> **整体移除**（不实用）。`kernel_plot_render`/save 依赖的 `@seqyuan/kernel-lite-core@0.2.1`
> （最新）没有 render API，也一并移除；`kernel_plot_run` 等保留。详见 `docs/extension-verification.md`。

**背景**：`docs/pi-1.4-upgrade-notes.md` 明确写着未覆盖：plot kernel、memory、goal 工具的真实调用，以及子代理。
这些是产品差异点，且都走 `defineTool` + 扩展 UI + 事件流，最容易在升级后静默失效。

**前置**：**必须由用户明确许可使用真实凭据**（否则只跑「跳过」分支并记录原因）。
凭据用**符号链接**进临时 agent dir，绝不复制、绝不写入真实目录：
```bash
mkdir -p /tmp/ext-verify/cwd
ln -s ~/.pi/agent/auth.json  /tmp/ext-verify/auth.json
ln -s ~/.pi/agent/models.json /tmp/ext-verify/models.json
PI_CODING_AGENT_DIR=/tmp/ext-verify npx next start -p 31300 &
```
模型建议用最便宜的（`deepseek-flash`），每个用例一句话。

**用例（每项记录：prompt、事件类型、是否渲染、耗时、失败时的日志）**
1. plot kernel：`toolNames: ["kernel_plot_run"]`，让它跑 `print(1+1)`；确认 `tool_execution_*`、
   渲染结果（`details.schema === "kernel-plot.render.v1"` 时图片不被 defer）、`/api/plot-kernels/save`
   用 replay token 保存成文件。
2. memory：`toolNames: ["retain","recall"]`，先 retain 一条事实再 recall；确认 `.pi/agent/memory` 落盘、
   `ToolsPanel`（Memory tab）能列出、`/api/memory/promote` 可用。
3. goal mode：`toolNames: ["goal"]`，创建一个带 token 预算的目标，确认 `session-meta` 里 `goal` 字段与 UI 徽标。
4. subagents（若 `pi-subagents` 已安装）：`toolNames: ["subagent"]`，跑一个只读子任务；确认
   `/api/subagents/status` 与 `SubagentPanel` 的状态流转（running → completed）。
5. 每一步都检查：无 `pageerror`、无未处理拒绝、会话文件里对应条目存在。

**产出**：`docs/extension-verification.md`（用例表 + 结论 + 发现的问题），发现 bug 就修并加回归用例。

**验收**：5 个用例全部有明确结论（通过 / 已知限制 / 修复后通过）；文档记录使用的模型与大致成本。

**风险/回滚**：可能产生少量 API 费用（一句话 prompt，flash 级模型）；失败不影响代码（临时目录）。
若某项依赖未安装（如 `pi-subagents`），记录为「环境缺失，未验证」而不是「通过」。

---

### E. `AppShell` / `ChatWindow` 拆分

**背景**：`AppShell` 1283 行（URL 状态、标签、面板宽度、设置、侧栏编排），`ChatWindow` 1059 行（消息列表 + 发送编排 + 分支）。
其余大文件都已拆完。

**目标**（按风险从低到高，可分两次提交）
1. `components/AppToolbar.tsx`：顶部栏（标题/自动命名/主题/生成式 UI/设置/右侧面板按钮）。纯 props。
2. `hooks/useWorkspaceTabs.ts`：标签增删/激活/文件标签去重（从 `AppShell` 的 `tabs`/`activeTab` 逻辑抽离），纯逻辑 + 单测。
3. `components/MessageList.tsx`：`ChatWindow` 的消息列表区域（滚动容器 + `MessageView` 循环 + minimap 挂载点），
   接收 `messages/entryIds/streamState/scrollRefs/onFork/onContinue`。
4. 不做：不重写发送流程（`handleSend` 依赖太多次序约束），只搬 JSX。

**步骤**：一次一个模块；每步结束跑 `tsc` + `lint` + `npm test` + **浏览器冒烟**（`scripts/ui-smoke.mjs`）。
冒烟需要新增检查：打开文件标签、切换标签、关闭标签（覆盖 `useWorkspaceTabs`）。

**验收**
- `AppShell` ≤ 950 行、`ChatWindow` ≤ 850 行；公共 API（导出的组件 props）不变。
  （0.8.159 现状：`AppShell` 882、`ChatWindow` 853——`ChatWindow` 已略超当时闸值，后续增长归债务项
  而不是回工；行数只作量级参考。）
- 冒烟 33 项全绿（含 4 项文件标签；现为 45 项）；`npm test` 全绿。
- 手动确认：拖拽侧栏宽度、移动端侧栏开合、设置对话框、分支导航器仍正常。

**风险/回滚**：纯搬 JSX 可拆成多个提交，任一提交可单独 revert。

---

### F. 安全响应头 + CSP-lite + 收口项

> **状态：已完成（v0.8.152 已发布）。** `next.config.ts` 对 `/:path*` 下发 nosniff / Referrer-Policy /
> X-Frame-Options SAMEORIGIN / Permissions-Policy / CSP-lite；登录 Cookie 按 `ANNOVIBE_HTTPS=1`
> 或 `x-forwarded-proto: https` 加 `Secure`；`PATCH /api/im/project` 拒绝不存在的 cwd；
> `/api/debug-models` 加 60s 缓存 + in-flight 合并。当时冒烟 **29/29**（新增 widget 渲染检查）、
> `test:api` **26/26**（新增 Secure cookie / 缓存 / IM cwd / 分页断言；现为 45/45 与 62/62）。

**背景**：主文档没有任何 CSP / 安全响应头（只有导出接口自己加了 `X-Frame-Options` / `nosniff`）。
**关键约束**：widget 是 `srcdoc` iframe，**会继承父文档 CSP**；它的 meta CSP 允许内联脚本与 4 个 CDN
（`lib/widget-utils.ts:488`）。因此 **不能**上 nonce + `strict-dynamic` 的强 CSP，否则所有 widget 立刻失效；
Next 还有 `beforeInteractive` 内联引导脚本（`app/layout.tsx` 的 `theme-init`）。

**目标**
1. `next.config.ts` 的 `headers()`（对 `/:path*`）：
   - `X-Content-Type-Options: nosniff`
   - `Referrer-Policy: no-referrer`
   - `X-Frame-Options: SAMEORIGIN`（交互 app 需要同源 iframe；`DENY` 会阻断）
   - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
2. **CSP-lite**（不设 `default-src` / `script-src`，只加不破坏 widget 的指令）：
   `base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'self'`
3. Cookie `Secure`：`lib/auth-token.ts` 的 `getAuthCookieHeader(token, { secure })`，`secure` 由
   `ANNOVIBE_HTTPS=1` 或 `X-Forwarded-Proto: https` 决定（`/api/auth/login` 传入）。
4. 收口：
   - `/api/im/project` 的 PATCH 校验 `cwd` 是**已存在目录**（保持 `upsertProject` 语义，只挡明显非法路径）。
   - `/api/debug-models` 加 60 秒缓存（复用 `lib/models-cache.ts` 的模式），避免每次 `ModelRuntime.create()`。
   - 在 ADR-0004 的 Accepted risks 里补一条：不采用 nonce CSP 的原因（srcdoc 继承）。

**步骤与验证**
1. 先加响应头 + 缓存（零风险），跑 `tsc`/`lint`/`npm test`。
2. 再上 CSP-lite，**必须**在浏览器里验证：`scripts/ui-smoke.mjs` 全绿 + **新增一条 widget 渲染检查**
   （在冒烟里打开 `/smoke` 页面或直接渲染一个含 `show-widget` 的会话，确认 iframe 内出现内容）。
3. Cookie Secure：本地 HTTP 下不应带 `Secure`（否则登录失效）；用 curl 断言 `Set-Cookie` 内容。
4. 凭据矩阵：用 C 的 `npm run test:api` 复跑。

**验收**：冒烟 28+ 项全绿（含 widget）；矩阵全绿；`npm audit` 无新增 advisory（当时的 0 已不可得，
现状见顶部基线）；文档更新（ADR-0004 + README「远程访问」段）。

**风险/回滚**：CSP 可能导致浏览器扩展/widget 异常 → 单独提交、单独回滚；响应头与收口项可独立回滚。

---

### G. 会话规模（622 个会话）

> **状态：已完成（v0.8.152 已发布）。** `--many` 夹具、`bench:sessions`、服务端 `limit/offset`
> （无 `limit` 保持全量）、侧栏 50 条 + Load more、`docs/session-scale.md`。实测冷 760ms /
> 热 p95 24ms（1000 会话 / 5 cwd，本机 linux 容器）；单 cwd 1000 会话冷启动 872ms（已知上限）。
> 冒烟 45/45（`--many 300` 时 48/48，含 Load more）。

**背景**：622 个会话、71 个项目目录、单文件最大 51 MB。当前 `/api/sessions` 一次返回某个 cwd 的**全部**会话摘要，
侧栏一次性渲染。数据量再翻倍会出现可感知的卡顿（尤其低配机器 + 冷启动投影缓存未命中）。

**目标**
1. 服务端分页：`GET /api/sessions?cwd=…&limit=&offset=`（默认 limit 200，返回 `hasMore`/`total`），
   保持无参调用行为兼容（默认 limit 足够大或返回全部 + `hasMore`）。
2. 侧栏「加载更多」：每个项目默认展示 50 条，底部按钮按 `limit` 递增；搜索走服务端 `?q=`（若已有）。
3. 冷启动预算：确认 `listSessionsFast` 的 head/tail 读取 + 投影缓存命中率；在 1000 个合成会话的夹具下记录
   `/api/sessions` 冷/热耗时（写进 `docs/session-scale.md`）。

**步骤**
1. `scripts/ui-fixture.sh --many 1000`（新增参数）：生成 1000 个最小合法 `.jsonl`（只有 header + 1 条 user 消息）。
2. 基准脚本 `scripts/bench-sessions.mjs`：直接 `fetch` `/api/sessions?cwd=…`，冷启动（先删投影缓存）与热态各 5 次，输出 p50/p95。
3. 服务端分页 + 客户端「加载更多」；`lib/session-reader.ts` 的 `listSessionsForCwd` 支持 `limit/offset`。
4. 若 p95 仍 > 500ms，再考虑虚拟列表（`@tanstack/react-virtual` 或手写 windower）；**先测再优化**。

**验收**
- 1000 会话夹具：冷启动 `/api/sessions` p95 ≤ 800ms、热态 ≤ 200ms（记录在本机与 CI 机器上各一份）。
- 侧栏首屏只渲染 ≤ 50 行/项目；滚动与搜索无布局抖动；冒烟全绿（新增「加载更多」检查）。
- 兼容性：旧客户端（不带 `limit`）仍能拿到完整列表。

**风险/回滚**：分页涉及 `SessionSidebar` 状态机；分两次提交（服务端 → 客户端），任一可回滚。
不要在没有基准数据前引入虚拟列表依赖。

---

## 3. 通用约束（所有提示词共享）

1. **不要动真实数据**：`~/.pi/agent` 只在明确许可且只读时使用；验证一律用 `PI_CODING_AGENT_DIR=/tmp/...`。
2. **不要用真实凭据**除非本提示词明确允许（只有 D 允许，且必须符号链接）。
3. `npm run build` 与 `npm run dev` 不能同时作用于同一个 `.next`；跑浏览器冒烟时用 `next start` + 专用端口，
   结束后 kill 掉进程并清理临时目录。
4. 本机 `NODE_ENV=production`，安装依赖必须 `npm install --include=dev`，否则 devDependencies 会被剪掉。
5. 每个工作包独立提交；发版遵循 `AGENTS.md`（bump patch、CHANGELOG 顶部条目、`tsc`、annotated tag）。
   **`git push`（含 tag）前把版本、CHANGELOG、门禁结果贴给用户确认**。
6. 不为了好看重写代码：先测、再改、改完用同一套门禁对比。

---

## 4. 提示词索引

| 文件 | 用途 |
|---|---|
| `docs/prompts/00-context-primer.md` | 任何 session 的开场（基线 + 必读 + 命令） |
| `docs/prompts/05-ci-guardrails.md` | A：CI 加 lint 与浏览器冒烟 |
| `docs/prompts/06-docs-consolidation.md` | B：文档归档与索引 |
| `docs/prompts/07-api-integration-tests.md` | C：API 集成测试 |
| `docs/prompts/08-extension-live-verification.md` | D：扩展/子代理真实模型验证 |
| `docs/prompts/09-appshell-chatwindow-split.md` | E：最后两个大模块拆分 |
| `docs/prompts/10-security-headers.md` | F：安全响应头 + CSP-lite + 收口 |
| `docs/prompts/11-session-scale.md` | G：会话规模 |

用法：新 session 先贴 `00-context-primer.md`，再贴对应工作包的提示词。
