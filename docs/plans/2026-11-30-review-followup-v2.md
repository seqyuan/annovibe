# 2026-11-30 全面 review 后续施工方案 v2

> **取代同目录的 `2026-11-30-review-followup.md`（v1）**。v1 经代码级审核后不再照着施工。
> 审核日期 2026-11-30；基线：工作区（0.8.221 + 在途未提交批次）。

对照参考：`/Volumes/process/tmp/agents/pi-web`（0.20.0，`@earendil-works/*` 1.7.0，next 16.4.6）、
`/Volumes/process/tmp/pi-mono`（`packages/ai` 1.7.0；根 `package.json` 的 0.0.3 是 monorepo 版本号）。

---

## 0. 审核结论：v1 的 12 处问题

| # | v1 原文 | 核实结果（证据） | v2 处置 |
|---|---|---|---|
| 1 | §1a `npm test` 1369，待整跑 | **已整跑：1380/1380 全绿**（2.3 s）。1369 = 1349 + 20，漏了在途的 `lib/atomic-file.test.mjs` 的 11 个用例 | 1369 → **1380**，三处文档同一 commit 改 |
| 2 | §1b 「新增 `lib/atomic-file.test.mjs`，目前零专属测试」 | **已存在**（未跟踪）：11 个用例，覆盖 v1 列的 6 类，另有 ENOTDIR / ELOOP 不误报 / 无 mode 时保留目标 mode / 与 `writeFileAtomicSync` 的对照 | 删掉施工项，只保留「随 0.8.222 提交」 |
| 3 | §1c §35 待做 | **代码已完成**：`components/SkillsConfig.tsx:110`/`:802` 已是 `{ filePath, message } \| null`，`:165` 已按 `filePath === skill.filePath` 门控，`:841`/`:847` 的 effect 清空仍在 | 改为「关闭 §35」；**同时关闭 §34**（见 #4） |
| 4 | WP4 「`@types/ws`（§34）同批删除」 | **已删**：`package.json` / `package-lock.json` 的在途 diff 里就有；`docs/tech-debt.md` §34 / §35 的标题仍**未标关闭** | 关闭 §34 + §35；从 WP4 移除 |
| 5 | §WP2 `lib/npx.ts:119`「调用方不传时默认净化」 | **按此实现是空操作**：四个调用方全都显式传 `env: { ...process.env, FORCE_COLOR: "0" }`（`app/api/skills/install/route.ts:202`、`:273`，`update/route.ts:76`，`search/route.ts:109`）。行号也漂了（实际 :112 / :121） | 改为在 `runNpx` / `spawnNpx` 内**无条件**净化 `opts.env ?? process.env` |
| 6 | §WP2 `lib/external-app-manager.ts:298/316`「spawn env 同样净化」 | **已完成**（在途批次）：两处 spawn 都走 `scrubExternalAppEnv()`，`EXTERNAL_APP_ENV_DENY` 正是那 6 个密钥名 | 删掉施工项；可选把名单收敛成一份 |
| 7 | §WP2 模型 bash：「包一层 operations」 | 可行但多一层；SDK 原生有更窄的口：`BashToolOptions.spawnHook` 在 `getShellEnv()` **之后**被调用（`core/tools/bash.js:135-156`），拿到的 env 已含 agent `bin/` 的 PATH 与 `PI_*` 会话变量 | 模型工具改用 `spawnHook` |
| 8 | §WP2 shell 模式：`sanitize(executionOptions.env ?? process.env)` | **会回退一项行为**：`getShellEnv()`（`utils/shell.js:147`）会把 agent `bin/` 前置到 PATH，且**不从主入口导出**；按 v1 的写法 PATH 丢掉这一段，shell 模式里 `pi` CLI 可能不可达 | 包装层复刻 pi-web 的 `withAgentBinDirectory()`（`getAgentDir()` 有导出） |
| 9 | §WP2 注入点 2 未处理冲突 | 1.4.0 的 `resource-loader.js:975` `detectExtensionConflicts()` 对**两个扩展注册同名工具**报 `Tool "bash" conflicts with …`；本仓 inline 扩展经 `resourceLoaderOptions.extensionFactories`（`lib/rpc-manager.ts:2131`）进同一条加载链。用户若已有接管 `bash` 的扩展（沙箱 / 远程），每次建会话都会出冲突诊断。pi-web 为此写了 `preferUserBashExtension()` | 新增子项：先探针、再让 host 让位 |
| 10 | §WP2 `bin/pi-web.js`「写入 web-auth.json 后 delete」 | `maybeSetupAuth()`（:958）在 auth 文件已存在时**直接 return**，这种情况下密码 env 从未被用、但照样留在 `process.env` 里，再经 :1135 `...process.env` 进服务进程 | 改为读完**两个名字都立即删**，在任何分支之前 |
| 11 | §1d 未提 audit 数字 | 本机 `npm audit --include=dev` 现为 **19 项（0C/2H/9M/8L）**，三处文档仍写 29 | §1d 里重记 |
| 12 | §WP3 「`pi-mono`（1.7.0）」 | 根 `package.json` 是 0.0.3，1.7.0 是 `packages/ai` 的版本 | 措辞修正；WP3 的三处 `Type` 导入位置（`memory-extension.ts:1` / `plot-kernel-extension.ts:1` / `automation-tool-extension.ts:34`）与「1.7.0 的 `packages/ai/src/index.ts` 不再导出 `Type`」均已核实，内容不变 |

v1 里**核实无误**的：`shell.js:147`、`agent-session.d.ts:829/832`、`settings-manager.d.ts:164/170`、
`_refreshToolRegistry()` 先建内置 Map 再对扩展工具逐个 `set`（`agent-session.js:2870`）、
`defaultActive` 语义（`extensions/types.d.ts:495`）、`getPresetFromToolEntries()` 精确集合比对、
next 16.4.6（2026-11-09 发布；本机 audit：`next moderate 16.0.0 - 16.4.4`，fix 16.4.6）。

---

## WP1 — 在途工作收尾（发 0.8.222）

### 1a. 写回实测数（跑已完成）

`npm test` **1380/1380** 已于 2026-11-30 在本工作区整跑。把 `AGENTS.md` /
`docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` 三处的 1369 改成 **1380**，
并删掉「算术值、未整跑」那段说明（三处同一 commit）。

### 1b. 原子写测试（已完成，随版提交）

`lib/atomic-file.test.mjs` 已覆盖：穿链接写 / dangling link 拒绝且不建目标 / `isDanglingLinkWriteError()`
正负 / 普通文件 / 显式 umask 下的 0600 / 多级链接 / ENOTDIR / ELOOP 不误报为 dangling /
无 mode 时保留目标 mode / 与 `writeFileAtomicSync` 的对照。无需再写，确认它进 0.8.222 的提交即可。

### 1c. 关闭 §34 + §35（代码已完成）

`docs/tech-debt.md` 的 §34（`@types/ws`）与 §35（`saveError`）标题加 ✅ 与版本号，格式照 §31–§33。
§35 的验收原文「切回 A 时也不残留」由 `[selected]` effect 的清空满足，门控后迟到响应只挂在旧
`filePath` 上、对新选中项不可见——手验照原文做一遍即可。

### 1d. 克隆里重跑黑盒门禁

本机 30141 有在服务实例，构建与浏览器验证一律在克隆（`/tmp/annovibe-verify` 手法，见 tech-debt §22）：
`npm install --include=dev`（本机导出了 `NODE_ENV=production`）、`npm run build`、
`PI_CODING_AGENT_DIR=/tmp/... ANNOVIBE_ENABLE_SMOKE=1 next start -p 31234`、
`scripts/ui-fixture.sh` + `npm run smoke:ui`（86 / `--many 300` → 89）+ `npm run test:api`（114）。

断言缺口已确认存在：`scripts/api-smoke.mjs` 里没有 `DANGLING_LINK` 409，也没有 skills PATCH 409
文案的断言（只有第 14 条「PATCH → 200」）。本批改动正好触及这两条路径，补上；断言数变了就同步三处文档。
顺手重记 audit 数字（见 #11）。

### 1e. 发版 0.8.222

bump patch（`package.json` + `package-lock.json`）、CHANGELOG 顶部条目、`tsc --noEmit`、
annotated tag `v0.8.222`。**push 前把版本、CHANGELOG 与门禁结果贴给用户确认。**

### 验收

- 三处文档写 1380；§34 / §35 已标关闭；
- 克隆里冒烟 86/89 + test:api（含新增断言）全绿；0.8.222 发布。

---

## WP2 — 子进程 env 密钥泄漏修复 + next 16.4.6（发 0.8.223）

> **施工记录（2026-11-30，热修批次，未发版）。** env 部分已按本节落地，两处与原设计不同：
> ① **用户扩展优先不需要移植 `preferUserBashExtension()`** —— SDK 原生的
> `{ name, factory, replaceable: true, hidden: true }` 就是这条语义，实测「整条丢弃 + 零诊断」
> （探针已固化为 `lib/command-env-runtime.test.mjs` 第 4 例）；
> ② **`powershell` 不同批覆盖**：全仓零引用、五个 preset 都没有它，今天注册了但激活不到，
> 记为 `docs/tech-debt.md` §43 的触发式条目。
> `next` 已是 16.4.6（0.8.222 就升过），本节的升级子项无事可做。
> 结果见 `docs/tech-debt.md` §42（含两次阴性对照）。

### 问题（已实测确认，同 v1）

SDK bash 工具用 `getShellEnv()` = `{ ...process.env }` 起子进程（`utils/shell.js:147`）。
`bin/pi-web.js:1135` 把 `ANNOVIBE_INTERNAL_TOKEN` 注入服务进程 env，`ANNOVIBE_PASSWORD`（:959）
用完不清除。后果：shell 模式 `!echo $ANNOVIBE_INTERNAL_TOKEN` 或模型自主 bash 即可把内部令牌 /
登录密码读进模型上下文与会话转录。**`npx` 路径同样在漏**：skills 的 install / update / search 把
`{ ...process.env }` 原样交给 `npx skills`（第三方 npm 包）。pi-web 的对应防线：
`lib/project-command-env.ts`（ADR 0001）。

### 设计

**新纯模块 `lib/command-env.ts`**（无 SDK 值导入，可单测）：

```
sanitizeCommandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
```

拷贝后 delete，不改原对象。剥离两类：

1. **宿主密钥**：`ANNOVIBE_PASSWORD`、`PIDEX_PASSWORD`、`ANNOVIBE_INTERNAL_TOKEN`、
   `ANNOVIBE_AUTH_SECRET`、`PIDEX_AUTH_SECRET`、`ANNOVIBE_GATEWAY_TOKEN`；
2. **宿主运行时**：`PORT`、`NODE_ENV`、`NEXT_*`（本机导出的 `NODE_ENV=production` 会让用户命令里的
   `npm install` 剪掉 devDependencies，剥离反而更正确）。Windows 下大小写不敏感比较。

其余 `ANNOVIBE_*`（`ANNOVIBE_SUBAGENT_CEILING`、`PI_CODING_AGENT_DIR` 等）保留。
可选收敛：`lib/external-app-guard.ts` 的 `EXTERNAL_APP_ENV_DENY` 改为从这一份名单派生，避免两份名单漂移
（注意它是大小写敏感的精确匹配，外部应用进程不走 `PORT` / `NODE_ENV` 剥离——这点**不改**）。

**注入点（三处）**：

1. **shell 模式**：`lib/rpc-manager.ts:1027` 的 `executeBash` 调用加
   `operations: createSanitizedBashOperations({ shellPath })`——包一层 `createLocalBashOperations`，
   在 `exec` 里对 `executionOptions.env ?? process.env` 做 `sanitizeCommandEnv`，再**补回 agent
   `bin/` 的 PATH 前置**（复刻 pi-web `withAgentBinDirectory()`，用 `getAgentDir()`），然后透传。
   `shellPath` 取 `settingsManager.getShellPath()`。
2. **模型 bash 工具**：新 inline extension `registerAnnoVibeCommandEnvExtension`，加入
   `rpc-manager.ts:2131` 的 `extensionFactories`。注册同名工具 `bash`，
   `pi.registerTool({ ...createBashToolDefinition(cwd, { spawnHook, commandPrefix, shellPath }),
   defaultActive: false })`，其中 `spawnHook: (ctx) => ({ ...ctx, env: sanitizeCommandEnv(ctx.env) })`。
   `commandPrefix` / `shellPath` 与内置 bash 的构造保持一致（开工时对照 `agent-session.js` 里内置工具的
   取值）。**名字保持 `bash`**：preset 推断是精确集合比对，同名覆盖不影响（AGENTS.md「PRESET 不得学新名字」
   天然满足）。`defaultActive: false` 对齐 pi-web #1235：扩展工具默认每次启动都激活，会绕过用户的工具开关。
3. **`bin/pi-web.js`**：`maybeSetupAuth()` 里读完 `ANNOVIBE_PASSWORD` / `PIDEX_PASSWORD` **立即** `delete
   process.env.*`，放在「auth 文件已存在则 return」之前——两个分支都会把密码漏给子进程。纵深防御；
   直接 `next start` 带 env 启动的场景由注入点 1/2 兜底。

**其余 spawn 点**：

- `lib/npx.ts`：`runNpx`（:112）与 `spawnNpx`（:121）的 `env` 改为
  `sanitizeCommandEnv(opts.env ?? process.env)`——**无条件**，因为现有四个调用方都显式传了
  `{ ...process.env, FORCE_COLOR: "0" }`，「不传时才默认」永远不会触发。
- `lib/external-app-manager.ts`：**已完成**（在途批次的 `scrubExternalAppEnv`），不再动。
- **残余面（记录不做）**：SDK 内部 `DefaultPackageManager` 的 npm/git 子进程（插件安装）无法从宿主
  注入 env；pi-web 也只净化了自己的路径。记入 tech-debt 新条目，触发条件 = SDK 提供 operations/hook
  或上游自带净化。

**用户扩展已占用 `bash`（v1 遗漏）**：

两个扩展注册同名工具时，1.4.0 会在加载结果里报 `Tool "bash" conflicts with …`
（`resource-loader.js:975` `detectExtensionConflicts()`）。pi-web 的解法是 `preferUserBashExtension()`：
若先加载的用户扩展已拥有 `bash`，从 `LoadExtensionsResult` 里丢掉 host 的那条并清掉对应诊断。
本仓 inline 扩展经 `resourceLoaderOptions.extensionFactories` 进同一条加载链，**开工第一步先做探针**：
在临时 `PI_CODING_AGENT_DIR` 下放一个注册 `bash` 的用户扩展，实测诊断文案、两个定义谁生效、
以及冲突是否让其中一个整条不可用。然后二选一：
- 能后处理加载结果 → 移植 `preferUserToolExtension()`（纯函数，可单测）；
- 不能 → inline 扩展在 `session_start` 时检查注册表，已有别的 owner 就不注册并 `console.warn` 一次。

两种情况下 `lib/command-env.test.mjs` 都要有一条「用户扩展优先」的用例。

**同型面待核实**：Windows 的 `powershell` 工具走同一份 `process.env`。本仓是否启用它开工时看一眼；
启用了就同批覆盖（同 `spawnHook`），没启用就记一条债。

### 测试与门禁

- `lib/command-env.test.mjs`：密钥逐个剥离、`NEXT_*` 前缀、大小写（`platform` 参数化）、保留变量、
  不改原对象；
- `scripts/api-smoke.mjs` 新断言：shell 模式跑 `echo $ANNOVIBE_INTERNAL_TOKEN`（test server 已在 :406
  注入已知 token；shell 模式的 POST 形态见 :2123），输出**不得**包含该 token；同一会话跑
  `command -v pi` 或 `echo $PATH` 断言 agent `bin/` 仍在 PATH 里（防 #8 的回退）；
  npx 路径以 `runNpx` 的单测覆盖（api-smoke 不装真包）；
- 模型 bash 工具路径以扩展注册断言覆盖（api-smoke 无真模型）；
- 全套门禁 + 克隆冒烟（断言数变更同步三处文档）。

### next 16.4.3 → 16.4.6

2026-11 安全线要求 ≥16.4.5（本机 audit：`next moderate 16.0.0 - 16.4.4`，fix 16.4.6；本仓不用
next/image / next/og，AVIF/sharp RCE 面不适用，但 patch 差距应补齐）。dependencies 与
eslint-config-next **同钉 16.4.6**；`npm install --include=dev`；`lib/next-config-version.test.mjs`
与全套门禁回归。

### 验收 / 发版

- 手验：`!echo $ANNOVIBE_INTERNAL_TOKEN` 输出为空；`!env | grep ANNOVIBE_` 无密钥；
  `!echo $PATH` 含 agent `bin/`；
- api-smoke 新断言绿；0.8.223 发布（push 前贴用户确认）。

---

## WP3 — pi SDK 1.4.0 → 1.7.0 升级（计划，本轮不开工）

内容同 v1（已核实，无修改）。前置：WP1/WP2 已发布。参照 `docs/pi-1.4-upgrade-notes.md` 的流程做
live-model 回归（需用户明确许可符号链接凭据）。

1. **唯一硬断点**：pi-ai 1.5.0 起主入口不再 re-export TypeBox（1.7.0 的 `packages/ai/src/index.ts`
   已无 `Type`）。三处 `import { Type } from "@earendil-works/pi-ai"`：`lib/memory-extension.ts:1`、
   `lib/plot-kernel-extension.ts:1`、`lib/automation-tool-extension.ts:34`。改法：加 `typebox` 依赖
   直接导入（或迁 `pi-schema` builders）。
2. **钉版**：`--save-exact` 钉住全部 `@earendil-works/*`，在 `lib/next-config-version.test.mjs` 旁加
   同类守卫。
3. **回归清单**（1.4→1.7 行为变化）：
   - 工具参数校验换 pi-schema：`Type.Refine`/自定义 Format 失效、报错文案变、plain JSON Schema 获得强制
     转换；`AgentTool` 泛型收紧（`lib/session-title.ts:5` 编译回归）；
   - 流式 partial 瘦身——与本仓 delta-only 方向一致，回归增量渲染即可；
   - `compaction_end` 新增 `willRetry/errorMessage`、abort 后跳过批次得 "Operation aborted" 结果——
     `lib/agent-event-model.ts` 归约回归；
   - 默认模型大换血——核对 model-scope 与默认模型；
   - openai-completions 不再发 `"tools": []`、`developer` role 仅限 api.openai.com——自建网关用户需
     compat 开关；
   - 非法 models.json 变显式 diagnostics（1.7.0）——可对照简化 `lib/models-config-validate.ts`。
4. **兼容面（无需改）**：session 文件仍 version 3 无迁移；`createAgentSession*` / `prompt` / `fork` /
   `executeBash` / `ModelRuntime` / `SettingsManager` / `ProjectTrustStore` / `exportFromFile` /
   扩展事件签名均未变。
5. **升级红利**：`Usage.cost.totalFromProvider`、`pi.exec` 信号退出码/maxBuffer。
6. **与 WP2 的衔接**：1.7.0 下复核注入点 1/2 与 `preferUserToolExtension` 是否仍成立（pi-web 1.7.0
   的 shell 模式还多了一步 `user_bash` 钩子与 abort-settle 宽限，本仓 1.4.0 不在 WP2 里引入）。
7. pi-subagents 不在 monorepo；升级后按 tech-debt §23 触发条件复查版本前缀约束。

## WP4 — 功能候选（各自单独立项，不从 pi-web wholesale 搬）

按价值排序（出处均为 pi-web 0.20.0 实测代码）：

| 候选 | pi-web 参考 | 备注 |
|---|---|---|
| MCP 全套 | `lib/mcp-host.ts`、`McpConfig.tsx`、ADR 0006 | 依赖 WP3；1.7.0 `pi-mcp` 是独立客户端包；必做懒连接（浏览会话不得拉起 stdio server） |
| 真终端 | `lib/terminal-manager.ts`、`docs/terminal.md` | xterm + node-pty；cwd 过文件白名单；SSE 断点续传；回放抑制 DSR 应答 |
| Side chat + `#` 会话引用 | `lib/side-session.ts`（ADR 0007）、`session-reference.ts` | 与本仓 fork 树互补 |
| Codemode | `lib/builtin-extensions.ts` | 依赖 WP3；多会话下 `PI_CODEMODE_MAX_WORKERS=8` |
| Git status/diff + worktree | `lib/git-changes.ts`、`lib/worktree.ts` | |
| Web Push / PWA | `lib/web-push.ts` | 与 IM/自动化场景互补；VAPID subject 必须合法 URL |
| i18n + 移动端 | `lib/i18n/`、`useViewportHeight.ts` | 老 Safari：禁 RegExp lookbehind、mermaid transpilePackages |
| Provider 用量查询 | `lib/provider-usage.ts` | |

工程实践跟进（不单独成包，顺手做）：

- **HTTP/1.1 六连接上限**：评估 pi-web 的「隐藏页 30s 释放空闲 SSE」（`docs/http2.md`）；
- **§25 跨进程锁**：实施时参考 pi-web proper-lockfile 用法与「stale lock 从 timer 里 throw 崩进程」
  的坑（`mcp-config-file.ts:292`）；
- **季度全量审计**（tech-debt §4）：上次 2026-10-31，已到期附近，WP1 期间顺手跑
  `npm audit --include=dev` 并按实测重记数字。

（v1 列的「`@types/ws` 同批删除」已删——见 #4。）

## 执行顺序

WP1（1a → 1c → 1d → 1e；1b 无施工）→ WP2（探针先行 → `command-env.ts` + 单测 → 三个注入点 → npx →
api-smoke 断言 → next 16.4.6 → 克隆门禁）→ 停，向用户汇报并确认 WP3 是否开工。
每个工作包独立提交，提交信息写「为什么」；push（含 tag）前贴用户确认。

---

## 施工偏离记录（2026-11-30，施工方）

1. **next 16.4.6 从 WP2 提前到 WP1/0.8.222**：实测 `env -u NODE_ENV node scripts/audit-prod.mjs`
   在 16.4.3 上**红**（7 条 2026-11 的 next moderate 未白名单，fix 16.4.6）。v2 #11 只核了全量
   audit 数字（19 项），未跑 audit-prod；门禁红不能发版，故提前。WP2 不再含 next 升级。
2. **minimatch 白名单复审条件已触发**：`fixAvailable` 现为 `pi-coding-agent@1.7.0`
   （`isSemVerMajor:false`）。白名单保留到 WP3 SDK 升级后删除，已记入 tech-debt §4 季度记录。
3. 主树 `node_modules` 不动（30141 有在服务实例）：版本 bump 只走
   `npm install --package-lock-only --include=dev`，真实安装 + 构建 + 全套门禁在克隆里做。
