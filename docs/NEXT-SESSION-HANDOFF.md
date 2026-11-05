# AnnoVibe 工作交接

> 当前基线（2026-11-02）
>
> - AnnoVibe `0.8.169`（`package.json`；`v0.8.169` 已打 tag 并发布，npm `latest` = 0.8.169）——`main` == `origin/main`
> - pi SDK `1.4.0`（真实模型回归通过，见 `docs/pi-1.4-upgrade-notes.md`）；`next` `16.4.3`
> - 门禁：`tsc` / lint（0 warning）/ `npm test` **768** / `node scripts/audit-prod.mjs`（通过，1 条
>   minimatch allowlist）；`npm audit --omit=dev` 报 **3 moderate**（同一条 advisory
>   `GHSA-G3HV-75WG-M249`，上游无 fix，**不再是 0**）；全量 `npm audit --include=dev` 为 **29 项**
>   （0C/3H/18M/8L；剩余 high 是 `linkify-it` ×2 与 `pdfjs-dist`，需 major 6.x）。
> - `npm run test:api` **90/90**（含 fork / in-session branch / `POST /api/agent/new` 的 `parentSessionId`
>   header 物化、file-tree symlink 逃生、ADR-0005 的 Host 闸门）与浏览器冒烟
>   **53/53**（`--many 300` 时 56/56）为当前基线值；断言数以脚本实际输出为准，增删断言时
>   同一 commit 改本文与 `docs/prompts/00-context-primer.md`。
> - 2026-11-02 的 models.json 写盘闸门两批（`npm test` 633 → 664，`test:api` 70 → 78）：**0.8.168**（债务 §13
>   的形状护栏）—— `PUT` 的 `providers` 必须存在且是对象，否则 `400 MODELS_CONFIG_SHAPE`，`test:api` 22a/22b；
>   **0.8.169**（债务 §10 关账）—— 写盘管线 `① body → ② 形状 → ③ 读盘 → ④ 字段 → merge → sanitize → 写盘`，
>   字段闸门 `validateModelsConfigFields()` 拦住 `contextWindow`/`maxTokens` 非正整数、`models[].id` 空/重复、
>   cost 负价、`tiers[]`/`promptCache`/`inputLimits` 越界与 `modelOverrides` 的 `tiers[]`/`input[]` 缺口
>   （`400 MODELS_CONFIG_INVALID` + `fields[]`，`test:api` 22c–22h）；`sanitize` 补齐 cost 四个 rate、逐条清洗
>   `tiers[]`、`input` 收敛到 `["text","image"]`；客户端 `parseNumericField()` + footer 首条 issue + Save 禁用。
>   细节见 `CHANGELOG.md`；下一步的 revision/409 进阶项见 `docs/tech-debt.md` §15。
> - 2026-11-02 随 0.8.167 发布的三个提交（`npm test` 630 → 633，`test:api` 68 → 70）：N3 `bc9c037`
>   （会话 header 物化统一）、Host 白名单细化 `eae4432`、`test:api` 18n/18o `35028ec` —— 18n/18o 钉住
>   `POST /api/agent/new` 带 `parentSessionId` 时先物化子会话 header（首行且只一条、`parentSession` 指回父文件、
>   随后可读可列）；`hasExplicitHostAllowList()` 不再把绑定地址 / IP 字面量 / loopback 名算作显式白名单
>   （ADR-0005 Amendment）。
>
> - 2026-11-03 **0.8.173「流不崩」**（`npm test` 691 → **707**；`test:api` / `smoke:ui` 断言未变，仍 85 / 49 / 52）：
>   流式装配不再留空洞 —— `updateContentBlock` 用 `padding` 占位块填空（`lib/content-blocks.ts`），
>   `planEventReplay` 在**无游标且缓冲已裁剪**时改报 `replayGap: true`（走既有 `replay_gap → reload`，
>   并 `reset` 流式气泡），九处 `message.content` 迭代点统一 `isContentBlock()` 守卫，
>   `MessageErrorBoundary` 细到单条消息（一条坏消息不再白屏整个 shell）。背景见 `docs/tech-debt.md` §18。
> - 2026-11-03 **0.8.174「协议不是文案」**（`npm test` 707 → **724**）：`setWidget` 里的机器载荷不再当文案渲染。
>   `lib/subagent-widget.ts` 解析 `subagent-async` 的 `PI_SUBAGENT_ASYNC_JSON:`（前缀/`kind`/`version` 白名单、
>   `runs≤20`/`children≤8`/`depth≤3`、字段截断、256 KB 预拒），`classifyExtensionWidgets()` 让渲染层
>   **永远拿不到原始 lines**，未知 `PI_*_JSON:` 一律丢弃；`ExtensionStatusBar` 改为一行
>   `subagents: 2 running · 1 failed` chip 并尊重 `placement`；`lib/subagent-run.ts` 的
>   `mergeSnapshotRuns()` 让 subagent 面板在 lane **运行中**就能看到（快照 state 覆盖文件派生 status）。
>   真实报文实测：1373 字符原始 JSON → 33 字符 chip。债务 §17 关账。
> - 2026-11-03 **0.8.175「删会话不再撕裂兄弟会话文件」**（`npm test` 724 → **734**，`test:api` 85 → **89**）：
>   债务 §19（Wave 3 的第一项，风险最高的一项）。`DELETE /api/sessions/[id]` 重挂子会话改成三步 ——
>   有界首行筛选（`lib/session-reparent.ts`）、跳过 `isBusy()` 的 child、`writeFileAtomicSync()` 原子写
>   并保留原 mode。旧实现「读全文 + `writeFileSync`」在 `open("w")` 阶段先截断，崩在中间即留下截断的
>   会话文件，并与正在追加的 child 抢写。`test:api` 26a–26d 钉行为语义（**但不能探测旧缺陷**，见 §19）。
> - 2026-11-03 **0.8.176「错误说人话」+ umask 修正**（`npm test` 734 → **750**）：Wave 3 收尾。
>   ① `lib/provider-error.ts` + `lib/provider-error-message.ts`：provider 失败分类（503/429/529/5xx/超时/
>   断网/额度/凭据/上下文溢出/中断），所有可见文案都是封闭模板，原始字节只进 `detail`（折叠展示）；
>   **显式 HTTP 状态优先于正文措辞**（503 正文写着 "too busy" 也仍按 503 归类），而「额度耗尽」与
>   「上下文溢出」优先于状态（额度耗尽同样回 429，按状态归成"限流重试"会永远循环）。
>   **SDK 拥有重试策略**，`retryable` 只是渲染提示。
>   ② **0.8.175 的 umask 缺陷修复**：`writeFileSync({mode})` 会被 umask 掩掉，`022` 主机上 0664 静默变 0644
>   （本机 umask 是 `002`，所以本地全绿、CI 全红）。改为 `chmodSync` 后再 rename，并用显式 umask 的用例钉住。
> - 2026-11-03 **0.8.177「静默失败收口」**（`npm test` 750 → **759**，`test:api` 89 → **90**）：Wave 4。
>   ① `destroy()` 现在给 SSE listeners 广播 `session_detached`（直接投递、**不进重放缓冲**），events 路由收到即
>   终结流 —— 修掉「标签页静置 10 分钟 → wrapper 被销毁 → 下一次 prompt 建了新 wrapper 但浏览器挂在旧的
>   listener 列表上 → 回复根本不流、只在 reconcile 后才出现、全程零报错」；客户端 `session_detached` → `reset` +
>   `reconcile`，`test:api` 27a 真开一条 SSE 再 DELETE，断言流**真的关闭**且事件到达。
>   ② SSE 帧的「解析失败」与「处理器抛错」分开：`lib/sse-reader.ts` 新增 `onHandlerError`，
>   `useAgentStream` 只把 `JSON.parse` 包在 try 里，处理器异常走节流上报（30s/会话）——
>   以前两者同一个空 `catch`，丢一个 `message_end`/`bash_done` 看起来就像「UI 随机忘了最后一条消息」。
>   ③ `tool_execution_update` 在 wire 层只发一行 `progress`（`getToolExecutionProgress()`），不再转发累积快照
>   （bash 每 100ms 一份、最多 50KB，200 条重放缓冲里能占 ~10MB）。
>   ④ `!cmd` 的实时输出有 200 KB 上限（`lib/bash-live-buffer.ts`，保留尾部 + 截断标记），
>   `!yes` 不再把整段输出堆进 React state。
> - 2026-11-03 **0.8.178「视觉验证进门禁」**（`npm test` 759 → **763**，`smoke:ui` 49 → **53**，
>   `--many 300` 52 → **56**）：把两轮人工截图才发现的缺陷变成断言。`/smoke` 新增两块 fixture
>   （Extension Strip / Retry Banner），渲染**真实组件**（`ExtensionStatusBar` / `ExtensionBelowEditorBar` /
>   `RetryBanner`），四条断言：快照渲染成 chip 且区块内不出现 `PI_`/`async-status-snapshot`；
>   `belowEditor` widget 的 y 坐标在 composer 底边之下；重试条折叠态**整块不含 `{`**；点开 `详情` 才出现负载。
>   `RetryBanner` 从 `ChatInput` 抽出（渲染层不再拥有文案），`lib/extension-widget-placement.ts` 提供
>   `splitByPlacement()` 纯函数 + 4 条单测。**反向对照已做**：故意让 `ExtensionBelowEditorBar` 返回 null 后
>   恰好只有那条断言变红（52/53），证明不是空转。
>   未覆盖：`ChatWindow` 是否真的把 `ExtensionBelowEditorBar` 挂在 `<ChatInput>` 之后，没有断言（需要真实会话 +
>   扩展才写 widget）。
> - 2026-11-03 **0.8.179「账要对」**（`npm test` 763 → **768**）：`get_state.messageCount` 不再写死 0（真实
>   消息条目数）；`withLatestEntryId()` 改为身份优先 + 尾部 20 条窗口（`lib/entry-match.ts`），超出窗口退回
>   `syntheticEntryId()` —— 以前每次 `message_end` 会全量扫描并对每个候选 `JSON.stringify`；删掉零调用点的
>   `hooks/useStreamSnapshot.ts`。
> 0.8.146–0.8.152 已发布，新会话必须知道的行为变化（细节见 `CHANGELOG.md`）：
> 自动 fork 默认关闭 + `forkSettingsVersion: 1` 迁移（0.8.146）；`web-auth.json` 损坏 fail-closed、
> SVG/HTML 沙箱、`reveal` 去 shell（0.8.148）；会话尾窗 `limit`/`offset` + 流式 markdown 前缀（0.8.149）；
> 分支叶子 pin 与符号链接写入拒绝（0.8.150）；`X-Forwarded-*` 仅在 `ANNOVIBE_TRUST_PROXY_HEADERS` 为真时参与同源判断（0.8.151）。
> 0.8.152 改文件树 entry 语义（delete/reveal/rename 不解析最后一段）、授权改用 `realpathSync.native` 语义、
> 符号链接项目根不再 `ELOOP`、`/smoke` 加生产门禁。0.8.153–0.8.155 见 `CHANGELOG.md`；0.8.156–0.8.160 是模型配置/凭据写-only 往返的连续加固。
>
> **下一步看债务清单，不要从 roadmap 开工**：`docs/tech-debt.md`（每条带现状 / 触发条件 / 验收 /
> 出处）。0.9 工作包 **A–G 全部已关闭**，`docs/roadmap-0.9.md` 已标 CLOSED，仅作历史施工图。
> 已完成：**A（CI 守卫）**、**B（文档归档）**、**C（API 集成测试）**、**D（真实模型验证）**、
> **E（模块拆分）**、**F（安全响应头）**、**G（会话规模）**。D 验证了 plot run / memory / subagent；
> goal 验证后按用户决定移除，`kernel_plot_render`/save 因缺少 render API 一并移除。
> 每个工作包都有可直接粘贴的提示词：`docs/prompts/05`–`11`。
>
> 先读：`AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/tech-debt.md`、`docs/adr/0001`–`0005`。
> `docs/roadmap-0.9.md` 已 CLOSED，仅作历史。本文余下内容是 **pi-web 对齐 v2 阶段的历史记录**，仅作背景参考；
> 已完成/已废弃的设计稿已移至 `docs/archive/`（见 `docs/archive/README.md`）。

---

## 零、本轮改动（2026-06-19）

### ADR-0005：自定义域名访问不再需要任何参数

**现场**：`https://<自定义域名>`（Cloudflare 隧道 + 密码已设）→ `403 {"error":"Untrusted request"}`，
即使把域名加进 `ANNOVIBE_ALLOWED_HOSTS`，浏览器请求仍 403（TLS 终止在隧道，`Origin: https://…` 永远比不上
推导出的 `http://…`）。两项都要环境变量，漏一个就是同一个无法诊断的 403。

**为什么不是「删掉白名单」**：Origin 检查挡不住 DNS rebinding（rebind 后请求在浏览器眼里就是同源，
`Origin` 与 `Host` 推导值必然相等），Host 白名单是唯一的 anti-rebinding 门。但它只在「没人别的门时」才有价值：
设了密码后，cookie 是 `HttpOnly; SameSite=Lax` 且按 host 分发（rebind 页面拿不到），剩下可碰的只有
`public` 类（登录页 / `/api/auth/login` / `/api/auth/status`），唯一的写路径是**全局 10 次/小时 + 30 分钟锁定**的
密码猜测（`lib/auth-rate-limit.ts`，而且锁的是你自己的 IP）。

**改动**（三个文件 + 一个 ADR）：

- `lib/auth-config.ts` 新增 `hostAllowListRequired(state, explicitHostList)`：配置不可读 / 无密码 / 显式配置 → 强制；
  有密码且无显式配置 → 不强制。
- `proxy.ts` 把 Host 与 Origin 两道门拆开评估（Origin 永不放宽），放行未列出的 Host 时**每进程每个 Host 只**
  打一行 warn（上限 20 条，字段先 sanitize + 截断）。
- `lib/request-security.ts`：`X-Forwarded-Host` / `-Proto` 始终参与同源推导（不再受 flag 控制；
  `ANNOVIBE_TRUST_PROXY_HEADERS` 现在只管 `X-Forwarded-For`），新增 `hasExplicitHostAllowList()`
  （并把 `--hostname 0.0.0.0` / `::` 这种**绑定地址**从「显式配置」里排除）。

**安全边界没变的地方**：无密码模式（`web-auth.json` 缺失 / `enabled: false`）仍强制白名单；
配置不可读仍强制（fail closed）；显式 `ANNOVIBE_ALLOWED_HOSTS` / `ANNOVIBE_HOSTNAME` / `-H host`
永远优先——这个改动只能**放宽默认值**，不会解开有人刻意收紧的设置。残留风险写进了 ADR 的
「Accepted risks」（无密码 + Host 改写的反代仍按 loopback 放行，这是旧有局限）。

**验证**：`tsc` / `lint` 干净；`npm test` **628 → 630**；`npm run test:api` **62 → 68**（在仓库副本内
`next build` 后实测两次：`68/68`，含 11a–11c / 12b / 12c / 16b–16d）。本工作区正被 `next dev` 占用，
所以没在本目录 build（AGENTS 的规矩）。

**本机那台还是 0.8.164，没有这个行为**：已在 0.8.166 发布（`latest` 现为 0.8.167）；远端机器 `annovibe update` 后即生效。0.8.165 及更早仍需临时顶：
`ANNOVIBE_ALLOWED_HOSTS=<域名> ANNOVIBE_TRUST_PROXY_HEADERS=1 annovibe restart`。

### N3：会话 header 物化统一（0.8.167，`bc9c037`）

债务 §8 落地：新增 `lib/session-header-file.ts` 的 `materializeSessionHeader(path, header)`
（递归建父目录 + 单行 JSONL + `flag: "wx"`，与 SDK `_persist()` 的 `openSync(path, "wx")` 一致），
**三处**调用点全部改用它 —— `lib/rpc-manager.ts` 的 fork 空会话分支与 `openOrCreateSessionManager()`，
以及 `app/api/agent/new/route.ts` 的 `parentSessionId` 分支（审稿时发现的第三处，原本也是 `w`）。
失败语义因此统一：文件已存在一律 `EEXIST`，不再有「截断别人的会话」的写法。
新单测 `lib/session-header-file.test.mjs`（3 条）钉住单行 JSONL、`EEXIST` + 第一次内容一字不变、
`parentSession`/`id`/`version` 原样落盘；`npm test` **630 → 633**。
`test:api` 当时 **68/68**（18k–18m 与新建会话路径在 `/tmp` 生产构建副本内实测，含 `parentSessionId` 分支的一次性探针）；
随后 `35028ec` 把那份一次性探针固化成 18n/18o，基线因此变成 **70/70**。
**已随 0.8.167 发布**。

### models / provider 增删审稿 → `docs/tech-debt.md` §10–§14

结论：凭据写-only 的往返（墓碑 / `apiKeyFrom` / header 名大小写不敏感）是扎实的，缺的是
**落盘前的第二道闸门**。§10 已由上一轮并入；本轮补上 §11–§14（model id 改名丢 model 级 header、
provider 内联 apiKey 无删除通道、整份 PUT 无并发 / 形状护栏、`ModelsConfig` 增删路径的局部杂质）。
两条「立刻」仍然有效：数值域会让整份 `models.json` 变非法；`models[]` 无身份校验。
对照实现：`/Volumes/process/tmp/agents/deepseek-harness` 的 `packages/client/ui-settings-models`
（**抄结构，不要抄代码**）。

---

## 一、已经完成的内容

### Phase 0 — 安全边界

- 文件系统统一白名单：`lib/file-access.ts` + `lib/path-security.ts`
  - allowed roots = session cwd + 项目 registry + `~/pi-cwd-*` + 显式选择目录
  - 已存在路径走 `realpath`；新路径检查最近存在祖先
  - 覆盖 `/api/files`、`/api/file-tree/*`、`/api/file-watch`、`/api/images/upload`
- Host / Origin 校验：`lib/request-security.ts` + `proxy.ts`
  - `ANNOVIBE_HOSTNAME` / `ANNOVIBE_ALLOWED_HOSTS`
- 项目信任：`lib/project-trust.ts`、`/api/project-trust`、`ProjectTrustBanner`
  - `bindExtensions()` 在自定义 prompt 之前执行
- `models.json` 原子写（`lib/atomic-file.ts`）
- API-key 删除时校验 credential type

### Phase 1 — 正确性与性能

- `entryIds` 与 `custom_message` / `branch_summary` 对齐
- SSE delta-only：`lib/agent-event-wire.ts` + `lib/streaming-message.ts`
- 工具执行进度：`tool_execution_update`
- 模型缓存 / `enabledModels` / capability-driven provider 列表
- thinking / toolResult 图片延迟加载：
  - `lib/context-deferral.ts`
  - `/api/sessions/[id]/media`
- prompt recovery、per-session draft、queued messages、`clear_queue`、preflight admission

### Phase 2 — 扩展生态

- Extension UI 桥接：
  - dialogs / notify / status / widget / setEditorText / `extension_ui_response`
  - `components/ExtensionUi.tsx`
- 动态斜杠命令（extension / prompt / skill，dormant 标记）
- 插件管理：`/api/plugins` + `PluginsConfig`

### Phase 3 — UX

- `@` 文件补全：`lib/file-fuzzy.ts` + `/api/file-index`
- 本轮写入文件：`lib/turn-written-files.ts` + `TurnWrittenFiles`
- 工作区记忆：`lib/workspace-memory.ts`
- 会话导出 HTML：`/api/sessions/[id]/export`
- `!` / `!!` shell：`executeBash` + `bashExecution` 渲染 + abort
- 浏览器通知：`lib/browser-notifications.ts`
- 文件 tab 滚动/模式保持：`lib/file-viewer-state.ts`

### 验证基线

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test   # 102 tests
```

---

## 二、剩余工作

> **本节已被 `docs/roadmap-0.9.md` 取代**（0.8.138–0.8.144 期间完成了：
> API 凭据加固、错误脱敏、pi 1.4 升级、lockfile 治理、7+ 个模块拆分、事件 reducer、
> 浏览器冒烟与夹具脚本）。以下保留为当时的分阶段清单，仅供回溯。

### （历史）按推荐顺序

### A. Skills 更新检查（已完成）

实现位置：

- `lib/skill-lock.ts` — global / project lock 解析与 `install` 注解
- `lib/skill-updates.ts` — GitHub tree（global）/ skills.sh snapshot（project）比较，可注入 fetcher
- `lib/skills-service.ts` — 加载 skills 并附带安装信息（项目资源仍走 project trust）
- `app/api/skills/check/route.ts`、`app/api/skills/update/route.ts`
- `components/SkillsConfig.tsx` — 显式 Check updates / 单 skill Update

验证：`tsc` / `lint` / `npm test`（118 tests）。

以下为原始需求记录（已实现，保留便于回溯）：

**目标**：在 Skills 设置页显示已安装 skill 是否有上游更新，并支持一键更新。

**现状**

- `app/api/skills/route.ts` 只返回 `DefaultResourceLoader` 加载的 skills，没有安装来源/版本信息。
- `app/api/skills/install/route.ts` 通过 `npx skills add` 安装。
- 没有 `.skill-lock.json` 读取和上游版本对比。

**可参考的 pi-web 实现**

- `lib/skill-lock.ts`
- `lib/skill-updates.ts`
- `lib/skills-service.ts`
- `app/api/skills/check/route.ts`
- `app/api/skills/update/route.ts`
- `components/SkillsConfig.tsx` 的 update 区域

**关键点**

- lock 文件：`~/.agents/.skill-lock.json` 或 `$XDG_STATE_HOME/skills/.skill-lock.json`
- 更新检查要可注入 fetcher / git resolver，避免测试触网
- 检查是显式动作，不要放到 GET `/api/skills`
- 更新走 `npx skills add ... --skill <name> -y --agent pi`，项目级加 `-g` 的反向逻辑需按 scope 处理
- 网络操作设置 timeout / abort，失败只影响该 skill

**验收**

- 无网络时页面仍能显示 skills
- 点击 “Check updates” 才发起网络请求
- 单测覆盖 lock 路径解析、git/npm 版本比较、update 参数构造

---

### B. pi SDK 0.84.2 完整升级（已完成，分支 `feat/pi-084-upgrade`）

已完成：依赖升级、`ModelRuntime` 迁移（models / provider listing / API key / OAuth / logout）、
`buildContextEntries()`、`resolveModelScopeWithDiagnostics()` + `scopedModels`、`agent_settled` 贯通、
`PlainTextTheme` 修复。冒烟：模型列表/默认模型/thinking、真实对话、tool call 流、entryIds、fork、live SSE + replay。
剩余：OAuth/API key 写入路径、compact、extension UI、延迟 payload、项目信任的手动回归。

以下为原始需求记录（保留便于回溯）：

**为什么必须单独做**

0.80.8 是 breaking change：`AuthStorage` 不再导出，`ModelRuntime` 取代 `ModelRegistry`/`authStorage`。
0.84.0 又移除了 `message_update` 的累积 `message`/`partial`。delta reducer 已经提前落地
（`lib/streaming-message.ts`），但模型/认证层仍需迁移。

**分支**

```bash
git switch -c feat/pi-084-upgrade
```

**必须改的文件**

| 文件 | 变化 |
|---|---|
| `package.json` / `package-lock.json` | 三个 pi 包统一升到 `0.84.2`，新增 `@earendil-works/pi-tui`（custom UI 需要） |
| `lib/rpc-manager.ts` | `createAgentSessionServices({ modelRuntime })`；`services.modelRuntime`；`getModel` 代替 `ModelRegistry.find`；`agent_settled`；`buildContextEntries`；启动时 `resolveModelScopeWithDiagnostics` |
| `lib/pi-types.ts` | `ModelRuntime` / Provider / Auth 类型 |
| `app/api/models/route.ts` | `ModelRuntime.create()` + `resolveModelScopeWithDiagnostics` |
| `app/api/auth/all-providers/route.ts` | `ModelRuntime.getProviders()` + capability |
| `app/api/auth/providers/route.ts` | 同上 |
| `app/api/auth/api-key/[provider]/route.ts` | `provider.auth.apiKey.login(interaction)` + credential store |
| `app/api/auth/login/[provider]/route.ts` | `ModelRuntime.login(provider, "oauth", interaction)`；把 `AuthPrompt`/`AuthEvent` 映射到现有 SSE 协议 |
| `app/api/auth/logout/[provider]/route.ts` | `ModelRuntime.logout` |
| `lib/provider-listing-runtime.ts` | 直接用 `ModelRuntime.getProviders()` / `getProviderAuthStatus` / `listCredentials` |
| `lib/models-cache.ts` | `ModelsData` 结构可能变化 |
| `lib/session-reader.ts` | 用 `buildContextEntries()` 替换手写 entryIds 映射 |

**API 映射（0.80.2 → 0.84.2）**

```ts
// before
const authStorage = AuthStorage.create();
const registry = ModelRegistry.create(authStorage);
const all = registry.getAvailable();

// after
const modelRuntime = await ModelRuntime.create();
const all = modelRuntime.getModels();          // sync
const available = await modelRuntime.getAvailable(); // async
const model = modelRuntime.getModel(provider, modelId);
const status = modelRuntime.getProviderAuthStatus(provider);
const display = modelRuntime.getProvider(provider)?.name;
```

```ts
// services
const services = await createAgentSessionServices({
  cwd,
  agentDir,
  settingsManager,
  modelRuntime,
  resourceLoaderOptions: { ... },
  resourceLoaderReloadOptions: trustReloadOptions,
});
// services.modelRuntime / services.settingsManager / services.resourceLoader
```

```ts
// OAuth login
await modelRuntime.login(provider, "oauth", {
  signal,
  prompt: async (prompt) => { /* text/secret/select/manual_code -> SSE */ },
  notify: (event) => { /* auth_url/device_code/progress -> SSE */ },
});
```

```ts
// API key
const credential = await modelRuntime.getProvider(provider)?.auth.apiKey?.login({
  signal,
  notify() {},
  prompt: async (prompt) => { /* secret -> apiKey */ },
});
await storeProviderCredential(provider, credential); // 或由 CredentialStore 持久化
```

**必须保留的 AnnoVibe 逻辑**

- soul / harness / memory 自定义 system prompt
- plot-kernel (run/inspect/stop/artifacts) / memory inline extensions
- workbench kernel state / GenUI prompt
- IM channel prompt
- session index / projection cache / live refresh
- context deferral + media endpoint
- extension UI bridge（`bindExtensions` 顺序）
- `models.json` thinking-level 回填（v0.8.128）：0.84 的合并语义变了，需重新验证

**容易踩的坑**

- `ModelRuntime.create()` 默认不联网；不要在每个请求里 `refresh({ allowNetwork: true })`
- `getAvailable()` 是异步的；不要沿用同步 `getAvailable()` 调用
- `ModelRegistry` 仍然存在，但构造参数变成 `new ModelRegistry(modelRuntime)`；优先直接用 `ModelRuntime`
- `auth.json` 一个 provider 只有一条 credential；删除 API key 时必须校验 type
- OAuth 登录的 `prompt()` 返回 option id（select）或文本；`notify()` 事件协议与旧 `onAuth/onDeviceCode` 不同
- 0.84 `message_update` 只有 `assistantMessageEvent`；现有 delta reducer 已兼容，但要在升级后确认 `message_start` / `message_end` 仍带 `message`
- `agent_settled` 要在 SSE/前端补上：`agent_end` 后仍可能 retry/compaction/follow-up，不能立即结束 UI
- 0.83 TypeBox 1.3.7 移除了旧 API；检查 `lib/plot-kernel-extension.ts` 等自定义 extension（当前未使用 TypeBox，升级后复核）
- 升级后重新跑 `npm test`、typecheck、lint、以及至少一次真实对话（模型切换 / thinking / fork / extension / shell）

**验收**

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

外加手动回归：

- 模型列表、默认模型、thinking 档位
- API key 保存/删除、OAuth 登录/登出
- 新建会话、prompt、fork、navigate_tree
- extension status/widget/dialog
- `@` 文件、shell、延迟 thinking/图片
- 项目信任、文件访问边界

---

### C. 可选后续

- 文件 tab 状态持久化到 localStorage（目前只在内存中跨 tab 保持）
- 大输出 `fullOutputPath` 下载路由（需参考 pi-web 的 path/toolCallId 校验）
- PWA / 移动端细节
- i18n（除非产品明确需要英文界面）

---

## 三、通用约束

- **不要运行 `next build`**（日常开发）；发布前才构建。
- 日常验证只用：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

- 不要自行 bump 版本或发版，除非用户明确要求；发版流程见 `AGENTS.md` 的 Release Rules。
- 新增文件系统 API 必须走 `lib/file-access.ts`，不要写 route-local `startsWith`。
- 新增 SSE 事件必须先经过 `lib/agent-event-wire.ts` 的投影思路，避免把完整快照塞进每个 delta。
- 新会话上下文入口的语义（`custom_message` / `branch_summary` / `bashExecution`）必须与 `entryIds` 对齐。
- 项目级资源（extensions / skills）必须经过 project trust。
- 修改 extension 绑定顺序时，记得重新应用自定义 system prompt。

---

## 四、提示词文件

| 文件 | 用途 |
|---|---|
| `docs/prompts/00-context-primer.md` | 新 session 开场，贴一次，建立上下文 |
| `docs/prompts/01-skills-update-check.md` | 实现 skills 更新检查 |
| `docs/prompts/02-pi-084-upgrade.md` | pi 0.84 完整升级（独立分支） |
| `docs/prompts/03-regression-verification.md` | 升级后/大改后的回归验证 |
| `docs/prompts/04-release.md` | 发版流程（按 AGENTS.md） |

建议顺序：

1. `00-context-primer` + `01-skills-update-check`
2. `00-context-primer` + `02-pi-084-upgrade`（分支）
3. `03-regression-verification`
4. 用户确认后再 `04-release`
