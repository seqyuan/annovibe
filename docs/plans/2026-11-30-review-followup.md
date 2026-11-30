# 2026-11-30 全面 review 后续施工方案

> **已被 v2 取代，不要照着本文件施工**：`2026-11-30-review-followup-v2.md`（2026-11-30 代码级审核）。
> v1 的 12 处问题：§1b/§1c/§34 与 external-app 净化其实已在工作区完成、`npm test` 实测是 1380 而非 1369、
> `npx` 的修法在现有调用方下是空操作、shell 模式会丢 agent `bin/` 的 PATH、漏了用户扩展已占用 `bash`
> 的冲突、`pi-web.js` 的清理放错了分支。逐条证据见 v2 §0。

对照参考：`/Volumes/process/tmp/agents/pi-web`（0.20.0，pi SDK 1.7.0）、
`/Volumes/process/tmp/pi-mono`（1.7.0）。本仓基线：0.8.221 + 一批在途未提交修改
（symlink 原子写 / SKILL.md frontmatter 开关 / external-app 守卫）。

Review 总结论：核心聊天/会话/安全架构不落后；差距集中在 **SDK 版本（1.4.0 → 1.7.0）**、
**MCP / 真终端两个功能面**、以及若干**已验证的安全卫生问题**。本文件只把近期可执行的
工作包（WP1/WP2）写成施工图；WP3（SDK 升级）给出分步计划但不在本轮开工；WP4 是候选清单。

---

## WP1 — 在途工作收尾（发 0.8.222）

在途批次代码自洽、文档已同步，但验证欠账必须补齐后才能发版。

### 1a. 整跑 `npm test`

AGENTS.md 自认 `1369` 是算术值（1349 实测 + 20 新增），从未整跑。整跑一次，
以实际输出为准更新 AGENTS.md / `docs/prompts/00-context-primer.md` /
`docs/NEXT-SESSION-HANDOFF.md` 三处数字（同一 commit）。

### 1b. `lib/atomic-file.test.mjs`（新增）

`writeFileAtomicResolvingLinksSync()` 是安全关键新原语，目前**零专属测试**
（只有 `session-reparent.test.mjs` 间接用到 `writeFileAtomicSync`）。用例：

- 穿链接写：`link -> target`，写 link 后 target 内容更新、link 仍是 link；
- dangling link 拒绝：抛 `DANGLING_LINK`，且**不创建**目标文件、不替换链接；
- `isDanglingLinkWriteError()` 正负判定；
- 普通文件路径（无链接）行为与 `writeFileAtomicSync` 一致；
- mode 经 `chmodSync` 落地：**显式设 umask**（本机 002 / CI 022 不同，
  参照 `lib/session-reparent.test.mjs` 的手法），断言 0600 不被掩掉；
- 多级符号链接（link -> link -> target）解析到最终目标。

### 1c. 债务 §35：`saveError` 改 `{ filePath, message }`

按 `docs/tech-debt.md` §35 验收原文：`components/SkillsConfig.tsx` 的
`saveError` state（:802）与 `SkillDetail` prop（:110）改为
`{ filePath: string; message: string } | null`；渲染（:165-175）只在
`filePath === selected` 时显示——**渲染期门控**同时消掉「useEffect 在绘制后跑、
第一帧残留上一个技能红字」的时序问题。迟到 PATCH 响应落在旧 filePath 上，
天然不会挂到新选中项。完成后关闭 §35。

### 1d. 克隆里重跑黑盒门禁

本机 30141 有在服务实例，构建与浏览器验证一律在克隆（`/tmp/annovibe-verify` 手法，
见 tech-debt §22 历史记录）：`npm install --include=dev`（本机导出了 NODE_ENV=production）、
`npm run build`、`PI_CODING_AGENT_DIR=/tmp/... ANNOVIBE_ENABLE_SMOKE=1 next start -p 31234`、
`scripts/ui-fixture.sh` + `npm run smoke:ui`（86 / --many 300 → 89）+ `npm run test:api`（114）。
本批改动触及 skills PATCH / 原子写 / 错误文案，若冒烟或 api-smoke 有对应断言缺口
（如 skills 409 文案、DANGLING_LINK 409），补断言并同步三处文档数字。

### 1e. 发版 0.8.222

bump patch（package.json + package-lock.json）、CHANGELOG 顶部条目、
`tsc --noEmit`、annotated tag `v0.8.222`。**push 前把版本、CHANGELOG 与门禁结果贴给用户确认。**

### 验收

- `npm test` 全绿（实测数写回文档）；atomic-file 新用例覆盖上述 6 类；
- §35 关闭（手验：A 的 PATCH 未回 → 切 B → B 详情头无 A 的 409 文案）；
- 克隆里冒烟 86/89 + test:api 114 全绿；0.8.222 发布。

---

## WP2 — 子进程 env 密钥泄漏修复 + next 16.4.6（发 0.8.223）

### 问题（已实测确认）

SDK bash 工具用 `getShellEnv()` = `{ ...process.env }` 起子进程
（`node_modules/@earendil-works/pi-coding-agent/dist/utils/shell.js:147`）。
而 `bin/pi-web.js:1138` 把 `ANNOVIBE_INTERNAL_TOKEN` 注入服务进程 env，
`ANNOVIBE_PASSWORD`（:959）用完不清除。后果：shell 模式 `!echo $ANNOVIBE_INTERNAL_TOKEN`
或模型自主 bash 即可把内部令牌 / 登录密码读进模型上下文与会话转录（进而发给模型提供商）。
pi-web 的对应防线：`lib/project-command-env.ts`（ADR 0001）。

### 机制核实（SDK 1.4.0，全部已对照源码）

- `executeBash(command, onChunk, { excludeFromContext, id, operations })` ——
  **支持自定义 `BashOperations`**（`agent-session.d.ts:829`），这是 shell 模式的注入点。
- 扩展注册的同名工具**覆盖**内置工具，prompt snippet 随覆盖后的定义重新生成
  （`agent-session.js` `_refreshToolRegistry`：先建内置 Map，再对扩展工具逐个 `set`）。
  这是模型 bash 工具的注入点，pi-web 同款做法（`createProjectCommandBashExtension`）。
- `createLocalBashOperations({ shellPath })` / `createBashToolDefinition(cwd, opts)` /
  `BashOperations` 均由 1.4.0 主入口导出；`BashToolOptions` 含 `operations` /
  `commandPrefix` / `shellPath` / `spawnHook`，但**没有**全局 spawnHook 注入点，
  所以必须走「同名扩展工具覆盖」而不是会话级选项。
- `settingsManager.getShellPath()` / `getShellCommandPrefix()` 在 1.4.0 存在
  （`settings-manager.d.ts:164/170`）。

### 设计

**新纯模块 `lib/command-env.ts`**（无 SDK 值导入，可单测）：

```
sanitizeCommandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
```

剥离两类变量（拷贝后 delete，不改原对象）：

1. **宿主密钥**：`ANNOVIBE_PASSWORD`、`PIDEX_PASSWORD`、`ANNOVIBE_INTERNAL_TOKEN`、
   `ANNOVIBE_AUTH_SECRET`、`PIDEX_AUTH_SECRET`、`ANNOVIBE_GATEWAY_TOKEN`；
2. **宿主运行时**：`PORT`、`NODE_ENV`、`NEXT_*`（对齐 pi-web：本机导出的
   `NODE_ENV=production` 会让用户命令里的 `npm install` 剪掉 devDependencies，
   剥离反而更正确）。Windows 下大小写不敏感比较（pi-web 同款）。

其余 `ANNOVIBE_*`（如 `ANNOVIBE_SUBAGENT_CEILING`、`PI_CODING_AGENT_DIR`）**保留**：
它们不是密钥，且用户命令可能合法依赖。

**注入点（三处）**：

1. **shell 模式**：`lib/rpc-manager.ts:1027` 的 `executeBash` 调用加
   `operations: createSanitizedBashOperations({ shellPath })`——包一层
   `createLocalBashOperations`，在 `exec` 里对 `executionOptions.env ?? process.env`
   做 `sanitizeCommandEnv` 后透传（pi-web `createProjectCommandBashOperations` 同款）。
2. **模型 bash 工具**：新 inline extension `registerAnnoVibeCommandEnvExtension`，
   加入 `rpc-manager.ts:2131` 的 `extensionFactories`。
   `pi.registerTool({ ...createBashToolDefinition(cwd), defaultActive: false, execute: 用带
   sanitized operations + commandPrefix + shellPath 的定义执行 })`。
   **名字保持 `bash`**：`getPresetFromToolEntries()` 按精确名字集合推断，同名覆盖不影响
   preset（AGENTS.md「PRESET 不得学新名字」约束天然满足）。`defaultActive: false` 对齐
   pi-web #1235 教训：扩展工具默认每次启动都激活，会绕过用户的工具开关。
3. **`bin/pi-web.js`**：`ANNOVIBE_PASSWORD` / `PIDEX_PASSWORD` 写入 web-auth.json 后
   `delete process.env.*`（纵深防御；直接 `next start` 带 env 启动的场景由注入点 1/2 兜底）。

**其余 spawn 点（同批覆盖）**：

- `lib/npx.ts:119`：已支持 `opts.env`，改为调用方不传时默认 `sanitizeCommandEnv(process.env)`
  （npx 跑任意 npm 包，lifecycle scripts 可读 env——与 bash 同级的泄漏面）；
- `lib/external-app-manager.ts:298/316`（kernel / h5adexp）：spawn env 同样净化。
- **残余面（记录不做）**：SDK 内部 `DefaultPackageManager` 的 npm/git 子进程
  （插件安装）无法从宿主注入 env； pi-web 也只净化了自己的路径。记入 tech-debt 新条目，
  触发条件 = SDK 提供 operations/hook 或上游自带净化。

### 测试与门禁

- `lib/command-env.test.mjs`：纯函数用例（密钥逐个剥离、NEXT_* 前缀、大小写、
  保留变量、不改原对象）；
- `scripts/api-smoke.mjs` 新断言：shell 模式跑 `echo $ANNOVIBE_INTERNAL_TOKEN`
  （test server 注入已知 token），输出**不得**包含该 token；模型 bash 工具路径
  以单测/扩展注册断言覆盖（api-smoke 无真模型）；
- 全套门禁 + 克隆冒烟（断言数变更同步三处文档）。

### next 16.4.3 → 16.4.6

2026-11 安全线要求 ≥16.4.5（本仓不用 next/image / next/og，AVIF/sharp RCE 面不适用，
但 patch 差距应补齐）。dependencies 与 eslint-config-next **同钉 16.4.6**；
`npm install --include=dev`；`lib/next-config-version.test.mjs` 与全套门禁回归。

### 验收 / 发版

- 手验：`!echo $ANNOVIBE_INTERNAL_TOKEN` 输出为空；`!env | grep ANNOVIBE_` 无密钥；
- api-smoke 新断言绿；0.8.223 发布（push 前贴用户确认）。

---

## WP3 — pi SDK 1.4.0 → 1.7.0 升级（计划，本轮不开工）

前置：WP1/WP2 已发布。参照 `docs/pi-1.4-upgrade-notes.md` 的流程做 live-model 回归
（需用户明确许可符号链接凭据）。

1. **唯一硬断点（已核实）**：pi-ai 1.5.0 起主入口不再 re-export TypeBox。
   三处 `import { Type } from "@earendil-works/pi-ai"` 走 webpack 打包（不吃 jiti alias），
   升级即构建失败：`lib/memory-extension.ts:1`、`lib/plot-kernel-extension.ts:1`、
   `lib/automation-tool-extension.ts:34`。改法：加 `typebox` 依赖直接导入
   （或迁 `pi-schema` builders）。
2. **钉版**：`--save-exact` 钉住全部 `@earendil-works/*`（SDK 内部 `^` 自链会漂移，
   pi-web AGENTS.md 有专门测试守护；本仓可在 `lib/next-config-version.test.mjs` 旁加同类守卫）。
3. **回归清单**（1.4→1.7 行为变化，均已对照 changelog/源码）：
   - 工具参数校验换 pi-schema：`Type.Refine`/自定义 Format 失效、报错文案变、
     plain JSON Schema 获得强制转换；`AgentTool` 泛型收紧（`lib/session-title.ts:5` 编译回归）；
   - 流式 partial 瘦身（`partialJson/partialArgs/index` 移出 content block）——
     与本仓 delta-only 方向一致，回归增量渲染即可；
   - `compaction_end` 新增 `willRetry/errorMessage`、abort 后跳过批次得
     "Operation aborted" 结果——`lib/agent-event-model.ts` 归约回归；
   - 默认模型大换血（Opus 5.5 / GPT-6.2 Sol / Gemini 4 Argon）——核对 model-scope 与默认模型；
   - openai-completions 不再发 `"tools": []`、`developer` role 仅限 api.openai.com——
     自建网关用户需 compat 开关（`requiresToolsWithToolHistory` / `supportsDeveloperRole`）；
   - 非法 models.json 变显式 diagnostics（1.7.0）——可对照简化 `lib/models-config-validate.ts`。
4. **兼容面（已逐一核实，无需改）**：session 文件仍 version 3 无迁移；
   `createAgentSession*` / `prompt` / `fork` / `executeBash` / `ModelRuntime` /
   `SettingsManager` / `ProjectTrustStore` / `exportFromFile` / 扩展事件签名均未变；
   `prompt_done` 等本就是自产事件。
5. **升级红利**：`Usage.cost.totalFromProvider`（真实账单）、`pi.exec` 信号退出码/maxBuffer。
6. pi-subagents 不在 monorepo；升级后按 tech-debt §23 触发条件复查版本前缀约束。

## WP4 — 功能候选（各自单独立项，不从 pi-web wholesale 搬）

按价值排序（出处均为 pi-web 0.20.0 实测代码）：

| 候选 | pi-web 参考 | 备注 |
|---|---|---|
| MCP 全套 | `lib/mcp-host.ts`、`McpConfig.tsx`、ADR 0006 | 依赖 WP3；1.7.0 `pi-mcp` 是独立客户端包；必做懒连接（浏览会话不得拉起 stdio server） |
| 真终端 | `lib/terminal-manager.ts`、`docs/terminal.md` | xterm + node-pty；cwd 过文件白名单；SSE 断点续传；回放抑制 DSR 应答 |
| Side chat + `#` 会话引用 | `lib/side-session.ts`（ADR 0007）、`session-reference.ts` | 与本仓 fork 树互补 |
| Codemode | `lib/builtin-extensions.ts` | 依赖 WP3；多会话下 `PI_CODEMODE_MAX_WORKERS=8`（默认 2 会被 subagent 饿死） |
| Git status/diff + worktree | `lib/git-changes.ts`、`lib/worktree.ts` | |
| Web Push / PWA | `lib/web-push.ts` | 与 IM/自动化场景互补；VAPID subject 必须合法 URL |
| i18n + 移动端 | `lib/i18n/`、`useViewportHeight.ts` | 老 Safari：禁 RegExp lookbehind、mermaid transpilePackages |
| Provider 用量查询 | `lib/provider-usage.ts` | |

工程实践跟进（不单独成包，顺手做）：

- **HTTP/1.1 六连接上限**：评估 pi-web 的「隐藏页 30s 释放空闲 SSE」（`docs/http2.md`）；
- **§25 跨进程锁**：实施时参考 pi-web proper-lockfile 用法与「stale lock 从 timer 里
  throw 崩进程」的坑（`mcp-config-file.ts:292`）；
- **季度全量审计**（tech-debt §4）：上次 2026-10-31，已到期附近，WP1 期间顺手跑
  `npm audit --include=dev` 并记录；`@types/ws` 孤儿依赖（§34）同批删除。

## 执行顺序

WP1（1a→1b→1c→1d→1e）→ WP2 → 停，向用户汇报并确认 WP3 是否开工。
每个工作包独立提交，提交信息写「为什么」；push（含 tag）前贴用户确认。