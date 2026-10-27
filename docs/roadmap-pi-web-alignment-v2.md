# AnnoVibe ⇄ pi-web 对齐 Roadmap v2

> 基线：AnnoVibe `0.8.135` / pi `0.84.2`；pi-web `0.8.9` / pi `0.84.2`
>
> 本文替代 `docs/archive/upgrade-plan-pi-web-alignment.md`（后者停留在 0.82.1，部分条目已落地）。
> 原则：**不整体 merge**。AnnoVibe 在会话索引、SSE replay、Workbench、GenUI、文档预览上更成熟；
> pi-web 在安全边界、扩展 UI、上下文加载、模型作用域与工程化上更成熟，按模块移植。

---

## 状态说明

- `[ ]` 未开始
- `[~]` 进行中
- `[x]` 已完成
- 工作量为粗估：S ≤ 0.5d，M 1–2d，L 3–5d，XL > 1 周

---

## Phase 0：安全边界（P0）

### [x] 0.1 文件系统白名单统一

**问题**

- `app/api/files/[...path]/route.ts` 已有一份内联白名单，但其他端点没有：
  - `app/api/file-tree/{write,delete,rename,mkdir,reveal}`
  - `app/api/file-watch`
  - `app/api/images/upload`
- 内联实现只做词法判断，**不处理 symlink 逃逸**。
- `file-tree/delete` 直接 `rmSync(recursive: true)`，路径完全来自请求体。

**方案**

- 新增 `lib/path-security.ts`：`isPathWithinRoots()` / `isExistingPathWithinRoots()`（realpath）。
- 新增 `lib/file-access.ts`：allowed roots = session cwd + 项目 registry + `~/pi-cwd-*` + 显式选择目录，
  5s 缓存 + `allowFileRoot()`。
- 所有读/写/watch/upload/delete/rename 端点统一调用。
- symlink 检查：已存在路径用 realpath 版本；新建路径用词法版本 + 父目录 realpath。

**验收**：从 `/tmp` 构造 symlink 指向 `/etc`，`/api/files` 读取返回 403；
对未授权路径调用 `file-tree/delete|write` 返回 403。

### [x] 0.2 Host / Origin 校验

**问题**：`proxy.ts` 仅在启用密码时校验 cookie；密码关闭时无 Host / Origin 防护，
存在 DNS rebinding 与跨站调用风险。

**方案**

- 新增 `lib/request-security.ts`：
  - Host 只允许 loopback、IP literal、`ANNOVIBE_HOSTNAME` / `ANNOVIBE_ALLOWED_HOSTS`
  - API 请求带 `Origin` / `Sec-Fetch-Site` 时校验同源
- 并入现有 `proxy.ts`，保留 cookie + TOTP 认证。
- `bin/pi-web.js` 启动 Next 时注入 `ANNOVIBE_HOSTNAME`。

**验收**：`curl -H 'Origin: https://evil.example' -X POST /api/file-tree/write` 返回 403。

### [x] 0.3 项目信任（Project Trust）

**问题**：`SettingsManager` 默认 `projectTrusted = true`。打开任意 cwd 的 session 会加载并执行
该仓库的 `.pi/extensions`、项目 settings、`.agents/skills`。

**方案**

- 新增 `lib/project-trust.ts`：
  - `getProjectTrustStatus()` / `trustProject()` / `projectTrustReloadOptions()`
  - 使用 SDK 的 `hasTrustRequiringProjectResources()` + `ProjectTrustStore`
- 新增 `app/api/project-trust/route.ts`（GET 状态 / POST 信任）。
- `startRpcSession()` 传入 `resourceLoaderReloadOptions`，未信任时项目资源保持 dormant。
- 新增 `components/ProjectTrustBanner.tsx`，在 ChatWindow 顶部提示并一键信任。
- 信任后销毁该 cwd 下**空闲**的 wrapper，使下一次启动加载项目资源。

**验收**：在含 `.pi/extensions/evil.ts` 的测试仓库打开 session，扩展不执行；
点击 Trust 后重新连接，扩展执行。

### [x] 0.4 配置写入原子化与凭据类型保护

- `app/api/models-config/route.ts` 改为 temp + rename + `0600`（`lib/atomic-file.ts`）。
- 写入前清理空 `models[].id`。
- `DELETE /api/auth/api-key/[provider]` 先比较 credential type，OAuth 凭据返回 409。
- models-config / auth 变更后调用 `invalidateModelsCache()`。

### [ ] 0.5 bash 大输出安全读取

- 若后续接入 `fullOutputPath`，必须：
  - 路径限定在 `tmpdir()` 且匹配 `pi-bash-*.log`
  - `O_NOFOLLOW` 打开
  - 校验路径确实出现在该 session 的历史条目中

---

## Phase 1：正确性与性能（P1）

### [x] 1.1 `entryIds` 与 `messages` 对齐

**问题**：`lib/session-reader.ts` 手工构造 `entryIds` 时只统计 `type === "message"`，
但 `piBuildSessionContext()` 还会输出 `custom_message` 与 `branch_summary`。
一旦分支中出现 `subagent-notify` 等 custom message，之后所有 `entryIds[idx]` 全部错位，
Fork / Continue 会指向错误节点。

**方案**

- `entryIds` 与 messages 使用同一套“context-visible entry”判定。
- `branch_summary` 转为可见的 custom 卡片（不再静默丢失）。
- [x] 升级 pi 0.84 后改用 SDK `buildContextEntries()`（messages 与 entryIds 同源）。

**验收**：构造含 custom message + branch summary 的 session，entryIds 与 messages 等长且逐条对应。

### [x] 1.2 SSE 事件投影

**问题**：`message_update` 事件同时包含累积 `message` 和 `assistantMessageEvent.partial`，
前端两者都不用后者。每个 delta 发送两份完整消息，长回复为 O(n²)；replay buffer 再放大 200 倍。

**方案（已完成）**

- [x] 服务端只转发 `assistantMessageEvent` 增量（去掉累积 `message` 与 `partial`，补 toolCall 元数据）；replay buffer 保存增量。
- [x] `lib/streaming-message.ts` 客户端 reducer 组装消息；兼容旧的 snapshot 形态。
- [x] `stream-session-manager` 同步从增量累积文本/工具调用。

### [x] 1.3 工具执行进度

- 处理 `tool_execution_update`，把 `partialResult` 最后一行作为 progress 展示。
- 覆盖 ChatWindow / StreamingStatusBar 的 `running_tools` 文案。

### [x] 1.4 模型列表缓存 / enabledModels / provider 列表

- 新增 `lib/models-cache.ts`：60s TTL + in-flight 合并 + generation invalidation。
- 新增 `lib/model-scope.ts`：支持 glob / 模糊匹配 / `:thinkingLevel` 后缀；
  无匹配时回退全部并给出 warning。
- `/api/models` 返回 `thinkingLevelPins` / `modelScopeWarnings`。
- provider 列表改为 capability-driven：
  - `builtinProviders()` 的 `auth.apiKey` / `auth.oauth`
  - credential type 去重
  - 修复 Anthropic 在 API-key 与 OAuth 两个列表中都不出现的 bug

### [x] 1.5 延迟加载 thinking / toolResult 图片

- `/api/sessions/[id]` 与 `/context` 支持 `deferThinking=1` / `deferMedia=1`；cache 会区分 deferred / full context 并按需重建。
- 新增 `/api/sessions/[id]/media?kind=thinking|image&blockIndex=…`（thinking 用 entryId，图片用 toolCallId）。
- 前端 thinking 展开时按需加载；toolResult 图片用 IntersectionObserver 进入视口后按需加载；kernel-plot 渲染结果保留内联 payload 以支持保存。
- 图片 block 保留原索引，`ImagePreviewGrid` 通过 `SessionMediaContext` 获取 sessionId。

### [x] 1.6 提示词恢复 / 草稿 / 队列可见性

- [x] 发送失败把文本与图片恢复回 composer（`chatInputRef.insertIfEmpty` + `addBase64Images`）。
- [x] per-session draft（文本；附件不跨会话保留）。
- [x] `get_state` 返回 `queuedMessages` + `pendingMessageCount`，新增 `clear_queue` 命令与 StreamingStatusBar 清除入口。
- [x] prompt admission 使用 `preflightResult`，POST 只在 preflight 通过后返回成功（失败由前端恢复输入）。

---

## Phase 2：扩展生态（P1）

### [x] 2.1 Extension UI 桥接

- [x] `startRpcSession()` 在构建自定义 prompt 前调用 `bindExtensions({ uiContext, mode: "rpc", commandContextActions })`。
- [x] 支持 `notify` / `select` / `confirm` / `input` / `editor` / `setStatus` / `setWidget`（string[]）/
  `setTitle` / `pasteToEditor` / `setEditorText`。
- [x] 新增 `components/ExtensionUi.tsx`：状态 chips、widget 文本块、通知、对话框（select/confirm/input/editor）。
- [x] `extension_error` 事件与 `extension_ui_response` 命令。
- [ ] `custom`（TUI component 渲染）暂不支持，返回 `undefined`。
- [x] `agent_settled`（pi 0.84）已转发并用于运行时/UI 收敛。
- [ ] `@earendil-works/pi-tui` 仅在实现 custom UI 时需要。

### [x] 2.2 动态斜杠命令

- [x] `get_commands` 汇聚 extension commands + prompt templates + skills。
- [x] 斜杠菜单新增 “Skills & Commands” 分组，显示来源标签，dormant skill 排在后面并标记。

### [x] 2.3 插件与 Skills 更新

- [x] `/api/plugins` + `PluginsConfig`：列出已配置包与资源数量，支持 install / update / remove；全局与项目级；项目安装走 SDK 的 trust 校验。
- [x] `lib/skill-lock.ts` + `lib/skill-updates.ts` + `/api/skills/check|update`（skills.sh / git 更新检查），`/api/skills` 附带 `install` 元数据，Skills 设置页支持显式检查与一键更新。

---

## Phase 3：UX（P2）

- [x] `@` 文件自动补全：`lib/file-fuzzy.ts` + `/api/file-index`（git ls-files / 有上限 walk），支持 quoted path、键盘导航、truncated 时服务端搜索。
- [x] 每轮回复底部显示“本轮写入的文件”（`lib/turn-written-files.ts` + `TurnWrittenFiles`）。
- [x] 工作区记忆：切换项目恢复上次 session（`lib/workspace-memory.ts` + SessionSidebar 恢复 effect）。
- [x] 会话导出 HTML（`/api/sessions/[id]/export`，使用 pi 的 `exportFromFile`；未移植深层树递归 patch）。
- [x] `!` / `!!` 直接 shell（`executeBash` + `bashExecution` 渲染 + SSE 实时输出 + abort）；truncated 时仅展示 `fullOutputPath` 文本，尚未提供下载路由。
- [x] 浏览器通知（后台完成 / 扩展弹窗）：首次发送或运行 shell 时请求权限；仅在页面隐藏/失焦时提示。
- [x] 文件 tab 的滚动位置与显示模式保持（`FileViewerState` 存在 Tab 上；文本查看器 150ms 节流保存 scrollTop / preview / diff / wrap）。

---

## Phase 4：pi SDK 升级（独立轨道）

目标 `0.84.2`。关键 breaking change：

| 版本 | 变化 | 影响 |
|---|---|---|
| 0.80.4 | `agent_settled`、CLI 等价 model scope 导出 | 会话收敛、enabledModels |
| 0.80.8 | `ModelRuntime` 取代 `modelRegistry`/`authStorage`；`AuthStorage` 不再导出 | `/api/auth/*`、`/api/models`、rpc-manager 迁移 |
| 0.81 | `get_available_thinking_levels`、usage 统计、retry 事件 | thinking / usage |
| 0.82 | 流式 bash、OpenRouter/Kimi OAuth | 可选 |
| 0.83 | TypeBox 1.3.7 移除旧 API | 检查自有 extension |
| 0.84.0 | `message_update` 只发 delta，移除累积 `message` / `partial` | **必须先移植 delta reducer** |

执行顺序（分支 `feat/pi-084-upgrade`）：

1. [x] 已在 0.80.2 上移植 delta reducer（`lib/streaming-message.ts`），服务端只发增量。
2. [x] 三个 pi 包升级到 0.84.2；迁移 `ModelRuntime` + API key / OAuth / logout 路由。
3. [x] 重新验证 `models.json` thinking-level 回填（v0.8.128）。
4. [x] 接入 `buildContextEntries` / `resolveModelScopeWithDiagnostics` / `agent_settled`。

备注：0.84.2 的 `message_update` 实际仍带 `assistantMessageEvent.partial`；`projectClientEvent()` 继续剥离，
线上仍是 delta-only。`lib/model-scope.ts` 保留给 `/api/models`（需要先按 models.json 过滤，再套 enabledModels），
session 启动使用 SDK 的 `resolveModelScopeWithDiagnostics()`。

---

## Phase 5：工程化

- [x] `npm test`（`node --experimental-strip-types --test`）+ CI test step。
- [x] 为 `path-security`、`model-scope`、`provider-listing`、`request-security` 补纯函数测试（session-reader / sse-replay 已有覆盖）。
- [x] 短 ADR：`docs/adr/0001` 文件/请求边界、`0002` 项目信任、`0003` SSE 与延迟 payload。
- [x] 更新 `AGENTS.md` 的 File Map 与 trap 说明。

---

## 不建议照搬

- Git worktrees（对生信流程收益低，路径处理成本高）
- 全量 i18n（除非产品需要英文 UI）
- 完成提示音（v0.8.127 已主动移除）
- models.dev 价格目录（已移除 cost 展示）
- pi-web 的 session list 缓存 / SSE 连接逻辑（AnnoVibe 现有实现更强）
- pi-web 的 fork-destroy workaround（AnnoVibe 已用 `createBranchedSession`）

---

## 执行记录

| 日期 | 内容 |
|---|---|
| 2026-10-23 | 创建 v2 roadmap |
| 2026-10-23 | pi SDK 0.80.2 → 0.84.2（分支 `feat/pi-084-upgrade`）：`AuthStorage`/`ModelRegistry` → `ModelRuntime`（models / provider listing / api-key / OAuth login / logout）、`session-reader` 改用 `buildContextEntries()`、session 启动接入 `resolveModelScopeWithDiagnostics()` + `scopedModels`、`agent_settled` 贯通；`PlainTextTheme` 补 `text` token；冒烟验证模型列表/默认模型/thinking、真实对话、tool call 流、entryIds、fork、live SSE + replay |
| 2026-10-23 | 落地 Skills 更新检查：`lib/skill-lock.ts`（global `~/.agents/.skill-lock.json` / XDG + project `skills-lock.json`，兼容 `.agents/.skill-lock.json`）、`lib/skill-updates.ts`（GitHub tree / skills.sh snapshot、可注入 fetcher、错误隔离与请求去重）、`/api/skills/check|update`、`/api/skills` install 注解、`SkillsConfig` 的 Check updates / Update 入口；新增 16 个纯函数单测 |
| 2026-10-23 | 落地 Phase 0（文件白名单 / Host-Origin / 项目信任 / 原子写与凭据保护）、Phase 1.1–1.6（entryIds、SSE 投影、工具进度、models 缓存+enabledModels+provider capability、thinking/图片延迟加载、prompt recovery、draft、queue 可见性、preflight admission）、Phase 2.1–2.2（extension UI 桥接、动态斜杠命令）、Phase 2.3 插件管理、Phase 4 前置 delta-only 流式（`lib/streaming-message.ts` + 服务端投影）、Phase 3 完成（@ 文件补全、本轮写入文件、会话导出、工作区记忆、`!`/`!!` shell、浏览器通知、文件 tab 状态保持）；新增 72 个单测并接入 CI。`tsc` / `lint` / `npm test` 全绿。集成验证：项目扩展的 `setStatus` / `setWidget` / `notify` / 自定义命令 / `confirm` 对话框（含 `extension_ui_response`）均通过；file-index 的 git/walk、越权 403、会话导出 200 均通过；`bash` 执行、`!!` excludeFromContext、`abort_bash` 均通过；浏览器通知逻辑由单测覆盖；插件 API 的本地包 install/list/remove 闭环通过 |


---

## 交接与后续执行

- 总交接：`docs/NEXT-SESSION-HANDOFF.md`
- 可直接粘贴到新 session 的提示词：
  - `docs/prompts/00-context-primer.md`
  - `docs/prompts/01-skills-update-check.md`
  - `docs/prompts/02-pi-084-upgrade.md`
  - `docs/prompts/03-regression-verification.md`
  - `docs/prompts/04-release.md`

当前剩余：

1. `feat/pi-084-upgrade` 的完整手动回归（OAuth 登录、API key 保存/删除、compact、extension UI、延迟 payload、项目信任）
2. 可选项：viewer 状态 localStorage 持久化、大输出下载、PWA/i18n
