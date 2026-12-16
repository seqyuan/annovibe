# Changelog
## v0.8.232 — 2026-12-17

Qoder 模型设置借鉴收尾：P4a 免鉴权占位 key + P4b 模型可见性开关（tech-debt §64 / §65）。
设计依据 `docs/plans/2026-12-15-qoder-model-settings-borrowings-v2.md`。

**P4a：向导「无需鉴权」复选框（§64）**
- 先核实 pi 侧：**pi 没有免鉴权模式**——`getClientApiKey()` 要求非空 apiKey 或一个
  `authorization` header；`authHeader` 只管 Bearer 形状；空 key 的 provider `getAuth()`
  返回 `undefined`。→ 写占位 key `unused`（沿用 pi 自家约定），本地端点忽略 bearer。
- `lib/model-wizard.ts`：`NO_AUTH_PLACEHOLDER_KEY` + `resolveWizardApiKey(apiKey, noAuth)`。
- `ModelWizard` 步骤①：复选框「无需鉴权（本地端点，如 ollama / vllm）」——勾选后 key 框禁用
  清空，提示如实说明占位 key；测试队列与 `onImport` 都用有效 key。`SecretTextInput` 补 `disabled`。
- 契约测试 `lib/no-auth-key-contract.test.mjs`（装好的 SDK）：占位 key 可加载并解析为字面量；
  无 key 解析为无 auth（未来 pi 若支持真免鉴权此例先红）。smoke +2。

**P4b：模型可见性开关——`enabledModels` 的可视化写入口（§65）**
- `lib/model-visibility.ts`（纯逻辑 11 例）：`enabledModels` **没有排除语法** → 切换把可见集合
  物化为显式 `provider/id` 列表（保留 `:level` pin）；隐藏最后一个被拒（`last-visible`）。
- `GET/PUT /api/models/visibility`（session 类）：GET 新鲜读（glob 手改立即反映）；PUT 走
  `SettingsManager.setEnabledModels` + `flush` + `drainErrors` 只改 `enabledModels`，随后
  `invalidateModelsCache()`；项目级 `.pi/settings.json` 覆盖时 409
  `MODEL_VISIBILITY_PROJECT_OVERRIDE`。
- `loadModels` 从 `app/api/models/route.ts` 抽到 `lib/models-load.ts`（同一份清单不漂移），
  新增 `includeVisibility`（`/api/models` 响应形状不变）。
- 新 `components/ModelVisibilityDialog.tsx`：composer 模型菜单底部「模型可见性…」打开；
  开关即存；当前规则 / 物化说明 / 告警；最后一个可见项勾选禁用。

**门禁**：`npm test` **1675**、`test:api` **149**（+15au ×6）、`smoke:ui` **115**（**118** with `--many`）。
负控均实测（P4a 复选框断接线 / P4b 删 `invalidateModelsCache()` 与断对话框接线）。

## v0.8.231 — 2026-12-15

模型面板增强一批 + Qoder 模型设置借鉴三批（P1/P2/P3）。设计依据
`docs/plans/2026-12-15-qoder-model-settings-borrowings-v2.md`（含两轮复审修正 A/B/C），
规格书 `docs/reviews/qoder-model-settings-ui-spec.md`。

**模型面板一批**（provider 精选 / 目录兜底 / 添加向导）：
- Add provider picker 默认只摆精选（`lib/provider-picker.ts`），搜索在全量里匹配 + 「显示全部」；
  OAuth 订阅行整体移除（已登录凭据仍在左树可管理）；百炼 dashscope 预设（SDK 无百炼 provider）。
- **添加模型向导**（`components/ModelWizard.tsx`，三步漏斗，**非第二写路径**）：预设端点/批量 id →
  能力配置 → 逐模型校验，产出经 `importDiscoveredProvider` 注入既有 Save 管线。窗口/输出永远显式写值。
- `/api/models` 按 model id 的目录兜底回填（`lib/catalog-model-fallback.ts`）：中转 provider 挂已知模型时
  补 reasoning/thinkingLevelMap（**不补**窗口/输出上限），冲突只信归属 provider。
- 新路由 `GET /api/models-config/catalog-defaults?ids=`（session 类，向导预填）；ModelDetail 成本编辑器移除
  （`ModelEntry.cost` 类型保留、磁盘已有价格 GET→PUT 透传）。

**Qoder 借鉴 P1：test 失败分类**（缺陷级）：
- `/api/models-config/test` 失败从一句 "Model test failed" 变为 **11 code 闭集 + actionHint**
  （`lib/model-test-error.ts`），原始 payload 永不回传（金丝雀守卫）。
- `loadError` 单独分类：schema 错误不喂 probe 分类器（`…apiKey…` 会误判 auth）；纯瞬态
  `Availability refresh:` → `endpoint-unreachable`（复用 models-config-diagnostic 的 marker 切分）。
  `publicModelTestError` 删除（同提交迁移测试）。

**Qoder 借鉴 P2：向导 / Discover 批量校验四缺口**：
- `lib/model-batch-test.ts` 队列状态机：并发上限 **2** / abort 中止在飞 + 丢弃迟到结果 / 只重测 fail /
  **keepPass 重入保留 pass**（改能力字段再前进不重复计费）/ remove / reset。
- 向导 `Promise.all` 全并发改走队列；关窗/返回/卸载中止在飞；结果步逐行「移除」失败行（导入不含该 id）。
  **保留**自动触发与闸门语义。Discover 加「校验所选（可选）」+ 行徽章，**不阻塞导入**。

**Qoder 借鉴 P3：409 草稿保留合并**：
- `lib/models-config-conflict-merge.ts` 三方合并（base/draft/latest）：providers 按名 / 字段逐项 /
  models[] 按 id / headers·modelOverrides 按键；结构删除规则 + 凭据空值不算编辑。
  **四张意图旁表**（headerRemovals/apiKeyRemoved/apiKeyFrom/modelIdFrom）一并重建，dropped 报告永不被吞。
- `ModelsConfig` 409 分支不再整份重载丢草稿：合并后 config=merged / baseline=latest / revision=latest，
  冲突横幅（保留 N / 替换 M / 无法保留 K）；fetch/merge 失败保留草稿只报错。**服务端 revision fence 零改动**。

**门禁**：`npm test` **1660**、`test:api` **143**、`smoke:ui` **111**（**114** with `--many`）。
三个负控均实测（P1 路由退回固定句 / P2 并发退回无上限与移除失效 / P3 409 退回整份重载）。

## v0.8.230 — 2026-12-05

上下文压缩改进第一批（P1+P2）：手动压缩期间不再误报冲突或静默排队，压缩的重试与成本可见。
设计权威稿 `docs/reviews/2026-12-05-compaction-design-v2.md`（含评审修正），证据见同目录 comparison 稿。

- **P1 独立手动压缩期间持有发送**：以前手动压缩（`/compact`）时发消息有两种错误行为——稳态被
  running-feed 翻成 `agentRunning=true` 而走 `steer`，静默排进一个当下不会跑的队列；初始竞态窗口里
  走 `prompt` 撞 409 被一律解释成「另一个 tab 抢了 run」（假话）。现在判据
  `busyOperations.has("compact") && activePromptRunId === null` 一处定义（`isStandaloneCompaction()`），
  服务端 `get_state.standaloneCompaction` 暴露、`SessionBusyError` 带 `reason:"compacting"|"running"`
  （HTTP 仍 409 + `SESSION_BUSY`，不改协议）；客户端把提交持有在本地（`lib/compact-held-send.ts`，
  **多条排队绝不覆盖**、幂等 drain），压缩落定（POST resolve/reject 或 reconcile `running=false`）后
  经**正常** `handleSend` 投递，参数取 flush 时当前值。run 内自动压缩的 steer **不受影响**。
  409 `compacting` 转入持有；持有文本切 session 时并入草稿（不自动发送）。不做服务端 parked-prompt 队列。
- **P2a 摘要重试可见**：SDK 1.8 的 `summarization_retry_scheduled/_attempt_start/_finished` 此前一个都不处理
  （wire 已透传）。reducer 新增 `compactRetry`，**仅 `isCompacting` 时记**（branchSummary 重试共用事件类型，
  须排除）；`attempt_start` 没有 attempt 字段，保留 scheduled 的值；`compaction_end` 一并清空（流断掉漏
  `_finished` 时横幅不会挂死）。展示在 `ContextBreakdown` 面板「压缩中… · 第 N 次重试」。
- **P2b 压缩成本进「会话消耗」**：以前 `sessionStats` 只累加 assistant usage、且按投影后分页窗口求和——
  漏算摘要调用、压缩后计数回落、点 Load earlier 总数就变。改为**服务端全量 entry 求和**
  （`lib/session-usage.ts`，含 assistant + compaction + branch_summary + usage entry），tail 路用
  (mtime,size) 缓存扫描、full 路直接求和，共用同一纯函数；客户端以其为唯一基准（老服务端回退窗口求和）。
  总数**单调不减、不随分页窗口变化**；面板加「其中摘要」行与口径说明，压缩结果附 `usage.cost`。
  `lib/types.ts` 补 `CompactionEntry.usage` / `BranchSummaryEntry.usage` / `UsageEntry`。
- **P2c 「不收缩」只报告不拒绝**：默认路径 `appendCompaction` 先落盘再算 `estimatedTokensAfter`，事后拒绝是
  把成功谎报为失败；且 before（usage 锚定）与 after（chars/4 高估）量纲不一致。`reducedBy===0` /
  `after>=before` 时追加一句估算口径提示（`lib/compaction-outcome.ts`），不是错误、不改 HTTP 状态。
- **门禁**：`npm test` **1560**（+24）、`test:api` **139**（+15aq 独立压缩拒绝带 reason / 15ar sessionUsage
  窗口无关）、`smoke:ui` **108**（+4：/smoke/session-stream 持有发送 ×2、重试横幅 ×2）。
  均在 Linux（node 22）实测全绿；`tsc` / lint 0 warning。tech-debt 新增 §61–§63。
- **不做**：P3 工具结果先行裁剪、P4 摘要 warm prefix 按稿「先测后做」，不在本批。

## v0.8.229 — 2026-12-04

安装不再「看起来装好了」；同时把 pi SDK 升到 1.8.0，审计白名单归零。

- **被截断的安装现在能自己说清楚缺了什么**（用户反馈触发）：`npm install -g` 撞上磁盘配额时
  npm 只打印 `npm warn tar TAR_ENTRY_ERROR Unknown system error -122` —— errno 122 是 `EDQUOT`，
  libuv 的 errno 表（`uv.h`）里没有这个名字，所以长得像 bug。结果是一个**看着装好了**的目录：
  `bin/pi-web.js` 在、`.next/server/*-manifest.json` 不在，`next start` 抛一段与原因无关的栈，
  而三个启动入口只会说「Build artifacts not found. Please report this issue.」。新增
  `bin/install-integrity.cjs`（纯函数，`exists`/`size` 注入）作为唯一判据，`assertInstallIntact()`
  在 `startManagedServer`（前台，用户真正看得到）、`runServerProcess` 与 `runNextProcess`
  （坏安装进日志，且在 require next **之前**退出）三处调用：点名安装目录、列出缺失项、
  讲清 `EDQUOT` 与 `-122` 的对应、给出可复制的修复命令。判据是「**存在且非空**」——
  `EDQUOT` 留下的常常是 0 字节文件（先创建、写入失败），比「不存在」更隐蔽，故 `empty`
  与 `missing` 分开报。`scripts/check-npm-pack.mjs` 与它共用一个 `REQUIRED_BUILD_FILES`，
  发布前的形状检查和启动前的预检不许漂。
- **pi SDK `1.7.0` → `1.8.0`**（三包精确同版），**源码零改动**（`tsc` 首跑 0 错）：1.8.0 自己钉
  `cross-spawn@7.1.2`，两条仅供 Windows `.bat`/`.cmd` spawn 的 advisory
  （`GHSA-GHV9-86VM-4V8M` critical / `GHSA-M6QR-M48X-3XHH` high）一起消失；`typebox` 仍是
  1.3.27、`undici` 仍是 8.12.4、`engines.node` 不变。**没有走 override**：`overrides` 只对本
  仓库根生效，用户 `npm i -g` 拿到的仍是 SDK 钉的旧版 —— 加 override 只会把门禁刷绿而发布
  带着 advisory 的树。审计例外按约定删除，`ALLOWED_ADVISORIES` **归零**，
  `npm audit --omit=dev` 0 vulnerabilities。
- **新增守卫**：`lib/sdk-pin.test.mjs` +1 例——**读磁盘**断言装上的 cross-spawn >= 7.1.0
  （SDK 的 `package.json` 写的是它的选择，不是解析结果，只读声明会永远绿）；
  minimatch / cross-spawn 三个退役 advisory id 改为一起钉死，续期即红。
- **验证**：克隆 `/tmp/annovibe-verify-08229` 里生产构建跑全套 —— `npm test` **1536**、
  `test:api` **137/137**、`smoke:ui` **104/104**、`smoke:pack` **4/4**、`pack:check` OK、
  `audit-prod` 0 例外；另有**真实模型回归 16/16**（临时 agent dir + 符号链接凭据，两个 provider
  两种 API 形状，含真实流式 delta-only、bash 工具、shell 模式、fork、压缩成功与失败路径），
  回归后核对 `auth.json` / `models.json` / `settings.json` 的 size/mode/mtime **逐字未变**。
  详见 `docs/pi-1.8-upgrade-notes.md`。
## v0.8.228 — 2026-12-02

审查修一轮（六项，逐项带负控）。触发它的是 `node scripts/audit-prod.mjs` —— 台账写着「通过，
1 allowlisted」，实测 exit 1、4 条未豁免（`docs/tech-debt.md` §55–§60 留档）。

- **发布门禁恢复绿**：`ws` 是直接依赖 → `^8.23.1`；`minimatch` 被 pi-coding-agent 精确钉在
  11.0.3，三个 advisory 的修法是 11.0.8/11.0.10 —— **同 major 的 patch**，用 `overrides` 抬到
  11.0.10（两个导出入口 `minimatch` / `Minimatch` 的语义实测不变）。顺手删掉 `undici: 8.12.3`：
  它是 SDK 1.4 时代加的，1.7.0 已钉 8.12.4，override 优先级更高 → 一直在**悄悄降级** SDK 的选择，
  而 `npm ls` 只显示 `overridden`。`lib/sdk-pin.test.mjs` +2 条：装上的 minimatch ≥ 11.0.8
  （读磁盘，不读 SDK 声明），以及**任何 override 都不得低于 SDK 的精确钉版**。
- **agent 目录不再是工作区**（安全）：AGENTS 的不变量是「roots 不含 `~/.pi/agent`」，但
  `POST /api/projects` → `upsertProject()` → `allowFileRoot()` 没有 deny-list —— 只要某个项目
  的 cwd 是 `$HOME`，`auth.json`（provider key / OAuth）、`web-auth.json`（bcrypt hash）、
  `models.json` 就已经在允许根里，`/api/files` 直接可读。六个出口统一在访问层拒绝（含
  `canonicalizeAuthorizedWritePath` 抛错、`isProjectCwdAllowed` 为 false、`allowFileRoot` 忽略、
  `POST /api/projects` 403），核语义挡符号链接，并额外拒绝 `PI_CODING_AGENT_DIR=~/…` 的展开
  形式；`/api/file-index` 过滤同一子树。
- **`get_tools` / `get_commands` 的迟到响应按会话归属丢弃**：切 A→B 时 A 的慢响应会把 A 的
  `toolPreset` 装到 B 上，而它直接成为下一次 prompt 的 `toolNames` —— 是**权限集合**错位，不是
  下拉框错位。同一条链上还有一处更实的：挂载流程 `await loadTools` 之后没有复检，切走时会把
  已断开的 A 的 SSE 重新接上。
- **持久投影索引有界清扫 + 派生索引**：条目只在 DELETE/fork 时删，`pi` CLI 删除或换机器都留着
  （实测 757 条 / 833KB / 1 条悬空），整份 JSON 在请求路径上同步 parse。现在落盘前按次有界清扫
  （256 次 `existsSync` + 轮转游标），`sessionId → paths` 改内存索引，冷查找 O(n) → O(1)。
- **IM 配置改原子写（0600）**：`writeJsonFile` 用裸 `writeFileSync`，半份 JSON 被 `readJsonFile()`
  读成「没有配置」→ 项目 IM 绑定与配对状态静默消失；`im.json` 里还有 pairing code。
  顺带：`lib/im/*.ts` 的相对 import 补扩展名（此前整个 `lib/im/` 无法被单测导入）。
- **外部应用子进程**：进程退出时 SIGKILL 子进程（**故意不**接管 SIGINT/SIGTERM——那会去掉
  Node 的默认终止）；`findFreePort()` 与 `spawn` 之间的 TOCTOU 改成按次重试（只看本次尝试的
  日志）；两次尝试共用同一个 `app` 对象，child 事件一律先过 `childStillOwns()`；
  `stopExternalApp` 用 child 的 `exitCode` 判断，SIGKILL 后仍活着就报 `error`。
- **两个 fixture 的工作区移出 agent 目录**：`api-smoke` 与 `ui-fixture` 原来把项目建在
  `PI_CODING_AGENT_DIR` 里，加 deny 后 19d–19f/15q/15t 全红 —— 红是好事，若那些断言期待 403
  就会因为错误的原因变绿。现在 `sandbox/agent` + `sandbox/cwd-*`（`UI_FIXTURE_PROJECTS`）。
- **`MEMORY.md`**：planMode 那条事实标记失效（0.8.127 已整块删除，−1619 行），保留可追溯。

门禁（克隆 `/tmp/av-verify` 生产构建实测）：tsc / lint 0 warning · `npm test` **1527** ·
`test:api` **137/137** · `smoke:ui` **104/104**（`--many 300` **107/107**）·
`audit-prod` 绿（1 allowlisted / 0 blocking）。新增的单测都做过负控：把修复回退，恰好对应
那几条变红。

## v0.8.227 — 2026-12-02

Session 加载 / 改名 / 图片三件套（`docs/plans/2026-12-02-session-load-and-rename-and-image-plan.md`
§8 是实施后回填：**B 包被实测否掉**、C-1 的规则改过一次、A 的理由改写了一次）。

- **冷开大会话不再堵死事件循环**：51MB 会话的倒读扫描原先整趟同步执行（实测 100–132ms），
  Next 是单线程，这段时间所有请求都在等。倒读循环抽成私有同步 generator（让路点 = 读完一块），
  两个外壳驱动：async 版每累计 8ms `await setImmediate`，sync 版供有界读的子 agent 时间线用。
  实测**最长连续阻塞 130ms → 9.1ms**，总时长不变。仪器用「0ms 定时器多久才触发」——
  `setInterval` / `monitorEventLoopDelay` 在本机会假绿（两次测出 0ms）。
- **图片缩放上限注入（1568px / 1MB）**：本机一个 51MB / 609 行的会话里 49MB 是 36 张 inline
  base64 PNG，**全部来自 `read` 工具**读 2000px 的 plot —— pi 的默认单图上限就是 2000×2000/4.5MB。
  `model.inputLimits.images.resize` 是唯一同时管用户 prompt 图与工具结果图的官方旋钮。
  规则：**只尊重用户在 models.json 里的声明**（第一版按「模型已声明就尊重」写，而
  2000/4718592/80 是 pi-ai 目录数据给每个视觉模型预置的默认值，于是那个版本对所有模型都是
  空操作 —— API 探针第一次跑就报 `{"maxBytes":4718592,…}`）。
  安全闸：只有 `hasConfiguredAuth(provider)` 为真才显式传模型，否则会把 SDK 的
  「没凭据就回退并提示」变成每次 prompt 都硬失败。
  实测：2000×1500 PNG 1.25MB → 638KB（pi 默认 1277KB）。
  已知缺口（tech-debt §54）：新会话第一次启动若既无 transcript 模型又无 settings 默认，
  那一个 turn 仍用 4.5MB；Web UI 与恢复会话都不受影响。
- **改名收口到活 wrapper（治分叉丢对话）**：`PATCH /api/sessions/[id]` 原先裸
  `SessionManager.open()` 再 append，与活 wrapper 形成两个写者各持一份过时的 `leafId` ——
  文件里出现两条同父条目（实测「分叉点: 1」），会话树多一个假分支，导航过去就看不到后续回复。
  现在有活 wrapper 时经它改名，没有时裸路径本来就安全；不为改名去起一个 AgentSession。
  顺带：`set_session_name` 接受空串（清标题是合法状态，原来必然 500）；
  `extractSessionNameFromTail` 与 `getSessionNameFromEntries`/SDK 对齐（清掉标题后侧栏
  不再把旧名字捡回来）；`session_info_changed` 全链路转发（另一个标签页改名立刻可见）；
  顶栏改名失败不再静默（错误提示 + 草稿放回编辑框）。
- **粘贴超大图在浏览器端先缩**：`/api/images/upload` 单图上限 10MB，而原先读到 File 就直接
  base64，超限要到**发送时**才 413。现在体积 ≤2MB 且长边 ≤1568 的图原样附图（与改动前逐字节
  一致），超过才缩到长边 1568；PNG 仍超 1.5MB 才退 JPEG 并在 chip 上显示「已压缩」。
  冒烟实测：3000×2000 / 6.1MB → 1568×1045 / 1.32MB。
- **B 包（两段式首屏）取消**：实测本机 140 个会话的项目 `listSessionsForCwd` 冷 26ms / 温 8ms，
  两段式省不到 20ms 却要引入跨请求状态机，收益不足。

门禁（克隆实测）：tsc / lint 0 warning · `npm test` **1507** · `test:api` **136/136** ·
`smoke:ui` **104/104** · `--many 300` **107/107** · `audit-prod` 绿（1 allowlisted）。
新断言全部负控过；15ap 的负控由我在克隆里端到端复现（退回裸路径 → `forkPoints=1` 变红）。

## v0.8.226 — 2026-12-01

上下文圆环待做项清理（`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §9）：①② 落地，
③ 的设计稿经实测推翻、未实施。

- **面板锚点跟随触发钮**：锚点与视口高度原先只在开面板那一刻测一次，打开期间输入框增高
  或窗口缩放会让面板错位。改为**开着时每帧重测、只在真变了才 setState**（一次 rect 读/帧，
  仅面板在屏上时）。`ResizeObserver` 不能替代：它观察**尺寸**，而触发钮那个 28px 盒子从不改尺寸，
  只改位置。`viewportHeight` 与 rect 同批测量并随 anchor 一起传（`bottom = vh - top + 6` 的两个
  输入必须来自同一时刻）。
- **上下文分桶从 2 段粗估升为 5 段**（`lib/prompt-sections.ts` + `get_state.systemPromptSections`）：
  人格与记忆 / 工具与项目指令 / 技能 / 运行时指令 / 消息与其他。Annovibe 自己就在拼装系统提示，
  所以四段的**字符数在组合时精确已知**，不需要 pi 提供任何新数据；按 turn 记录，不缓存启动快照。
  三条 honesty 约定：**字符数精确 ≠ token 精确**（token 列仍 chars/4 粗估并保留「估算」徽章，
  精确字符数放 hover，面板脚注随路径改词）；最后一段叫**「消息与其他」**而不是「对话」
  （它是减法，还含工具 schema / 图片等未归因部分）；`sections` 缺失退回 2 段，**全 0 与 null 是两回事**。
  技能拆分只认 pi 自己 section 循环发出的 `<skills>` 包裹，**无标记记 0、绝不猜**，并有一条对已安装
  SDK 的契约断言，上游改名会被发现而不是永远静默退化成「没有技能」。
- **未实施：会话级上下文预算覆盖**。review §6.2 方案 (b) 的 scopedModels 注入点经读 SDK 源码实测
  **不可用**：`createAgentSession` 给 `findInitialModel` 传的是硬编码 `scopedModels: []`；即便传了
  也只在 `!isContinuing` 时生效，而每个已存在会话都是 continuing；`scopedModels` 的语义本就是 cycling 用。
  照稿实施会得到「新会话看似生效、每个 resumed 会话静默无效」。真正的杠杆是显式 `options.model`，
  中途改需空闲重建 wrapper（`setModel()` 会写 context-visible 的 `model_change`）。已记
  `docs/tech-debt.md` §52（含修正后的机制与验收要求），**待重新裁决**。面板「上下文预算」节仍为只读。
- **四条新断言全部负控过**，其中两条的第一版是装饰性的，被负控拓了出来：
  - 锚点断言初版只看「面板在触发钮上方」——去掉修复后仍然全绿（实测面板漂了 45px / 66px，
    但方向仍在上方）。改成钉 **6px 间隙**后，去掉修复恰好这两条变红（101/103）。
  - 分桶接线由 `test:api` **15ah/15ai** 证明，不由单测证明：删掉 `promptBox.sections = sections;`
    **一行**，1472 个单测全绿而两条探针变红。15ai 断言精确记账：四段之和 == 它所描述的 prompt 长度。
- 门禁实测（克隆 `/tmp/annovibe-verify-08224`，next 16.4.6 生产构建）：`tsc` / lint 0 warning ·
  `npm test` **1472**（+9 prompt-sections、+6 context-breakdown）· `test:api` **129/129** ·
  `smoke:ui` **103/103** · `--many 300` **106/106** · `audit-prod` 绿（1 allowlisted / 0 blocking）。

## v0.8.225 — 2026-12-01

上下文圆环落地后的 review 修正（`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §8）。

- **hover 预览的第三条路径**：移出触发钮后在 400ms 宽限期内**回移**，面板不再被关掉。
  `handleTriggerEnter` 在 `open` 为真时直接 `return`，没清已武装的关闭定时器；定时器照常
  触发，而指针正停在钮上、`mouseenter` 不会再触发 ⇒ 只能移开再移入才重开。面板自己的
  `onPanelEnter` 本来就清定时器，触发钮这条缺了同一行。
- **推理强度可用性提示接回面板**（`data-thinking-availability-hint`）。它随 effort pane 删除而丢失，
  `lib/thinking-hints.ts` 一度成零引用死模块（它的 5 个单测还在跑，所以“全绿”掩盖了这件事）。
  真正的损失不是死代码：`composerLevelsFor(null)` 对**未声明**档位的模型返回全部 7 档，
  没那行灰字时用户选 `high` 会被 pi 静默钳掉而 UI 毫无表示。
- **审计门禁**：AGENTS 的规则句从「only when npm reports **no fix available**」改为「no **acceptable**
  fix exists」——原句与 cross-spawn 例外相矛盾（npm **报了** fix，只是 fix 是破坏性降级 SDK）。
  `audit-prod` 的 ALLOWED 行现在额外打印 npm 当前的 `fixAvailable`：白名单只按 advisory id 匹配、
  不重查该字段，触发条件满足后会**静默续期**，打印它才能让过期例外可见（故意不做硬门禁：
  “算出来的 fix 是否可接受”是人的判断）。两份**首读文档**（primer / handoff）当时仍写
  「白名单为空 / prod 0 vulnerabilities」，而实测是 **1 条 advisory / 3 个包 critical**，已修正。
- 杂项：`contextUsageForTopBar` → `contextUsageWithSystemPrompt`（提升通道已删，名字与注释同步）；
  压缩中的按钮文案不再说「Agent 运行中」；AGENTS File Map / primer 代码图补上两个新组件、
  删掉已不存在的 `TopBarSessionStats`；两个新组件补 EOF 换行。
- **一条误报被撤回**：“环与面板条用两套百分比会分叉”不成立。SDK 的 `tokens` 是 `Math.ceil`
  逐条求和（整数），对 7 种真实窗口穷举全部整数 token：压力档与标签分叉均为 **0**。不改那块代码。
- 门禁实测（克隆 `/tmp/annovibe-verify-08224`，next 16.4.6 生产构建）：`tsc` / lint 0 warning ·
  `npm test` **1457**（+2 源码守卫）· `smoke:ui` **101/101**（+2 渲染断言）· `--many 300` **104/104** ·
  `test:api` **127/127** · `audit-prod` 绿（1 allowlisted / 0 blocking）。四条新断言均做过**负控**：
  退回对应修复后恰好它们变红（冒烟 99/101）。

## v0.8.224 — 2026-12-01

- **上下文圆环**（`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §7）：composer 模型座右侧的
  圆环取代顶栏统计条，成为唯一的压力表面。面板收进上下文占用 / 推理强度（**单一入口**，模型菜单
  effort pane 与移动溢出菜单 Thinking 卡移除）/ 会话消耗 / 压缩上下文（错误与结果原位显示，`/` 钮
  红点红染移除）。hover 预览 / click 固定双态（防「刚点开就被移出关闭」竞态）；`percent=null`
  渲染「—」不谎报 0% 弧；70/90 阈值保留（不抄 ennote 85/95）；面板向上弹、移动端走底部抽屉。
  `TopBarSessionStats` 删除，数据走 ChatWindow→ChatInput 直接 props，AppShell 净删两组状态回调。
  第②步（5 段分桶）与第③步（会话级预算覆盖，只缩不涨）留待后续。
- **审计门禁**：cross-spawn 上游 critical advisory（GHSA-GHV9-86VM-4V8M）记为**带复审触发的显式例外**——
  pi SDK 1.7.0 精确钉 cross-spawn 7.0.6，npm 唯一能算出的 fix 是破坏性降级 SDK（违反三包同版钉住）；
  攻击面仅 Windows .bat/.cmd spawn，Linux 部署不可达。复审触发：SDK 钉 cross-spawn >= 7.1.0 时删除
  （`docs/tech-debt.md` §51）。`sdk-pin` 守卫从「白名单不许有任何 GHSA」收窄为「minimatch 那条不许回来」，
  与 AGENTS 既有表述对齐。
- 门禁实测：`npm test` **1455**（+6 `lib/context-ring.test.mjs`）· `smoke:ui` **99/99**（+11 圆环断言，
  含 hover/click 竞态守卫）· `--many 300` **102/102** · `test:api` **127/127** · `audit-prod` 绿（1 allowlisted）。

## v0.8.223 — 2026-12-01

全面审核（`docs/plans/2026-11-30-comprehensive-review-and-remediation-plan.md`）的第 0–3 批落地：
安全热修、门禁/可靠性、pi SDK **1.7.0**，外加回归中发现的 `models.json` 读路径缺口（**§50**）。
每一项都先补红断言再改实现，并做**阴性对照实测**（把修复撤掉，确认断言真的会红）。

**安全热修（第 0/1 批）**
- **widget 桥只填充输入框**：transcript widget 是模型-authored 代码跑在 opaque-origin 的 srcdoc
  iframe 里，origin 检查与内嵌 nonce 都挡不住它。改为 `e.source` 身份校验 + `lib/widget-message-policy.ts`
  统一裁决：`sendMessage` 只填 composer（≤500 字，**不再自动发送**，用户按 Send 才是授权）、
  `link` 只允许 `http:`/`https:`、`publish` 话题 ≤200 字 / 载荷 ≤64 KiB。
- **子进程 env 净化**：`!echo $ANNOVIBE_INTERNAL_TOKEN` 曾把宿主凭据打印进模型上下文与转录。
  `sanitizeCommandEnv()` + `withAgentBinPath()` 覆盖 shell 模式、模型 bash 工具（同名 `replaceable`
  扩展，用户扩展优先）、`bin/pi-web.js`、`lib/npx.ts` 四个注入点。
- **prompt 准入窗口栅栏**：Stop / destroy 落在 `await navigateTree()` 里时不再照样开跑
  （`lib/prompt-admission.ts` 判决表；aborted/destroyed 静默，路由 422 而非 409）。
- **wrapper 销毁释放 SDK 资源**：`destroy()` 调 `inner.dispose?.()`（try/catch 兜住
  `AggregateError`），否则 Codex WebSocket 会开到进程结束。
- composer 发送守卫改读 ref（堵重复创建会话的窗口）；CLI 说清默认绑定的是所有网卡并打印实际地址。

**门禁与可靠性（第 2 批）**
- **SSE 图片预算**：`message_end` 是唯一整条消息帧，一张 400 KiB 内联图片曾同时进 wire 与
  200 条回放环。超过 256 KiB/帧走 `applyContextDeferral()`（保留 block 索引，客户端按需取）。
- **发版闸门**：`npm-publish.yml` 必须是**同一 commit** 的绿色 `release-preflight` 才放行。
- `pi-web stop` 区分「查不出来」与「确认不是」，不再在 Windows 上假报成功。
- 补三处「看起来绿、其实没测」的门禁；Node 版本收敛到 `.nvmrc` 一个来源并对外声明 `engines`。

**pi SDK 1.7.0（第 3 批）**
- 三个 `@earendil-works/*` 精确同版升 **1.7.0**；pi-ai 1.5 起不再 re-export TypeBox，
  `typebox` 改为直接依赖（与 pi-coding-agent 同版精确钉住）。
- **删除 minimatch 审计例外**：`npm audit --omit=dev` 现在 **0 vulnerabilities**，白名单为空。
- 新 `lib/sdk-pin.test.mjs`（5 例）钉住同版/精确/导入来源/打包白名单/例外不许续期。
- 真实模型回归 11 条（10 PASS，1 条是 provider 侧 404）记在 `docs/pi-1.7-upgrade-notes.md`。

**models.json 读路径（§50）**
- schema 非法的 `models.json` 曾让模型菜单空掉且**没有任何解释**：pi 在这种文件上**不抛错**，
  它丢掉整份配置、`getAvailable()` 正常返回空列表。`/api/models` 现在读 `modelRuntime.getError()`，
  经 `lib/models-config-diagnostic.ts` 分类成固定提示（文件级 / provider 合成级 / 瞬时 availability，
  未知类别 fail-closed），列表为空时按总失败下发（**不带 `modelList`**）。

**门禁**：`tsc` 0 / lint 0 warning / `npm test` **1449** / `npm run test:api` **127** /
`npm run smoke:ui` **88**（`--many 300` 时 **91**）/ `smoke:pack` 4 / `audit-prod` 通过（白名单为空）。

## v0.8.222 — 2026-11-30

「替用户编辑单文件」路径的写盘安全 + 错误卫生（在途批次收尾），关闭 **§34 / §35**，
next 升 **16.4.6**（安全门禁变红，从 WP2 提前）。施工依据：
`docs/plans/2026-11-30-review-followup-v2.md`（v1 经代码级审核作废，偏离记录在 v2 末尾）。

**写穿符号链接的原子写**（`lib/atomic-file.ts`）：
- 新原语 `writeFileAtomicResolvingLinksSync()`：`rename` 落在链接上会把 dotfiles 链接换成普通
  文件、目标永远停旧版且无报错；新原语解析链接并 rename 到其目标，链接存活。
  **dangling link 拒绝写**（`DANGLING_LINK` 稳定码 → 路由 409 + 可操作文案，不压 500）。
- 接入 soul / harness / settings / skills 路由、`lib/annovibe-settings.ts`、`lib/memory-runtime.ts`
  （后者另把错误里的绝对路径剥掉——工具错误会进模型上下文与转录）。
- 新专属单测 `lib/atomic-file.test.mjs`（11 条）：穿链接 / 多级链接 / dangling 拒绝且不建目标 /
  ENOTDIR 同判 / ELOOP **不**误报为 dangling / 显式 umask 下 0600 / 无 mode 保留目标 mode /
  与 `writeFileAtomicSync` 的对照。

**SKILL.md frontmatter 手术式开关**：新纯模块 `lib/skill-frontmatter-toggle.ts`（BOM / CRLF /
行尾注释 / 重复 key / 跨行值 / 混合换行；形状不安全拒绝而非重写，20 条单测）；
`PATCH /api/skills` 授权先于存在性探测（堵 403/404 存在性探测器）。

**external-app 守卫修复**：`assertExternalAppPaths` 原来是恒真的假防线
（`isExistingFilePathAllowed(cwd,[cwd])`），改为必填 `allowedRoots`；兄弟 checkout 锚点不再信
任意 cwd（需 package.json name + .git 证明）；两处 spawn 走 `scrubExternalAppEnv()`（6 个宿主密钥名）。

**错误卫生与 UI**：skills update 5xx 走 `apiErrorResponse`（不再把绝对路径送浏览器）；
`GlobalFileEditor` 修「保存失败显示已保存」；**§35**：`SkillsConfig` 的 `saveError` 改
`{ filePath, message }` + 渲染期门控——迟到的 PATCH 响应不再挂到新选中项头上（含第一帧时序）。
**§34**：删孤儿 devDependency `@types/ws`（运行时 `ws` 保留，gateway 在用）。

**next 16.4.3 → 16.4.6**（dependencies 与 eslint-config-next 同钉）：2026-11 的 7 条 next moderate
让 `audit-prod` 在 16.4.3 上**红**，fix 即 16.4.6，故从 WP2 提前到本版。季度全量审计复核：
**19 项 = 0C/2H/9M/8L**（去重 11 条 advisory；剩余 high 仅 linkify-it ×2，新增 1 条 KaTeX low 无 fix）；
minimatch 的 `fixAvailable` 已指向 `pi-coding-agent@1.7.0`——白名单复审条件触发，随 SDK 升级（WP3）删除。

**api-smoke +2 断言（114 → 116）**：14b skills PATCH 非 scalar frontmatter → 409 `value-not-scalar`
且文件不被改；14c `PUT /api/soul` dangling link → 409 `DANGLING_LINK`、链接不被替换、目标不被创建
（skills 路由的 DANGLING_LINK 分支被成员白名单的 realpath 挡在前面不可达，soul 才是真实可达面）。

**门禁**（克隆 `/tmp/annovibe-verify-08222`，next 16.4.6 构建）：`tsc` / lint 绿；
`npm test` **1380/1380**（1369 + atomic-file 11，整跑实测）；`audit-prod` 通过（1 条 minimatch 白名单）；
冒烟 **86/86**（`--many 300` 时 **89/89**）；`test:api` **116/116**。

## v0.8.221 — 2026-11-12

内部清理，无用户可见变化：删掉 `lib/im/` 里三个**被复制走的实现**（关闭 **§33**，400 行）。

`lib/im/wecom.ts`（342）+ `reply-clean.ts`（25）+ `cancel-commands.ts`（33）都**零消费者**：
指向它们的 import / `require` / `export … from` 是 0 条，从所有入口做可达性搜索到不了，
`.next/` 里没有它们的独有符号，而发布物只含 `.next`（不发布源码 `.ts`）⇒ 仓库外也没有调用面。

**它们不是"被删掉的功能"，是过时的副本**：真正在跑的是 `bin/annovibe-im-gateway.js`（纯 JS），
`cleanImReplyText` / 命令词表 / 取消回复文案 / WeCom 帧解析 / 300ms 节流推送在那边各有等价内联实现。
审核逐函数做了映射表核对，并确认 **gateway 是活的**（`bin/pi-web.js` 在 `annovibe start` 时 spawn 它），
`ws` 运行时依赖也必须保留。

审核另外核了两件容易漏的事：
- **级联**：剩下 9 个 `lib/im/` 文件**没有一个**因为这仨被删而变孤儿（逐个给到 `文件:行` 的消费者）。
- **`lib/im/` 自己也有符号级多余导出**（`clearProjectImSecrets` / `writeGatewayState` /
  `toPublicImConfig` / `IM_TURN_TIMEOUT_MS` / `ImGatewayStatusTone` …），与 `components/` 那批同型，
  已记进 §33，免得下次扫描"重新发现"一遍。

顺带：
- 新债 **§34**：`@types/ws` 因为 `wecom.ts` 被删**没了 TypeScript 消费者**（`ws` 本身仍被 gateway 用，
  **不能删**）。
- 记一条既有的语义漂移：`chat_id` 的空白处理，已删的 TS 版会 trim 并排除空白串，gateway 直接取值
  ⇒ 空白 `chat_id` 在 gateway 里为真值、会被当群聊处理。两份实现已只剩一份，但这条 drift 值得留档。
- 校准 §33 里的测试文件数（134 → **135**）。
- **门禁**：`npm test` **1349/1349**（不变）；`test:api` **114/114**；冲烟 **86/86**（`--many 300` 时 **89/89**）

## v0.8.220 — 2026-11-11

内部清理，无用户可见变化：删掉第二个死组件 `components/ProjectContext.tsx`（关闭 **§32**），
并把"到底还有多少死代码"一次性扫清（新债 **§33**）。

- 那个组件同样**从来没有渲染点**、没有被测试引用，而且**没有导出类型**（与 §31 不同，不需要搬类型），
  所以直接删。252 行。
- **它原本要做的事值得记下来**（审核补记）：侧栏一个可折叠的 **Context** 区块，展示
  `SOUL.md` / `HARNESS.md` / `AGENTS.md` / `MEMORY.md` 四件。删掉**不改变任何线上行为**
  （它从没挂载），但有一件事从今天起只能从文档知道：**`SOUL.md` / `HARNESS.md` 在 UI 里没有入口**
  ——`~/.pi/agent` 不在任何文件根里，`__soul__` 那条页签没有生产者。
- **两个审核子 agent 并行**：一个审删除本身（六种引用形态全部零命中：静态 import / `require` /
  `export … from` / 动态 `import()` / 测试路径 / `package.json` 的 `files`），
  另一个做**全仓库可达性扫描**（不是逐个 grep，而是从 77 个 route、8 个页面、`proxy.ts`、
  `instrumentation.ts`、`bin/`、`scripts/`、134 个测试出发），结论：
  396 个在范围文件里 **393 可达 / 3 不可达** —— **文件级死代码已收敛，只剩 `lib/im/` 三个文件（400 行）**，
  记为 **§33**。`components/`、`hooks/`、`app/` 其余全部活着。
- 剩下的同类风险降到**符号级**（`ThinkingPanel = Thinking` 这类多余别名、只在定义文件内部用的导出、
  有 handler 但仓库内零调用方的路由），清单写进 §33 —— 那些要产品决定，不是死代码判定。
- 顺带修掉上一包遗留的两处文档缺陷：`§31` 标题下**误粘的重复目录行**、以及"未关闭"概述里没算上新条目。
- **门禁**：`npm test` **1349/1349**（不变）；`test:api` **114/114**；冲烟 **86/86**（`--many 300` 时 **89/89**）

## v0.8.219 — 2026-11-11

内部清理，无用户可见变化：删掉死组件 `components/ToolPanel.tsx`（关闭 tech-debt **§31**）。

- 那个文件**从来没有渲染点**（全仓库唯一的消费者是 `hooks/useAgentSession.ts` 借的
  `import type { ToolEntry }`）。活的工具预设下拉在 `components/ChatInput.tsx`。
- `ToolEntry` 搬到 `lib/tool-presets.ts`（它本来就是"工具预设"这个概念的一部分），
  `ToolEntryLike` 收成 `Pick<ToolEntry, "name" | "active">` —— 名字、签名、行为都不变。
- **它造成的真实伤害不是"多一个文件"**：§29 那次主控就照它改了一版文案，改在一个不会渲染的文件上
  （审核子 agent 揭出来的）。这类死代码会**把人引到错的地方**，那条教训写进了 §31 的正文。
- **审核顺手扫出第二个**：`components/ProjectContext.tsx` 同样没有渲染点，记为 **§32**
  （与 §31 同型：先看有没有类型消费者，有就搬类型再删）。
- 顺带修掉五处会误导后来者的陈旧文档：`AGENTS.md` 文件地图里已删的文件、
  `AGENTS.md` 里指向**已不存在**的 `getPresetFromTools()`（真名 `getPresetFromToolEntries()`）、
  §31 失效的目录锚点、`NEXT-SESSION-HANDOFF` 的"下一步"、以及一条把已删文件当权威引用的测试注释。
- **门禁**：`npm test` **1349/1349**（不变：本包不加测试）；`test:api` **114/114**；冲烟 **86/86**
  （`--many 300` 时 **89/89**）

## v0.8.218 — 2026-11-11

关闭 `docs/tech-debt.md` **§29**：composer 工具预设的 **Off** 档不再说谎。
它原来写「无工具，纯聊天」，但它只关掉**动手的**内置工具（read/bash/edit/write/…）——
项目记忆（`retain`/`recall`/`reflect`）与定时任务提案（`automation_create`，产物恒为 `paused`、
要人点一下才跑）一直还开着。现在写「**无内置工具（记忆与任务提案仍可用）**」。

**裁决是「改文案，不改行为」**：记忆工具在 Off 下的可用性是既有行为，把它收走等于
"用户什么都没做、功能没了"（正是 `PRESET_FULL` 那个坑的同款）；而提案的产物不产生无人值守执行，
不属于"动手"。

- **审核把这次修改的方向整个纠正了**：主控第一版改的是 `components/ToolPanel.tsx` ——
  那是个**没有渲染点**的组件（活的下拉在 `ChatInput`）。也就是说第一版"改了个寂寞"，
  而真正在说谎的那句没动。§29 条目本身的归属也写错了（它引用的正是 `ChatInput` 的字符串）。
  死组件已记为新债 **§31**
- **两条断言，两个方向都做过突变验证**：
  - `mergePresetAndMemoryTools("none", memory, {automation:true})` 保留能力工具，且
    `getToolNamesForPreset("none") === []`（钉源头，不用硬编码名字表 —— 原来那版塞一个新工具进去就看不见）
  - **静态读源码**钉文案：`TOOL_PRESET_DESC.off` 不许含「无工具」「纯聊天」、必须含「内置」。
    正则必须錨在 `TOOL_PRESET_DESC` 块上 —— `TOOL_PRESET_MAP` 里也有一个 `off:` 键（`off: "none"`），
    錨错位置会读到 `"none"` 然后因为别的原因变绿
- **门禁**：`npm test` **1349/1349**（+2）；`test:api` **114/114**；冲烟 **86/86**（`--many 300` 时 **89/89**）

## v0.8.217 — 2026-11-11

关闭 `docs/tech-debt.md` **§30**：**状态字段坏掉的任务现在会停下来等人看，而不是继续跑。**

发版说明里要有这一行，因为它是**行为变更**：手写 `automations.json` 时漏了 `state`（或写成 `Active`
这种大小写错）的任务，以前会被兜底成 `active` 而**照常无人值守执行**，现在读成 `paused`。

- **为什么改**：无人值守的执行是唯一不可逆的面。`normalizeTask()` 里"坏数据 ⇒ 更危险"的兜底只有这一处
  —— 其他字段都已经是 fail-closed 或中性（`tools` → `read-only`、非法 `schedule` → 不跑、
  `nextRunAt` → `null` 不选、坏 `id` → 不启动）
- **不静默改写**：兜底命中时打一条 warn（`unrecognized state "Active" → treated as "paused"`），
  每个任务一次、上限 50 条 —— `readAutomationStore()` 每 15 秒跑一回，不去重就是刷屏
- **补救路径是通的**：任务仍在 `GET /api/automations` 里列出、状态条显示「0 个启用 / N 个任务」、
  `POST …/run` 回 `409 TASK_NOT_ACTIVE`；`PATCH {"state":"active"}` 或手改文件即可启用
- **落盘一致性**：读出来是 `paused`，下一次写盘就落 `paused`（不会伪造 `updatedAt`）。
  改前会把同一个坏字段**固化**成"会跑"，那是更糟的方向
- **门禁**：`npm test` **1347/1347**（+1，一条断言同时覆盖三种 `state` 与 `selectDueTasks` 的选取）；
  `test:api` **114/114**；冲烟 **86/86**（`--many 300` 时 **89/89**）
- **真机验证**：同一个 `nextRunAt`（10 分钟前）下种三条任务，25 秒后
  「缺 `state`」「`state: "Active"`」两条仍是 `paused` 且 `lastStatus` 为空，显式 `active` 的那条结算成 `ok`
  —— 那一次也顺带跑通了**完整成功路径**（`recentRuns[0] = {status:"ok", durationMs:22267}`、
  审计一行且不含 prompt、会话里 `system/user/assistant` 齐全）
- **审核顺带指出两条轻微 fail-open（未改，记在 §30）**：`consecutiveFailures` 兜底 `0`
  （坏计数器会让"连续 10 次失败自动 disabled"归零重算）、`createdBy` 兜底 `"hand"`（逃掉工具创建配额）。
  方向都是"削弱安全网"，不是"放开执行面"

## v0.8.216 — 2026-11-11

定时任务创建的会话在侧栏有了**数据标记**（不只是名字里的 `⏱`）。名字前缀是可被重命名的，一改就没了；
现在它由 `createdBy: "automation"`（session meta）承载，侧栏据此渲染时钟图标 + tooltip「由定时任务创建」。

- **`sessionKind` 不动**：任务会话本来就是 `"chat"` 会话，区别在**谁创建了它** —— 那正是 `createdBy` 的定义。
  这样 `SessionKind` 的闭集一个字节不用改，也不会出现"两份闭集各自漂移"
- **`createSession({ createdBy })` 只在传了值时才写 meta**，`POST /api/agent/new` 的磁盘行为**逐字不变**
  （不传 ⇒ 连一条 meta 记录都不会有，与改动前完全一致）
- **名字前缀 `⏱` 保留**：CLI 的 `pi --resume` 列表里没有图标，前缀是那里唯一的线索
- **顺带修好一个既有缺口**：meta 记录存在之后，`set_tools` 里的 `updateSessionMeta({ lastToolNames })`
  不再空操作（tech-debt §28 记过"任务会话的 loadout 只在审计行里有痕迹"）
- **审核抓到一条只在 CI 出现的假红**（本地绿、CI 红，最难查的那种）：`ui-fixture.sh` 从**外部**写
  `session-meta/<id>.json`，而批量 meta 映射有进程内缓存、只有**应用自己的写**（`atomicWriteMeta` /
  `removeSessionMeta`）才让它失效。实测：走 CI 顺序（新目录 → 起服务 → fixture → 冒烟）时
  **列表**端点报 `createdBy: null`（侧栏因此不画图标，check 必红），而**单会话**端点报 `"automation"`（读的是
  不经缓存的 `getSessionMeta`）。修法：fixture 末尾一次 `/api/sessions?cwd=…&force=1` 强制重扫
- **门禁**：`npm test` **1346/1346**（+3：`isAutomationSession` / `normalizeMeta` 认得 `automation` /
  未知值仍兜底 `manual`）；`test:api` **114/114**；冲烟 **86/86**（`--many 300` 时 **89/89**）
- **夹具的诚实性**：给 b1a4 的 meta 写 `lastToolNames: ["read"]` 而不是 `[]` —— 空集合在语义上是
  "用户把所有工具关掉了"，而该夹具从没跑过工具，那会是一条假事实

## v0.8.215 — 2026-11-11

模型可以**提案**一条定时任务了（F12 二期）。这是这条线上第一个给模型写权限的改动，所以
三条门禁是先定下来再实现的：**字段白名单**（没有 `tools`，一律只读）、**创建即 `paused`**、
**双层上限 + 审计不含 prompt**。一句话概括：**模型只能提案，人才能启用。**

- **工具**：`automation_create`（`lib/automation-tool-extension.ts` + `pi.registerTool`）。
  参数只有 `name` / `prompt` / `schedule` / `cwd`；没有 `state`、没有 `tools`。
  唯一的启用路径仍然是 `PATCH /api/automations/[id]`（人 + cookie）或手改文件。
  返回文案写「**暂停**，需人工启用」—— 工具结果直接进模型上下文，乐观的措辞会变成谎
- **`PRESET_FULL` 不许学它的名字**（差点踩到的坑）：`getPresetFromToolEntries()` 用**精确集合**比对，
  把新名字塞进 `PRESET_FULL` 会让**所有现有会话**的 preset 推断落到兜底的 `default` ——
  用户什么都没做，工具集被静默收窄。所以走"能力工具"通道：对推断不可见、会话启动时由客户端合并。
  `lib/tool-presets.test.mjs` 两头都钉（推断不可见 + 带 flag 才合并）
- **门禁在注册层**：`ANNOVIBE_AUTOMATION_RUNNER=0` 时工具**根本不存在**（`test:api` 的 `15ab` 钉住
  15 个工具且不含它；关掉时也能顺带保证那条服务器的任务不被自愈翻成 `interrupted`）。
  另加一条单测用假 `pi` 钉"开着时必须注册一次"—— 工厂抛错会被 `bindExtensions` 的 try/catch 吞掉，
  名字拼错同样静默，只测"不存在"那半边等于没测
- **读 → 写之间不许有 `await`**（审核抓到，已修）：工具里先把 `await isProjectCwdAllowed()` 做完再读 store。
  原来的顺序会在几百毫秒的窗口里静默吞掉 runner 的 `claimTask()`（→ 下个 tick **双跑**）、
  人手的 `PATCH {"state":"active"}`（→ 点了启用却没生效）、或复活一个刚被 `DELETE` 的任务
- **审计**：`automation-audit.jsonl` 多一种 `action: "create"` 行（`taskId` 前 8 位、`schedule`、`cwd`、
  `state: "paused"`），**不含 prompt** —— 任务文件本身就是 prompt 的权威副本
- **门禁**：`npm test` **1343/1343**（+12：create 8 + presets 4）；`test:api` **114/114**（+1：`15ab`）；
  冲烟 **85/85**（`--many 300` 时 **88/88`）
- **真机验证**：runner 开 → `get_tools` **16** 个含 `automation_create`（`description` 里带 `PAUSED`，
  `active: false` —— 能力工具的激活由客户端合并，与 `retain`/`recall`/`reflect` 同一口径）；
  runner 关 → **15** 个且不含它
- **新债**（审核留的两条观察，都记进 `docs/tech-debt.md`）：
  §29 「Off preset 仍暴露能力工具」（memory 工具在这次改动之前就已经如此，收法二选一，不许只改一边）；
  §30 `normalizeTask` 的 `state` 兜底是 `active`（fail-open，建议改 `paused`）

## v0.8.214 — 2026-11-11

关掉 `docs/tech-debt.md` **§27**：`/api/smoke/prompt-admission` 自 pi 1.4 起**永久挂起**
（实测 `curl -m 10` → 无响应）。它不该是产品 bug，却比产品 bug 更糟 —— 一个永不回答的探针
会把 `test:api` 从"红"变成"卡住"。修完并接进门禁。

- **根因**：pi 1.4 起 `send({type:"prompt"})` 要等 SDK 调用 `options.preflightResult()` 才返回
  `{runId}`；那个假会话的 `prompt()` 只返回一个由外部 resolve 的 Promise，而 resolve 它的那一步
  又排在 `await send(...)` **之后** —— 闭环互等。现在假会话照 pi 的签名回调
  `options.preflightResult?.("started")`
- **它为什么能静默坏半年**（两层，都补上了）：① 不在 `npm run test:api` 里；
  ② `test:api` 起的服务器没设 `ANNOVIBE_ENABLE_SMOKE`，所以该路由在那里本来只回 404
- **探针自己必须有界**：场景包进 `Promise.race` + **5 s** 上限（`rawRequest` 是 15 s，5 < 15），
  超时返回 500 `{passed:false, error:"timeout", hint}` —— 回归变成一条 FAIL，而不是挂住的脚本。
  超时后 `scenario()` 仍在跑，所以每个 `await wrapper.send()` 前 `assertAlive()`：
  否则会给**已销毁**的 wrapper 重装 idle 计时器（`send()` 第一行就是 `resetIdleTimer()`）
- **门禁**：`npm run test:api` **113/113**（+1：`15aa`，同时断言 `elapsed < 5000ms`，实测 **8ms**）；
  `npm test` **1331/1331**；冲烟 **85/85**（`--many 88/88`）
- **诚实的边界**：假会话**自己**调 `preflightResult()`，所以 `15aa` 覆盖的是"探针不再挂"+
  "wrapper 的 admission 语义没变"，**不**覆盖"pi 真的会回调"——后者由真实 prompt 路径与
  "prompt 自己 resolve 也算接受"的兜底负责。这句话写进了 §27 的验收

## v0.8.213 — 2026-11-11

定时任务**闭环**（C5）：状态条上那一行终于会说话了 —— 上次失败、计划过期、还是"下一个 09:00"。
C1–C5 到此全部完成：能建（手写 JSON / CLI）、能跑（15s tick + 单实例锁）、能崩了自愈、能手动运行，
现在还能在侧栏一眼看出它有没有出问题。

- **端点**：`GET /api/workbench/status` 的 `automation` 不再是常量 `null`。
  新纯函数 `summarizeAutomationForStatus()` 投影 7 个字段：`total` / `active` / `nextRunAt` /
  `lastStatus` / `lastErrorCode` / **`overdue`** / `lockHolder` —— **不含** name / prompt / cwd / sessionId
  （`api-smoke` 15v 把"body 里出现 prompt 就挂"变成断言，automation 分支也被覆盖）
- **`overdue` 由服务端算**（`nextRunAt < now − 2 × 期望间隔`，期望间隔用 `intervalMsFor()`；
  `schedule` 非法则跳过该任务）。比 `lastStatus` 更能发现"runner 根本没在跑"
- **状态条点亮**：`lastStatus ∈ {failed, timeout, interrupted}` 与 overdue → `warn` 且短语排在最前；
  `lockHolder: "other"` → `muted`（用户在界面上无事可做）；健康时显示「下一个 HH:MM」。
  折叠行与展开行同源（同一个纯函数），所以两处不会说两套话
- **ui-smoke +1**：`the strip's automation line reports a failed last run`。
  两个保险都是必要的：① 它**必须排在「折叠零轮询」之后**——那条断言的前提正是 `automation === null`；
  ② 夹具任务用 `state: "paused"`——冒烟环境里的 runner 是活的，一个 `active` 且过期的任务会在 15 秒内
  被真跑起来，断言就不确定了；`finally` 里删文件 + reload，长命 server 上的下一轮又回到"没有任务"
- **门禁**：`npm test` **1331/1331**（+2 投影断言）；`test:api` **112/112**；冲烟 **85/85**
  （`--many 300` 时 **88/88`）
- **真机验证**：种子一个 5 小时前的 `active` 任务 → 端点返回 `overdue: true`、`active: 1`、
  `lockHolder: "self"`，body 里 grep 不到 prompt/cwd/sessionId；16 秒内 runner 把它 claim 起来
  （投影与 tick 对同一份状态得出一致的结论）
- **手动验收清单**：`docs/manual-verify-checklist.md` 新增 J 节（J1–J5 = design §11 的五条，
  J6–J8 = `paused` 不跑 / `failed` → warn / `lockHolder: "other"` → muted）

## v0.8.212 — 2026-11-11

定时任务**第一次能被人看见和操作**（C4）：列表、暂停/恢复、删除、立即运行都有路由了。
仍然**没有**创建入口 —— 任务靠手写 `automations.json`（F12 的裁决：创建交给以后的工具，UI 只读）。

- **`GET /api/automations`**：返回任务表（含 name / prompt / cwd / schedule / tools / state /
  `nextRunAt` / `lastStatus` / `lastErrorCode` / `consecutiveFailures` / `recentRuns`），
  **不含**会话文件路径。顺带幂等懒启动 runner（即使宿主没有加载 `instrumentation`）
- **`PATCH /api/automations/[id]`**：只接 `state` / `name` / `schedule` / `tools`，其余字段静默忽略
  —— 所以**仍然没有改 prompt 的入口**。改 `schedule` 时用 `nextSlotAfter()` 重算 `nextRunAt`；
  `state: "active"` 会把已经过去的 `nextRunAt` 重排到下一个未来槽（恢复不该触发一次补跑）
- **`DELETE`**：删除任务但**不删**它绑定的会话文件（会话是用户的）
- **`POST /api/automations/[id]/run`**：“启动”不是“等待”：同步 `claimTask()` + 写盘（写盘成功才算 claim），
  然后把执行丢到后台。已在跑 → 409 `ALREADY_RUNNING`；`paused`/`disabled` → 409 `TASK_NOT_ACTIVE`
  （用一个“正在运行”的码去描述一个**没在跑**的任务是让状态词自说自话）；另一实例持锁 → 409 `AUTOMATION_LOCKED`
- **`tools: "full"` 不再靠“不传”来放宽**（tech-debt §28 关闭）：`resolveTaskToolNames(task, { projectTrusted })`
  是唯一判定，runner 拿到 wrapper 后**无论新建还是复用**都 `set_tools`，不再继承上一次的只读 loadout
- **安全**：三条新路由全落 `session` 类；`lib/api-auth.test.mjs` 加四条分类断言（含 `/[id]/run/extra`，
  防日后被放宽成前缀）；`api-smoke` 加四条黑盒断言
- **两个端点的数据最小化口径故意不同**：`GET /api/automations` **返回** prompt（它是 prompt 的编辑器），
  `GET /api/workbench/status` **永不**返回 prompt（它只是一眼）。两者各写各的断言（15x / 15v），
  所以“把 prompt 从 automations 里删掉”会挂测试，而不是惄惄上线
- **门禁**：`npm test` **1329/1329**（+6：`parsePatchBody` 4 条 + `resolveTaskToolNames` 2 条）；
  `test:api` **112/112**（+4：15w 401 / 15x 200 含 prompt 且无 session 路径 / 15y 400 `INVALID_SCHEDULE` /
  15z 409 `ALREADY_RUNNING`）；冲烟 **84/84**（`--many 300` 时 **87/87**）
- **真机验证**（克隆里起服务）：`POST /run` → 200，紧接着再 POST → 409 `ALREADY_RUNNING`，
  任务进入 `running` 并建出带 `⏱` 名字的会话

## v0.8.211 — 2026-11-11

定时任务**自己会动起来**了（C3）。仍然没有 UI —— 任务靠手写 `automations.json` 创建 ——
但这一版之后：进程起来就会按时跑、跑完写回一行状态、崩了会自己收尸。

- **`lib/automation-runner.ts`**：15s tick（`unref`）、单例挂 `globalThis`、
  `~/.pi/agent/automations.lock` 的 pid 归属（另一个活实例持锁时本进程**不起 tick**，
  但仍把 holder 记在内存里供端点和状态条读）、首次 tick 前跑**自愈三步**、
  结算后**不** `destroy()`（否则会向 SSE 监听者发 `session_detached`，把正在看这个会话的标签页踢掉）
- **`instrumentation.ts`**：`register()` 里启动 runner。三道守卫都有实测理由：
  `NEXT_RUNTIME !== "nodejs"`、`NEXT_PHASE === "phase-production-build"`、以及**动态 import**
  （顶层 import 会把 runner 与 SDK 拉进 build/edge 的模块图，守卫就来不及了）。
  实测：`next build` 不执行 `register()`；`next start` 恰好一次（`NEXT_RUNTIME=nodejs`）；
  `instrumentation.js` 被编进 `.next/server/`，所以发布 `.next` 不会把它漏掉
- **自愈三步的顺序与语义被修正了两次**（都是真机跑出来的，不是读代码读出来的）：
  - 启动收尸的窗口从 `2 × 超时`（16 分钟）改成 **0**。原来的写法让「崩溃 → 16 分钟内重启」的任务
    **永久卡在 `running`**：自愈只在启动时跑一次，那一次看到它才跑了几十秒便判定“没过期”，
    之后再没有任何一轮会看它，`selectDueTasks` 永远跳过它、也没有任何错误码。
    0 是安全的，因为启动时刚拿到单实例锁；
  - 收尸必须把下一次推到 `backoffFor()` 之后（否则重启后第一个 tick 原地重新 claim，
    一个会带崩进程的任务就变成崩溃循环）；而 `reconcileSchedules()` 必须**保留**窗口内的未来值
    —— 退避写下的时间故意不在网格上，用“必须在网格上”去校验会把它覆盖成下一个网格槽
    （实测：恢复写了 now+30s，对账改成 5 分钟槽，退避表因此每次重启都作废）
- **状态词不自相矛盾**：`claimTask()` 现在清 `lastErrorCode`。之前一个刚被 claim 的任务会同时是
  `lastStatus: "running"` 与 `lastErrorCode: "interrupted"`，状态条会把上次的失败当成这次的结论
- **失败分类与可观测性**：`lib/automation-error.ts`（封闭集 + 文案 + `countsAsFailure`）；
  审计行 `~/.pi/agent/automation-audit.jsonl` 一行一次运行，**不写 prompt**（实测 grep 不到）、
  不写路径，`taskId` 只取前 8 位；超 1 MiB 写一条 `audit_disabled` 后停
- **真机验证**（克隆里 build + 起服务，不看单测）：`cwd_missing` 任务在首个 tick 内完成
  claim→失败→退避→审计；运行中 `kill -9` → 重启 → `interrupted` + `fails:1` + 退避 30s **保留**，
  到期自动重试并**复用同一会话**（未新建第二个会话文件）；死锁被新 pid 接管；
  在冒烟环境里 runner 也会起（`automations.lock` 出现），浏览器冒烟仍 84/84
- **门禁**：`npm test` **1323/1323**（+12：error 2 + decisions 8 + boot 2）；`test:api` **108/108**；
  冲烟 **84/84**（`--many 300` 时 **87/87**）
- **新债**：`docs/tech-debt.md` §28 —— `tools: "full"` 复用旧会话时会继承上一次的只读 loadout
  （fail-closed 方向安全，但不是用户直觉），留给 C4 在“改任务”的路由里一起做

## v0.8.210 — 2026-11-11

定时任务的**地基**（C1 + C2）。没有用户可见变化，但把三个“看起来对、实际会静默地坏掉”的形态
先钉死了；下一个包（runner + 路由）才不用一边排错一边改契约。

- **`lib/automation-schedule.ts`**（纯函数，零 import）：`nextSlotAfter` / `planCatchUp` /
  `backoffFor` / `isValidSchedule` / 四个上限常量。interval 从锚点推（不从 now 推，否则每次 tick 都漂移）；
  daily 走**本地墙钟**（跨 DST 那天是 23 或 25 小时，仍按本地 09:00）
- **`planCatchUp` 要两个时间输入，不能合并**：`anchorMs` 是网格锚点（给 `nextSlotAfter`），
  `nextRunAtMs` 是那个本该已经跑过的槽（给滞后判定）。曾经用 `now - createdAt` 算滞后 —— 那会让
  **任何活过 24 小时的任务永久 `skipped`**（锚点不随运行前移，daily 任务第二天就再也不跑）；
  用 `nextSlotAfter - interval` 算又是死代码（那个点总在 now 的一个 interval 内）。
  两条都写了、都错了，现在有一条「30 天前创建、1 小时前该跑」的回归断言钉住
- **`lib/automation-store.ts`**：`~/.pi/agent/automations.json`（`writePrivateFileAtomicSync`，`0600`）。
  空文件当空表；**解析失败抛 `AutomationStoreError` 且绝不写回**；未知字段与非法 `schedule` 原样保留
  （后者由 runner 决定“不跑”，store 只存取）；`recentRuns` 只 append + 截断到 20
- **`lib/session-create.ts`**：从 `POST /api/agent/new` 抽出的共享创建路径，route 与（下一步的）runner 共用。
  C0 实测：在 `setTimeout` 回调里调用同样可用（38ms 建成，会话出现在 `/api/sessions?cwd=`）。
  route 只剩“解析 body → 调它 → 可选发首条 prompt”，400/404/409 的文案与状态码逐字不变
- **`lib/run-settle.ts` + `AgentSessionWrapper.waitForRunSettled()`**：主信号是 `prompt_done` / `prompt_error`，
  **不是** `agent_settled` —— 实测后者到达时 `finishPromptRun()` 已跑过，所以它**不带 `__runId`**；
  而 **`abort` 之后一个事件都不发**，所以超时必须**自己**结算，且只在本次 run 仍持有 `activePromptRunId`
  时才 abort（否则会打断接管之后的**别人的**对话，而界面侧连痕迹都没有）
- **`getRunningRpcSessionIds({ exclude })`**：调度器问“有人在跑吗”时不能把自己的 run 算进去，
  否则并发永远被锁在 1。默认无参行为完全不变（4 个现有调用点不受影响）
- **门禁**：`npm test` **1311/1311**（+23：schedule 10 + store 7 + settle 6）；`test:api` **108/108**；
  冲烟 **84/84**（`--many 300` 时 **87/87**）—— `test:api` 的 108 条把 route 抽取后的
  400/404/409、`deferPrompt` 与 fork 契约全部复验了一遍
- **设计稿**：`docs/plans/2026-11-10-automation-design-v2.md` §12.0（C0 实测结论）

## v0.8.209 — 2026-11-11

从斜杠菜单选中的技能不再往输入框里插文本，而是变成 composer 上方的一枚**芯片**，发送时才展开成
`/skill:x`。好处很具体：技能不会被用户误删半截，也不用在正文里看一行命令。服务端**零改动** ——
pi 的 prompt 协议只吃文本。

- **纯函数**：`lib/composer-skills.ts`（`isSkillCommand` / `buildPromptWithSkill` /
  `stripPromptSkillPrefix`，6 条单测）。无技能 → 文本原样返回（不 trim）；有技能 →
  `"/skill:x\n\n正文"`；只有芯片、正文为空 → 只有命令行
- **只允许一枚芯片**：这不是 UI 口径，是协议事实 —— SDK 的 `_expandSkillCommand()` 按**第一个空格**切
  技能名，其余全部当 `args`，所以 `/skill:a /skill:b` 只有 `a` 生效、`b` 变成字面文本。第二次选择是
  **替换**。比“能选两个但只有一个起作用”诚实
- **失败恢复不再重复展开**：`useAgentSession` 的恢复分支用 `stripPromptSkillPrefix()`（精确逆运算）
  把展开后的前缀剔回正文，再挂回芯片 —— 否则重试会合成 `/skill:x\n\n/skill:x\n\n…`
- **Steer / Follow-up 不再静默丢芯片**：`sendQueued` 也走 `buildPromptWithSkill`（引擎侧
  `_queueUserInput` 自己会展开 `/skill:`），并把芯片清掉。之前「只有芯片」时按钮可点、点了无声返回
- **选中后焦点回 textarea**；`hasSendContent` 把芯片算作内容；芯片**不**进草稿（与附件一致，
  刷新后文本在、芯片没了）
- **闸门**：`npm test` **1288/1288**（+6）；`test:api` **108/108**；冲烟 **84/84**（`--many 300` 时 **87/87**）
  —— 新增 `a skill picked from the slash menu becomes a chip, not text`，证据是**请求体**
  （`POST /api/agent/*` 的 `postData()` 含 `/skill:composer-chip-demo`），不是 DOM 字面量：
  服务端落库前已把技能展开成 `<skill name=…>`，读 innerText 是竞态
- **冒烟夹具**：`scripts/ui-fixture.sh` 种一个 agent-dir 级全局技能 `composer-chip-demo`，
  让这条断言不依赖本机装了什么；同时把 A 包那条“取最长命令做查询”改成排除 `/skill:` 行
  （否则最长命令变成技能名，而技能现在不再插文本，那条必失败）
- **设计稿**：`docs/plans/2026-11-10-workbench-automation-plan-v2.md` §4-D（v1 §6 漏了恢复链与 IME，已作废）

## v0.8.208 — 2026-11-11

侧栏里多一条**工作台状态条**：不打开任何面板就知道「机器在忙什么、有没有东西要你动手」。
它是**一行**可展开的三行明细，不是一个新页面、也不是仪表盘。

- **纯函数**：`lib/workbench-status.ts`（`summarizeCollapsed` / `summarizeExpanded`，零导入、
  不碰 fs/网络/React，10 条单测）。`warn` 只表示**需要人动手**：项目未信任、上次运行失败/超时/中断、
  计划已过期未触发、IM 网关异常。未知 / 未配置 / 未启用一律 `muted`（0.8.203 的 `enforced` 教训）
- **一个端点**：`GET /api/workbench/status?cwd=` 只吐闭集枚举 + 时间戳，**不返回** prompt / cwd /
  sessionId / 任何路径（`api-smoke` 15v 把这句话变成断言）；5s 进程内缓存；拿不到就是
  `projectTrust: "unknown"`，不是 500；`imGateway` 用既有的 `running | stopped | stale`
- **节奏**：`hooks/useWorkbenchStatus.ts` —— 挂载 1 次探针，`automation === null` 时**零轮询**；
  有任务时折叠 30s / 展开 10s；`document.hidden` 暂停；失败即挂起（不自动重试），只有两个有界复活入口
  （点击 / cwd 变化）。`setTimeout` 链 + 单飞 + 代次作废，不订阅任何 SSE
- **侧栏零新请求**：runtime 行用 `SessionSidebar` 已有的 `runningSessionIds`；
  设计里原来的「上下文 42%」被**删掉**——它需要把 `ChatWindow` 的 `get_state` 快照提升到
  `AppShell`，为一行数字重构状态归属不划算。`AppShell` 只多传一个 `updateAvailable`
- **门禁**：`npm test` **1282/1282**（+10）；`test:api` **108/108**（+2：无 cookie 401、有 cookie 200）；
  冲烟 **83/83**（`--many 300` 时 **86/86**）—— 新增「折叠一行 / 展开三行 / reload 后仍记得」与
  反向断言「**稳定之后 30 秒零新请求**」（不是「总共 1 个」：探针是允许的，要防的是轮询）
- **设计稿**：`docs/plans/2026-11-10-workbench-status-design-v2.md`（v1 作废）

## v0.8.207 — 2026-11-11

斜杠菜单补上**打字过滤**。0.8.205/0.8.206 只让 44 行列表「滚得到、走得动」，列表本身**不可缩小**：
装了 40 个技能时，要找一个命令仍然只能在静态长列表里翻。现在菜单顶部多了一个过滤框，
边打边缩，`↑↓`/`Home/End`/`Enter` 全部作用在**过滤后的**列表上。

- **纯函数**：新增 `lib/slash-menu-filter.ts`（`normalizeSlashQuery` / `rankSlashItem` /
  `filterSlashSection`）。排序是**节内**的（名字前缀 > 名字子串 > 仅描述命中 > 同分保持原序），
  节之间的顺序仍由调用方保持 —— 否则 `/compact` 会被排进技能列表中间，分节语义消失
- **索引从过滤后的数组重算**：`slashEntries` 与 `slashOffsetShortcut` / `slashOffsetDynamic`
  全部改用过滤后的长度；空的一节连标题一起不渲染。任何一处留在未过滤数组上，
  `data-slash-index` 就会和 `slashEntries[slashActiveIndex]` 不一致，`Enter` 会插入一行用户
  看不见的命令（`entryIds` 对齐错误的手前端版本）
- **空态**：三组都空时显示「无匹配命令」（`data-slash-empty`），不是一片空白
- **Escape 两段语义**：有查询 → 只清查询；无查询 → 关菜单并把焦点交还触发按钮（0.8.206 语义不变）
- **IME 守卫**：过滤框在 wrapper 内，keydown 冒泡到 `handleSlashKeyDown`；`Enter` 分支加了
  `event.nativeEvent.isComposing` 判断，中文输入法的上屏 Enter 不会误插入命令
- **门禁**：`npm test` **1272/1272**（+8 纯函数断言）；`ui-smoke` 新增一条
  `slash filter narrows the list and Enter inserts the filtered row`，冒烟 **81/81**
  （`--many 300` 时 **84/84**）。该条**不写死任何命令名**：冒烟跑在一次性 agent dir 上，
  技能列表取决于当前环境，查询串取自实际渲染出的最长命令；`Enter` 后断言的是被高亮那一行
- **设计稿**：`docs/plans/2026-11-10-workbench-automation-plan-v2.md` §4-A（v1 的排序规则会打乱分节，已作废）

## v0.8.206 — 2026-11-10

斜杠菜单补上**键盘导航**。它一直只能用鼠标点：菜单是按钮打开的，而 `Up/Down + Enter` 从未实现
（`@` 文件菜单早就有）。技能一多，键盘用户只能靠滚轮一个个找。

- **键位**：`↓/↑` 在整个列表上循环（**跨过 Native / Prompt Shortcuts / Skills & Commands 三个分节**，
  因为分节只是标题，不是独立的可导航区）；`Home/End` 跳首/尾；`Enter` 激活当前项；`Escape` 关闭并
  把焦点交还触发按钮
- **打开时不高亮**（`slashActiveIndex = -1`）：焦点在触发按钮上，此时 `Enter` 的语义是「关掉菜单」，
  不能变成「悄悄插入第一行」。第一次按箭头才开始走列表（从 `-1` 出发，`↓` 落到第 0 项、`↑` 落到末项）
- **高亮与滚动联动**：`data-slash-index` + `data-active` 标出当前行，`useEffect` 用
  `scrollIntoView({ block: "nearest" })` 把它拉进 0.8.205 那个固定高度的滚动区（`End` 实测
  `scrollTop` 0 → 1925，末行在视口内）
- **鼠标与键盘共用一条激活路径**：新增 `runSlashEntry()`，`/compact` 正在压缩时「停止压缩」的分支
  只写一次，不会因为两条入口而漂移；`onMouseEnter` 改为设置 active index（不再手改 inline
  background），所以悬停和键盘高亮不会同时出现两行
- **a11y**：触发按钮补 `aria-haspopup="menu"` / `aria-expanded`
- **闸门**：`ui-smoke` 新增两条——`slash menu keyboard walk highlights, scrolls and never inserts on
  Escape`（打开时无高亮 / `↓` 落到 0 / `End` 落到末行且在滚动区内 / `Escape` 关闭且输入框内容
  不变）与 `slash menu Enter inserts the highlighted command`。冒烟 **80/80**（`--many` **83/83**）
- 门禁：`tsc`、lint（0 warning）、`npm test` 1264/1264。渲染页实测（独立 worktree + 生产构建 +
  40 个假技能）：打开时 0 高亮、`Enter` 关菜单且输入框仍为空；`↓`→`/compact`、`↓↓`→第 3 项、`↑` 回退；
  `End`→末行（`/skill:gzh-design`）并滚动到可见；`Enter` 插入 `/skill:gzh-design` 并关菜单；
  `Escape` 关菜单且焦点回到 `/` 按钮；零 page error

## v0.8.205 — 2026-11-10

斜杠菜单装不下时**滚不动**：技能/命令一多，列表要么顶出屏幕，要么被裁掉，而且两种情况下都
没有滚动条。

- **根因**：下拉框是**内容撑高**的盒子，却写了 `overflow: hidden` —— 那个属性对它不生效，也不
  产生尺寸约束；桌面弹层向上展开（`bottom: calc(100% + 6px)`），超过视口高度的部分直接跑到屏幕外，
  根本无法到达；移动端 `mobileSheetStyle` 有 `maxHeight: min(60dvh, 420px)`，所以超出的部分被
  **裁掉**，同样没有滚动条。加上这个菜单没有任何键盘导航（`@` 文件菜单早就有 Up/Down），长列表只能
  看到前几项
- **修复**：弹层改为 `display:flex; flex-direction:column` 且加上高度上限
  （桌面 `min(55vh, 420px)`、移动 `min(60dvh, 420px)`），列表放进 `.slash-dropdown-scroll`
  （`flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain`）。
  `Commands` 标题与 compact 错误/提示横幅留在滚动区外，所以错误信息不会被滚走；
  `overscroll-behavior: contain` 避免到顶/到底时把页面一起带着滚
- **顺带修掉的第二个量出来的问题**：技能描述是 `white-space: nowrap`，绝对定位的弹层按
  shrink-to-fit 取 max-content 宽度当最小值——实测 **3842px**（视口 1400），也就是菜单绝大部分在
  屏幕外。加 `maxWidth: min(380px, calc(100vw - 24px))` 后实测 **378px**，描述省略号按预期生效
- **闸门**：`scripts/ui-smoke.mjs` 新增一条 `slash menu list has a capped, scrollable container`
  ——断言 `.slash-dropdown-scroll` 存在、`overflow-y: auto`、父层 `max-height` 不为 `none` 且
  `overflow: hidden`、滚动区 `min-height: 0`。旧代码里这个类名根本不存在，所以这条在修复前必红。
  冒烟 **78/78**（`--many` **81/81**）
- 门禁：`tsc`、lint（0 warning）、`npm test` 1264/1264。渲染页实测（本机 30141 有在服务的实例，
  验证在**独立 worktree + 自己的生产构建**里做，并用 40 个假技能把列表撑到 44 项）：
  桌面 1400×800 —— 弹层 378×393、`scrollHeight` 2318 > `clientHeight` 393、滚轮 `scrollTop` 0→300、
  面板完整在视口内、滚到底后最后一项可见可点；移动 390×844 —— 弹层 372×393、面板 top 442 / bottom 835
  在视口内、滚轮 0→250、`many-skill-40` 可达；两边零 page error

## v0.8.204 — 2026-11-10

生成式 UI 改为**始终开启**：顶部栏的切换钮、设置里的「Generative UI」页和 `generativeUI` 设置项全部删除。

- **设置项退场**：`AnnoVibeSettings.generativeUI` 删除（`lib/annovibe-settings.ts`）；旧文件里的
  `generativeUI: false` 由 `normalizeSettings()` 直接丢弃——一个已经退场的字段不能继续当隐形开关，
  也不能在下次写盘时被悄悄保留。`PUT /api/settings` 不再接受该字段
- **提示词恒带 widget 能力**：`lib/rpc-manager.ts` 的每轮组装不再看 `settings.generativeUI`，
  `<widget-capability>` 与按消息的 `<widget-guidelines>` 恒生效；`get_state.systemPrompt` 也不再有
  「关掉时剥掉 widget 段」的分支，`lib/widget-prompt.ts` 的 `stripWidgetPromptBlocks()` 随之删除
  （它只为那个分支存在）
- **渲染路径恒开**：`MessageList` / `MessageView` / `MessageViewBlocks` 不再逐层传
  `renderVisualCodeBlocks`，聊天叶子（`TextBlockMarkdown`）无条件传 `true`。`MarkdownRenderer` 保留该
  prop 作为**管线选择而非设置**：文件查看器（`codeBlockViewer: "file"`）不传它，所以 `.svg` 文件标签
  仍然显示源码而不是活 widget
- **UI 删除**：`AppToolbar` 的切换按钮（`topbar-generate-ui-toggle`）、`SettingsDialog` 的
  `generative-ui` 页与 `Toggle` 组件、`AppShell` 的 `handleGenerativeUIToggle` 与其三处透传、
  `ChatWindow` 的 `generativeUI` prop 全部移除；`/smoke` 页两处传参同步
- **文档**：`AGENTS.md` 新增「Generative UI has no switch」——包括「`renderVisualCodeBlocks` 是管线不是
  设置」、「文件查看器不得传它」、「退场字段必须被丢弃」三条，避免下次被当作 bug 修回去
- 门禁：`tsc`、lint（0 warning）、`npm test` 1264/1264（数量不变：无用例钉过这个开关，这也正是它
  能安全删除的原因）。浏览器验证在**独立 worktree + 自己的生产构建**里做（本机 30141 有在服务的实例）：
  `smoke:ui` **77/77**；另用渲染页确认三件事——顶部栏不再有 `.topbar-generate-ui-toggle`（主题按钮仍在，
  证明工具栏确实渲染过）、设置对话框里没有 "Generative UI" 页、`/smoke` 的 `svg-visual-code` 面板
  仍产出 `iframe[title="svg preview"]` 且不显示 `<svg` 源码（这正是 `renderVisualCodeBlocks` 那条
  链路的活证据，也是「别把 prop 删成 false」的自动反证）

## v0.8.203 — 2026-11-10

用户报告 `GLIBC_2.29 not found`。根因不在我们的代码，而在 `next` 16.4.3 自带的原生 SWC 二进制——
现在把它从启动路径上彻底移除了。

- **根因（实测，不是推测）**：`@next/swc-linux-x64-gnu@16.4.3` 的 `strings` 里引用了
  `GLIBC_2.28/2.29/2.30`，即要求 **glibc ≥ 2.30**；低于此值 `require` 抛
  `version 'GLIBC_2.29' not found`，Next 回退到 `@next/swc-wasm-nodejs`，而 next 的 `files`
  **不发布** `wasm/`——它是在首次启动时从 registry 现下 ~30MB。离线/内网主机因此根本起不来，
  能联网的也要为一次配置转译付 30MB 和一屏 `Attempted to load @next/swc-*` 告警。
- **运行期为什么需要 SWC**：只因为 `next start` 要读 `next.config.ts`
  （`server/config.js` 只对 `.ts` 配置走 `build/next-config-ts/transpile-config.js` → `loadBindings()`；
  `.next` 是预构建的，除配置外运行期不再需要 SWC）。
- **修复**：`next.config.ts` → **`next.config.mjs`**（原生 ESM，Next 对所有非 `.ts` 配置走裸
  `import()`）。启动不再探 SWC、不再下载、不再告警，任意 glibc / 离线主机都能起。`tsconfig` 用
  `checkJs` + `allowJs` 继续对配置文件做类型检查（`@type {import("next").NextConfig}`），
  `resolveAppVersion` 的可注入设计保持不变。
- **门禁（防止改名回退）**：`lib/next-config-version.test.mjs` 重写为 8 条——用 `-r` 预载让
  `@next/swc*` 与 `build/swc` 一律抛错后，仍要求 **Next 自己的** `loadConfig()` 成功且
  `configFileName === "next.config.mjs"`；另加两条断言：仓库里不得再出现 `next.config.ts`、
  `package.json` 的 `files` 必须发 `.mjs`。旧的两条 SWC 转译用例删除（它们测的正是被移除的路径）。
- **CI**：`WASM Config Load` 改为 `Config Load Without SWC`——同一个预载下真实 `next start`
  必须就绪，且日志里不得出现 `next.config.ts` / `Attempted to load` / `GLIBC_2.`。
  `lib/smoke-gate.test.mjs` 的 CI 形状断言同步（仍 3 处启动，1 处必须是 `forbid-swc.cjs`）。
- **文档**：`AGENTS.md` 的「loader-agnostic」一节改写为「发出去的是 `.mjs`，永远不要改回 `.ts`」，
  含 glibc 实测数字、WASM 下载这一环与两条断言；`README.md` / `docs/release-package-guardrails.md` /
  `docs/adr/0004` 的路径同步。
- 门禁：`tsc`、lint（0 warning）、`npm test` **1264**（+1）、`pack:check`（888 文件 / 8172.9 KiB，
  包里只有 `next.config.mjs`）；本地实测 `node -r forbid-swc.cjs next start` 就绪、
  `✓ Running next.config.mjs took 16ms`、安全响应头齐备。

## v0.8.202 — 2026-11-10

一次针对「在设置里改模型配置会不会把 `models.json` 写坏」的审稿与修复。结论是**写不坏**
（原子写、schema 闸门、凭据写-only 都在），但存在四条「文件没坏、人却被卡住或悄悄丢东西」的
缺陷，全部修掉，并各自留下能变红的断言。

- **读盘口径原来比 pi 严**（新增 `lib/models-config-json.ts`）：pi 的加载器是
  `JSON.parse(stripJsonComments(stripBom(content)))` —— 它**接受** BOM、`//` 注释与尾逗号；
  我们用的是裸 `JSON.parse()`。于是 pi 能正常加载的文件，在设置页里读成空配置、`PUT` 恒定 500：
  provider 全列不出来，保存也永远失败。不是损坏，但是死路。现在按 pi 的口径读，差分测试直接
  import SDK 的 `dist/utils/json.js` 做逐字比对（上游正则一改就红）。**空文件**读成
  `{providers:{}}`（pi 自己报 parse error，但空字节里没有可抢救的信息，"永久拒绝写"只会把面板锁死），
  半截文件仍然拒绝、磁盘字节不动。四个读者全部同源：编辑器路由、`models-config/test|discover`
  的凭据回填（读不出来 = "磁盘上没有 key" → 测试按钮恒定 401）、`/api/models`（读不出来 =
  "一个 provider 都没配" → 整个内置目录不被过滤、用户手写的 `contextWindow` 被忽略）、
  `/api/debug-models`；只读内容的四处共用 `readModelsJsonBestEffort()`
- **符号链接会被换成普通文件**（新增 `lib/models-config-target.ts`）：原子写是 temp + rename，
  rename 落在**链接**上会把链接本身替换掉、目标保持旧内容 —— 面板一切正常，dotfiles 那份永远停在
  旧版本，且没有任何报错（已复现）。现在写盘前解析真实路径写穿，链接保留；**失效链接拒绝**写
  （`existsSync()` 对它为 false，「文件还没建、随便写」会悄悄吃掉用户的链接）
- **失败不再一句话打天下**：`解析失败 / 读不出来 / 失效链接` 三类文案分开（对着一个失效链接说
  「请修复语法」只会把人引向错误的修法），`PUT` 的 500 加 `expose`，客户端的 `saveBlocked` 也认
  这条 `configError` —— 否则用户点 Save 只是撞一个必然失败的请求。横幅里补了「重新载入」：
  在外面把文件修好之后不必关掉整个设置面板
- **写盘管线收成一个同步函数**（新增 `lib/models-config-write.ts`）：
  `① 形状 → ② 读盘 → ③ 读失败即拒 → ④ revision → ⑤ 字段 → ⑥ merge 凭据 → ⑦ sanitize+写盘`。
  revision 栅栏之所以有效，不是乐观，而是因为这段**没有 `await`**（Node 单线程 + 路由唯一挂起点是
  `req.json()`）：第二个 PUT 的读盘发生在第一个写完之后 → `409`，而不是"两票都通过、后写的静默
  覆盖"。这条前提以前没有任何东西守着，现在由 `lib/models-config-write.test.mjs` 的
  「两个保存同一基线：第二个冲突」直接钉住 —— 往管线里插一个 `await` 会让它翻面
- **注释会丢，但不再静默**：写回是 `JSON.stringify()`，所以手写的 `// 注释` / 尾逗号在保存后消失。
  `GET` 新增 UI-only 键 `configNotice`（已登记 `UI_ONLY_KEYS`，不落盘，端到端有断言），
  编辑器在顶部说明「保存时会写回标准 JSON，这些会被去掉」
- **独立 reviewer 审出四条 P2，全部采纳**：`/api/models` 这个漏掉的第五个读者（真问题，见上）；
  `lib/models-config-target.test.mjs` 原用例只判不写、"链接还是链接"必然为真（空转）→ 改成真写一次
  并断言目标内容更新（反向对照：把 `target.path` 改回 `path` → 恰好这一条变红）；
  失效链接的 `throw` 在写盘瞬间落到通用 500（文案丢失）→ 改成返回 result；
  `api-smoke` 22l 在不支持符号链接的挂载上会 EPERM 而让后面几十条变哑 → 降级成一条 FAIL
- **门禁**（在克隆里 fresh build 后实测，本机 dev 实例未被 `next build` 污染）：
  `npm test` 1236 → **1263/1263**、`test:api` 103 → **106/106**（22j 注释文件往返 + 22k 空文件可修 /
  半截拒写 + 22l 链接写穿与失效拒绝，并顺带确认从未执行过的 30e–30j 通过）、
  `smoke:ui` 76 → **77/77**（`--many` 80；新增"models.json 读不出来时 Save 被禁用、footer 说原因、
  横幅里有重新载入"）；`tsc` / `lint` 零警告
- **两条新债**：§25 跨进程写者互斥（同进程已由同步临界区保证；两个进程共享一个 `~/.pi/agent`
  仍是 check-then-act，含对 §15/审稿里那句错推论的修正记录）、§26 保存会丢注释与格式（刻意接受
  + `configNotice` 的补偿）

## v0.8.201 — 2026-11-09

修掉切 `enforce` 的那个实测阻塞项 —— 而且**改的不是预设，是 ceiling 的构造**。

先做了影响评估（`docs/plans/2026-11-09-enforce-impact-assessment.md`）：按本机 31 个真实子会话的
toolCall 统计，**5 个（16%）会失去它们实际用过的工具** —— `contact_supervisor`（2 个用过）与
`watchdog_diff`（3 个），因为 ceiling 按"父的 active tools"构造，而 Annovibe 的 `PRESET_AGENT` 里
没有这两个扩展工具。用已安装的 `resolvePiLaunchToolPlan()` 复算确认：
`removedTools: contact_supervisor, watchdog_diff`。

- **语义修正**：ceiling 是**许可清单**，不是**供给清单**。父没有理由持有子 agent 的**上行通道**，
  把"父没有"当成"子不许"，等于把管道当成了能力。现在 `buildSubagentCeiling()` 分两支：
  父的 loadout 里有 `subagent`（能委派）→ `allowedTools` 额外包含
  `SUBAGENT_CHILD_COORDINATION_TOOLS`（`contact_supervisor` / `intercom` / `bg_wait` /
  `structured_output` / `watchdog_diff`）；没有 `subagent` → 与之前完全一致。**`[]` 仍然是 `[]`**
  —— "父没有工具"是断言，不是缺席
- **为什么不动预设**：把 `contact_supervisor` 塞进 `PRESET_AGENT` 会给**父**一个它不需要的工具。
  改 ceiling 更小、更窄、语义更准
- **复测**（同一脚本、同一批 31 个子会话）：`children that would lose at least one tool: 0/31`
  （修前 5/31）
- **两处产物**：`docs/plans/2026-11-09-enforce-impact-assessment.md`（测量方法、结果表、
  以及三条测量局限——"用过什么"是下界、父的历史 tool set 大多没记录、`PRESET_WORKBENCH` 老会话同理）；
  `tech-debt §24` 加 24.1 验收记录
- **门禁**：`npm test` 1234 → **1236/1236**、`smoke:ui` **76/76**（`--many` 79/79）、`test:api` **103/103**
- **默认值仍未变**：还是 `dry-run`。现在切 `enforce` 已经没有已知的"会拿走子 agent 真用过的东西"
  —— 但那剩下的是个**策略决定**（要不要在没有观测到问题的情况下开启强制），不是工程前置

## v0.8.200 — 2026-11-09

`tech-debt §23` 收尾：项目信任接进 `denyExtensions`、核实"`mcp:` 死角"**并不存在**、空 ceiling 的后果
在失败之前说清。**债务清单到此再次为空**，而把 ceiling 切到 `enforce` 从"缺前置"变成了一个纯粹的策略决定。

- **`denyExtensions` 接项目信任**：`buildSubagentCeiling(tools, { projectTrusted })` —— `options` 是**必填**
  （安全开关不该有"忘了传"的静默默认值），只有**肯定**的信任答案能打开扩展；盒子在建盒子时用
  `lib/project-trust.ts` 读**一次**，读不到 / 抛错 → 未信任 + 闭集短码 `trust-unreadable`。
  真机实测：空项目（没有需要信任的资源）`denyExtensions: false`（没什么可拒），
  有 `.agents/skills/` 但未信任的项目 `denyExtensions: true` —— 两者都出现在 `get_state.subagentCeiling`
  与 `subagent_capabilities.ceiling` 里
- **"`mcp:` 是死角"经实测不成立**：上一轮报告说 `mcp:` 选择器不受 `allowedTools` 约束。
  用已安装的 `pi-subagents@0.84.0` 的 `resolvePiLaunchToolPlan()` 四组实测：`allowedTools: ["read"]` 下
  `effectiveMcpTools: []` 且 `removedTools` 点名那个 MCP 工具；列进 ceiling 就保留；无 ceiling 的对照
  也保留。**上一轮的结论是错的，这轮用测试把它钉成了事实**（`lib/subagent-ceiling-contract.test.mjs`
  的 `mcp: selectors are filtered by allowedTools`）。真正超出 `allowedTools` 的只有**环境扩展注册的
  MCP server**，那正是 `denyExtensions` 的职责
- **空 ceiling 的后果前置到 UI**：快照多一个 `allowsRead`（**三态**：`true` / `false` / 缺字段=未知）。
  `enforce + registered + allowsRead === false` 时提示追加「父会话未开 read：需要读取 skill 的子 agent
  会启动失败」并升为 **warn** —— 在失败发生**之前**说，而不是让用户对着
  `… excludes required tool 'read' for lazy skill loading.` 猜。缺字段**不**当作 `false`
  （那会把"服务器没说"变成"子 agent 一定失败"）
- **门禁**：`npm test` 1220 → **1234/1234**（0 skip）、`smoke:ui` **76/76**（`--many` 79/79）、
  `test:api` **103/103**
- **`tech-debt`**：§23 八条全部关闭（第 6 条是"核实后不成立"）。新债从 §24 起

## v0.8.199 — 2026-11-09

`tech-debt §23` 的三项：**"上限没生效"现在在 UI 上看得见**、默认值进 settings、以及一条不依赖构建的契约测试。

- **面板提示**：`subagent_capabilities` 的应答多了 `ceiling`（服务端已有盒子，零额外请求），
  `describeCeilingHint()` 把它翻成一行话 —— `dry-run` 写"只记录，未强制"（muted）、
  **`enforce` 但尚未同步写"未生效"并标 warn**、`too-old`/`unavailable`/`failed` 写"不可用 + 闭集短码"、
  `null`（未装 pi-subagents）**什么都不渲染**。抽屉关着不发请求，默认体验不变
- **默认值落 settings**：`AnnoVibeSettings.subagentCeiling`（`off` / `dry-run` / `enforce`，默认 `dry-run`），
  解析顺序 **env > `annovibe-settings.json` > `dry-run`**，非法值降级成 `dry-run` 并告警——**不会**因为
  写错一个字符串就悄悄变成 `enforce`
- **一条不依赖构建的契约测试**（§23 第 4 条）：直接调已安装 `pi-subagents` 的
  `resolvePiLaunchToolPlan()`，断言 `allowedTools: ["read"]` 下 `effectiveTools` 只剩 `read`、
  `removedTools` 含 `bash`。它在 `npm test` 里跑（本轮实测 **ran, not skipped**），
  守住的是"ceiling 的真实生效点"，而不是我们的封装
- **门禁**：`npm test` 1191 → **1220/1220**（0 skip）、`smoke:ui` 74 → **76/76**（`--many` 77 → **79/79**）、
  `test:api` **103/103**。两条新断言的实际输出：
  `tone=muted text="子 agent 能力上限：dry-run（只记录，未强制）"` /
  `tone=warn text="子 agent 能力上限：未生效（enforce 已开启但尚未同步）"`
- **`tech-debt §23` 进度**：第 1 条后半、第 3 条、第 4 条已完成；仍**未关闭**
  （剩：项目信任接线 `denyExtensions`、`mcp:` 死角、空 ceiling 的 UI 文案）
- **实现子 agent 这次没有预置版本号** —— 上一版正是因为预置了 `0.8.197` 而实际发布成 `0.8.198`，
  规则已写进它的 prompt

## v0.8.198 — 2026-11-09

> 版本号说明：本段一度分成了两条（实现子 agent 预先把 `package.json` 写成 0.8.197 并加了一条 197 的条目，
> 发版脚本再 bump 一次就成了 **0.8.198**，而 `v0.8.197` 这个 tag 从未存在）。已合并为一条，标题按实际发布版本。


第四轮审计（P2 代码 + 整体回归）的修复。两条真缺陷都在 **ceiling 的可见性**上：一条能把
fail-open 说成"已强制"，另一条让那 7 个接线点在变异测试里全绿；其余是预算、拼写与文档的口径。

- **`session_shutdown` 之后 ceiling 永不重新注册，而 `get_state` / 审计行说 `enforced`（中，R8-F1）**：
  pi 的 `session.reload()` 就是"`session_shutdown` → 同一个 box 建新 runner → `session_start`"，
  而 `dispose()` 当时是**终态**（`disposed = true`，`sync()` 从此空转）。reload 之后整个余生没有注册，
  `get_state` 仍然报 `{"mode":"enforce","status":"registered","allowedTools":0}`、审计行写
  `policy:"enforced", allowedTools:[]` —— 一句和事实相反的话。现在 `dispose()` **只释放 handle**
  （并 bump 一个 `epoch`，让**在途**的那次 `sync()` 不会登记到已经不在的 runner 上），下一次
  `session_start` 重新注册。真机形状的事件序列现在是 `registers=1 → disposes=1 → registers=2`
- **`subagentCeilingSnapshot()` 丢掉 `applied`，`status` 因此恒假（中，R8-F1）**：`status` 从
  `runtime.status` 反推，而运行时对象活得比 `dispose()` 久。现在快照暴露 `applied`，并据此给出真实状态：
  `enforce` + 未注册 = **闭集新值 `not-synced`**（不是 `registered`）。审计行的 `policy` 走同一张表，
  所以 `enforce` 但未生效时是 `not-synced` 而不是 `enforced`。**选了 `not-synced` 而不是 `dry-run`**：
  `dry-run` 是"我们决定不强制"，与"本想强制但此刻没生效"是两件事；也不合并进 `unavailable` —— 那个值的
  读者动作是"去装/升级 pi-subagents"，而这里包装得好好的
- **P2 的接线零测试：7 个变异全绿（中低，R8-F2）**：新增 `lib/subagent-wiring-guards.test.mjs`（源码形态
  守卫，照 `subagent-streaming-guards` 的写法：去掉注释、只匹配调用语法）：`get_state` 的两个快照键 /
  `setImmediate` 回调内才写盘 + 回调外无写 / 只有 `name === "subagent"` 才排审计 / `extensionFactories`
  四个工厂 / 扩展的三个事件名 / `session_start` 的 handler 真的 `sync()` / `destroy()` 里控制面先于
  ceiling / `set_tools` 的 `sync()` 带 `.catch()`。**每条都改坏一次验证变红**，红灯名见
  `report-H4.md` §2
- **`void this.subagentCeiling?.sync()` 没有 `.catch()`（低，R9）**：今天 `sync()` 自己全部 try/catch，所以
  不可达；一旦它开始 reject，代价是一次**未处理 rejection**（Node ≥15 = uncaughtException）。补 `.catch(() => {})`
- **`countLeaves()` 是唯一没有预算的遍历（低，R8-F3）**：`maxVisits` 只覆盖渲染，rollup 对**每个**容器
  从头递归一遍整棵树。深度 ≥ ~4k 的链内部 `RangeError` 被 `catch` 吞掉 → **整棵树静默消失**
  （`runs` 为空时面板什么都不画），8^6 = 262k 节点的灌水快照要 **334 ms**（`useMemo` 里，主线程）。
  现在 rollup 与渲染用**同一个上限**（独立计数器，不互相偷预算）、每个节点只算一次，预算耗尽时只报
  直接子节点数（精确）而不报假的 `0 running`
- **空 ceiling 的注释/测试名比事实乐观（低，R8-F4）**：`[]` 真正的后果是**带 skill 的 agent 启动直接抛**
  （`… excludes required tool 'read' for lazy skill loading.`，上游 `resolvePiLaunchToolPlan()` 实测），
  不是"子 agent 没工具"。注释、测试名与 `AGENTS.md` 改成事实
- **`(unnamed)` 与 `unnamed` 两种拼法并存（低，R8-F5）**：正常行写 `unnamed`、`audit_disabled` marker 写
  `(unnamed)`，于是 `jq 'select(.agent=="(unnamed)")'` 只能捞到 marker。统一到 `(unnamed)`（`(` 不在
  pi-subagents 的标识符集里，所以净化**永远不可能**产出它 —— 这才是它能当过滤器用的原因）
- **平铺路径也打 `None.`，于是"无快照逐字节等价"不成立（低，R8-F8 / C7）**：放弃空段 `None.`，平铺路径
  恢复 0.8.194 之前"只渲染非空段"的形状（树路径根本没有 Active / Completed 分段，`None.` 无处可去）。
  取舍写在 `components/SubagentPanel.tsx` 与 `lib/subagent-tree-model.ts` 的文件头
- **文档（R9）**：`v0.8.193`–`v0.8.196` 四段日期按 `git log -1 --format=%ad` 改成真实日期
  （11-08 / 11-09）；`v0.8.192` 段与 `v0.8.188` 段对"187 段改了没有"互相打脸 —— 统一为"已在 0.8.192 就
  地改正"；`v0.8.193` 段的"§1–§22 全部关闭"改成"§1/§4/§5 是裁决或例行、§14 已修复 6/7，不算未关闭
  条目；§2–§22 的缺陷类条目全部关闭"（`docs/tech-debt.md` 顶部同步加了这条口径）；`AGENTS.md` 的
  File Map 补上 P2 的 5 个 lib 模块 + `subagent-params`；"`buildSessionTree()` 让子会话无法变成 root"
  写反了 —— 真正的防线是 `listSessions()` 只扫顶层 `*.jsonl`；"disk 永不改 status 的唯一例外"补上它的
  三个前提（transcript 自己说 detached / 磁盘终态 / childIndex 对得上）
- **门禁**：`npm test` 1172 → **1191/1191**（新增 19：ceiling 盒生命周期 6 + 接线守卫 9 + 树模型预算 4）；
  `tsc` / `eslint` 干净。`smoke:ui` / `test:api` 由实现子 agent **未执行**（它无权 build），
  随后主 agent 在克隆里复跑：**74/74（`--many 300` 77/77）** 与 **103/103** 通过
  —— `SubagentPanel` 改过，平铺路径必须被证明未变
- **一条我自己的假阴性**：验证接线护栏时第一次显示"变异存活"，查下来是**我的替换没生效**（缩进不匹配），
  不是护栏弱；加上 `assert old in s` 后它立刻变红。判分前先确认变异真的落地了

## v0.8.196 — 2026-11-09

P2 治理层第三件：**审计行**（每个 `subagent` 调用留一行"这次 launch 被允许了什么"）+ **可见性**
（ceiling 的状态进 `get_state`，`tech-debt §23` 第 1 条前半与第 8 条由此关闭）。

真机验证（克隆里的 production build + 真实 pi-subagents + 真实模型调用）：

```
get_state.subagentCeiling → {"mode":"dry-run","status":"dry-run","allowedTools":19}
真实 prompt → 模型调用了一次 subagent → 审计文件出现且只有一行：
{"ts":…,"sessionId":"aaaa1111-…","toolCallId":"call_00_…","action":"single","agent":"scout",
 "taskCount":1,"decision":"allowed","policy":"dry-run",
 "allowedTools":["bash","edit","find","grep","ls","read","subagents_enable","write"]}
任务文本 grep 命中数：0   ← payload 从未落盘
```

- **`lib/subagent-audit.ts`**：一行 JSON，字段全部是闭集/有界（`action` 由 `args` 的**存在性**推导，
  `taskCount` 是数量，`agent` ≤64 且非法字符替换，`allowedTools` ≤40 且超出置 `truncatedTools`）。
  `task` / `prompt` / `message` 的**内容一次都没被读过**——理由写在文件头：一条 tool 输入可以携带整个文件；
  `~/.pi/agent` 对 app 可读而我们没有脱敏 route；"子 agent 到底做了什么"的权威记录是**子会话自己的 JSONL**，
  审计回答的是"谁被允许启动什么"
- **写点在热路径上**：`tool_execution_start` 里只做一次比较 + 一次纯内存快照 + 一次 `setImmediate` 排队，
  `stat` 与 `appendFileSync` 都在下一个事件循环；超过 1 MiB 停止追加并写一行 `audit_disabled`；
  写失败只 `console.warn` 一次，**永不抛、永不阻塞**（一个工具调用不能因为审计写失败而失败）
- **`policy` 与 `get_state` 用同一张表**（`subagentPolicyFromCeiling()`）：`enforce` 但**还没 sync** 不映射成
  `enforced`——"还不知道"不是"已限制"。runtime 的失败消息实测**含绝对路径**，已用闭集短码吃掉
- **计数会随会话变化，而且这是对的**：实测同一会话 `get_state` 报 `19`（首轮前）→ `8`（首轮后），
  因为 ceiling 在 `before_agent_start` 从父的**实时** loadout 重建。所以 `get_state` 的计数与审计行里的
  数组描述的是**不同时刻**，两者不一致是正常的——**不要**为了"看起来一致"把它们冻结在启动时，
  那会让父已经关掉的工具在 ceiling 里复活。这条已写进 `AGENTS.md`
- **门禁**：`npm test` 1154 → **1172/1172**、`smoke:ui` **74/74**（`--many` 77/77）、`test:api` **103/103**
- **`tech-debt §23`**：第 1 条前半（`get_state` 可见性）与第 8 条（审计行）已完成；仍**未关闭**
  （还差面板提示、项目信任接线、默认值落 settings、MCP 死角等）

## v0.8.195 — 2026-11-09

P2 治理层第二件：**capability ceiling 的机制**（默认 `dry-run`，行为不变）。

先回答计划里那个只有类型级证据的地基问题——"注册了 ceiling，pi-subagents 真的会照它削减子 agent 的工具吗"：
**会**，实测三组对照（child session 里直接数 `"name":"bash"` 的 toolCall）：

| 配置 | 子会话里的 bash 调用 |
|---|---|
| 无 ceiling（对照） | `{"command":"echo hi"}` + 结果 `hi` |
| **`enforce`**（`allowedTools: ["read"]`） | **没有**（文件里连 `"name":"bash"` 都不存在） |
| `enforce` + async | 没有；`status.json` 的 `capabilityAudit.removedTools` 含 `bash` |
| 默认 `dry-run` | 有（行为未变，只多一行日志） |

- **三个模块**：`lib/subagent-ceiling-model.ts`（纯函数：`allowedTools` 去重排序，**空数组有意义**——
  父一个工具都没开时子也不能有；未知模式值一律落 `off` 并告警，宁可不动也不要因为拼错而悄悄收紧）、
  `lib/subagent-ceiling-runtime.ts`（版本门槛 `< 0.83.1` 不注册、解析已装副本的
  `pi-subagents/capability-ceiling`、任何失败都不抛）、`lib/subagent-ceiling-extension.ts`（inline 工厂：
  `session_start` 取 sessionId、`before_agent_start` 幂等 sync、`session_shutdown` dispose；零 prompt footprint）
- **一个静默 fail-open 被抓住并修掉**：Next/webpack 需要的 `new Function("return import(s)")` 形式在
  **jiti（pi 的扩展加载器）里直接抛** `A dynamic import callback was not specified.` —— 后果不是报错，
  而是**什么都不限制**（探针 E 组：子 agent 照旧拿到 bash）。改成双形式 loader（`new Function` 优先、
  回退带 `webpackIgnore` 的字面 `import()`），并留一条"真包冒烟"单测覆盖这条路径（缺包时 skip）
- **默认不动行为**：`ANNOVIBE_SUBAGENT_CEILING` 未设 = `dry-run`（只算不注册、只打一行
  `{mode, allowedTools 数量}`，不记 payload 不记路径）；`off` 连日志都不打
- **注册表跨模块实例共享已验证**：从 bundle 路径、同一 bundle 的第二 module record、以及 `src/` 里另一个
  文件的独立模块实例读回 `sources:["annovibe"]` 都成立，`dispose()` 后读回 `undefined`
- **门禁**：`npm test` 1126 → **1154/1154**、`smoke:ui` **74/74**（`--many` 77/77）、`test:api` **103/103**
  （后两者在克隆里跑，本机 30141 未触碰）
- **为什么不上 `enforce`**：`tech-debt §23` 列了 8 条前置。最要紧的一条——loader 坏掉时只有一行
  `console.warn`，然后什么都不限制；切默认之前必须让它在 `get_state` 与面板上**看得见**。
  把 fail-open 藏起来之后默认打开，比不打开更糟

## v0.8.194 — 2026-11-09

P2 治理层第一件：**面板终于能看见层级**。之前 `mergeSnapshotRuns()` 用 `collectLeafNodes()` 丢弃容器，
于是 `workflow` / `step` 在面板里完全消失——用户看到一排平行的 agent，不知道谁属于哪个 workflow，
也不知道某一层还有几条没展开。

- **`lib/subagent-tree-model.ts`（纯函数）**：`buildSubagentRows({runs, snapshot})` → 容器行 / 叶子行 / 诚实行
  三种。容器行没有 agent 芯片、没有控制按钮（按钮只属于能寻址的叶子），右侧显示
  `2 running · 1 failed · 3 children`；`rollup` **只数叶子**（与 `summarizeSubagentSnapshot()` 用
  `collectLeafNodes()` 是同一口径，别让面板行数和 chip 计数打架）
- **没有快照时逐字节等价于今天的平铺**：这是硬要求，否则钻取与既有 smoke 会红。
  *（更正于 0.8.197）* 本版同时给平铺路径加了"空段打 `None.`"，于是这句当场就不成立了；0.8.197
  把平铺路径恢复成只渲染非空段（`None.` 一并删除——树路径没有 Active / Completed 分段，它无处可去）
- **`+N not shown` 的两种位置**：*（更正于 0.8.197，原文写成"按层报、在同一层最后一个兄弟之后"）*
  快照自己承认丢弃的条数分不出层，所以只打**一条**诚实行、追加在整棵树末尾（`depth: 0`）；
  "按层"的数字挂在**未展开容器行**的 `hidden` 上（`maxDepth` 到顶时它后面没有子行，注脚就跟着它）
- **阈值集中在 `lib/render-limits.ts`**（深度 3 / 行数 120 / 缩进 12px / 文案 64 字符，各带取值理由），
  组件里不再有字面量
- **补齐生产接线**：子 agent 实现时把这条列为"唯一缺口"（`ChatWindow` → `MessageList` →
  `SubagentFloatingPanel` 的 prop 链不在它的允许清单里），所以树只在 `/smoke` 里能看见。主 agent 补了这条
  ——否则就是第四次"宣布了但没做"
- **门禁**：`npm test` 1109 → **1126/1126**、`smoke:ui` 71 → **74/74**（`--many 300` 74 → **77/77**）、
  `test:api` **103/103**。三条新断言的实际输出：
  `container="WORKFLOW | review lane | 2 running · 1 failed · 3 children"` /
  `depth seq=subagent-container-row@0 subagent-run-row@1 ×3` /
  `text="+2 not shown" hidden=4 lastSibling=3`
- **验证方式**：build / smoke / test:api 全在克隆里（端口 31234 / 31299），本机 30141 未触碰

## v0.8.193 — 2026-11-08

清账版：把 `tech-debt.md` §21 的三处覆盖缺口与第三轮审计剩下的低危项一次收掉。**债务清单到此为空。**

- **§21-1 鉴权断言此前只覆盖"默认分支"**：`classifyApiPath("/api/sessions/<id>/subagents") === "session"`
  对 fail-closed 的默认分支恒真，无法区分"分类正确"与"根本没被考虑过"。现在两条子 agent 路径都断言
  `session`，并断言它们不在 `PUBLIC_PATHS` / `GATEWAY_PATHS`、不在 internal/memory 前缀通道下，
  另加两条"近亲路径"（`/api/sessionsfoo/…`、`/api/session/…`）确认前缀规则不会误吞
- **§21-2 `truncatedMetaFiles` 零覆盖**：补两条（基线为 0；与 `scanCapped` 互不污染——前者是"本会话的
  meta 被上限挡住"，后者是"整段遍历没看完"，两个数字不能相加）
- **§21-3 两个 route 的私有逻辑零单测**：`intParam` / `viewParam` 搬进 `lib/subagent-params.ts`（纯函数，
  行为一字未改：`""` / `"-1"` / `"1e3"` / `"+5"` / `" 7 "` / `"007"` / 小数 / 超上限全部有断言）；
  `readParentSessionId()` 两个 route 各有一份的实现收敛到 `lib/subagent-artifacts.ts` 一处（只追加，不改既有函数）
- **账本数字会误导**：`cost.total` 缺失时打印 `total $0.0000`（而 parent 是 $1.0000）→ 回退 `parent + children`；
  `formatCostAmount` 对 ≥1e15 做钳制，不再出现 `$1e+21`
- **两条"纪律"其实没被钉住**：`flush()` 的 catch 里 `dirty = false` 是**不可观测的死行**（删掉 13/13 全绿）
  —— 删掉并改注释，改用例钉住"每轮结算后只有一个定时器 / 挂起后零定时器"；"同一时刻只有一条在飞"
  此前零覆盖（删掉闸门全绿）→ 补一条"在飞时 markDirty + 推进去抖窗口 → 调用数仍为 1、峰值并发 1"
- **`onValue` 抛一次会把面板永久挂起**，且错误文案是"渲染异常"而不是"通道失败" → 移出 `try`，独立 `catch`
- **一条测试冻结了错误判据**：`lib/subagent-control.test.mjs` 里"两份枚举同源"那条硬编码了
  `{queued, running, paused}` 为非常态，于是把 `paused` 改对反而变红。改成从状态表派生期望值
  —— 现在 `paused` 的取值翻转它仍绿（它只管同源，不管取值），并由两条行为测试接手
- **`+N not shown` 的窄口子**：只覆盖"扩展自己承认的 omitted"。我们钳到 20 lane 时若载荷 >20 且没写
  `omitted`，会静默丢。改成 `max(载荷声明, 被我们钳掉的条数)`，22 lane 无 `omitted` → `+2 not shown`
- **门禁**：`npm test` 1088 → **1109/1109**、`smoke:ui` **71/71**、`test:api` **103/103**（三者本轮都实测，
  在克隆里跑；本机 30141 未触碰）
- **债务清单**：§1/§4/§5 是**裁决或例行**（没有「修好」这回事）、§14 已修复 **6/7**，它们不算未关闭条目；**§2–§22 里缺陷类条目全部关闭**，§21 是最后一条。14 次变异验证逐条记在 `report-H3.md` §2（该报告表里是 14 行，原文「13 次」少记 1）

## v0.8.192 — 2026-11-07

第三轮审计（"修复的副作用" + 回归猎手）报了 **12 条**，其中一条是**真回退**：
`v0.8.188` 修好的"detached 行永久 running + 3 秒轮询不停"在**多子节点**场景下又回来了。

- **并行/链式批次里的 detached lane 被漏判（高，真回退）**：回执是 **per-child** 的
  （真机实测：信封上既没有 `detached` 也没有 `exitCode`），而 `mergeSubagentDetails()` 仍然只把
  `results[0]` 交给 `isDetachedResult()`。于是 lane 1..n detached 时行保持 `exitCode: 0`、
  用量行印 `exit 0`、**永久 running**，`runningSubagentCount` 恒 ≥1 → 3 秒磁盘轮询永不停。
  三轮审计此前都没抓到，因为本机 13 个 run 全是单 child、没有样本。现在检查**所有** `results[]`
  （信封级也看一眼）。回归测试：删掉修复 → `not ok 13 - a detached lane other than the first still
  marks the row detached`
- **`paused` 的终态判据与上游相反（中高）**：上游 `terminalState()` 把 `paused` 当终态并写 `endedAt`，
  而我们的表标 `terminal:false`，同时又允许对 paused 根节点发 stop（面板里几乎所有行都是 root）
  → 点 stop → 卡满 60 s → 降级 → 按钮又出现 → 可以无限循环。裁决：**`paused` 归终态**，stop 不再区分根/子。
  注释写清了为什么不选另一个方案
- **一次瞬时 504 让 status 永久停更（中）**：`markDirty()` 在挂起时直接 return，没有任何复活路径，
  挂起期间点的 stop 永远等不到确认（行 `stopping` 满 60 s 而磁盘视图早已 `complete`）。
  加入**有界**复活：`agent_settled` / 重开面板 / 距上次失败 ≥30 s 后的第一条事件各允许**一次**探测，
  再失败继续挂起并指数退避（上限 5 分钟）。**不是**回到 0.8.190 的每事件自旋
- **降级后到达的终态留下 `expired:true`（中）**：行同时显示 `stopped` 与「已请求，仍在运行」且永不消失。
  终态到达时无条件清 `expired`
- **护栏测试既假红又假绿（中）**：把 replay 污染挪到 `emitTransient` 的**调用点**，6/6 全绿；
  而 4 种合法重构（抽方法 / 改名 / 体内注释提到 `bufferReplayEvent` / 局部布尔）全部**假红**。
  现在只匹配调用语法并加了调用点守卫，四种重构的假红回归逐条贴在报告里。**一个会误报也会漏报的守卫比没有更危险**
- **「重试」按钮在 501 之后是死按钮**：`unavailable` 不是可重试错误 → 改成静态说明，不再渲染按钮
- **状态表从 4 份手写收敛到 1 份**：`lib/subagent-widget.ts` 的 `NODE_STATES` 曾是第四份手写列表
  （当时与上游逐字一致所以看不出问题；一旦漂移，上游新终态会被 `mergeSnapshotRuns()` 静默映射回 `running`）
- **`parseControlCapabilities` 遇 `actions` 非数组会抛 TypeError**：降级为 `available:false`
- **文档**：`v0.8.187` 段当时写「12 条（4 高 4 中 4 低）」，真值是 **2/3/7**（该段已在**本次发布**里就地改正并留了更正说明，`v0.8.188` 段的注释指向的正是这次更正——两处说法以本句为准）；
  `v0.8.189`→`190` 的 `npm test` 数字断点（920 → 1015，+95 无人记账）已补齐说明
- **门禁**：`npm test` 1074 → **1088/1088**、`smoke:ui` **71/71**、`test:api` **103/103**
  ——后两者本轮**真的执行了**（在克隆里：`git clone --shared` + 软链 `node_modules`，端口 31234 / 31299），
  本机 30141 的实例全程未触碰。`tech-debt §22` 的两条「等构建 / 等真机」由此关闭：
  ① 30a–30j 全部通过；② 用一次真实 `async: true` 运行确认 `details.runId` 与
  `async-subagent-runs/<runId>/status.json` 的 `runId` **逐字符相同**，同一个 id 既能寻址 steer/stop
  也能定位磁盘钻取——R4 关于"两个 id 空间"的疑虑不成立
- **仍未关闭**：`tech-debt §21`（三处覆盖缺口）

## v0.8.191 — 2026-11-07

`v0.8.190` 的控制面审计修复。两份审计（代码攻击 + 文档诚实性）报了 **17 条**，其中最高的一条是：
**面板开着、status 一直失败，就会以 3.7 请求/秒无限重试**（≈13,300 次/小时，且每次 `send()`
都会让 wrapper 永不 idle 淘汰）。另有两处"缺一条就是回归"的护栏**今天删掉测试全绿**。

- **`flushStatus` 无限自旋（高）**：只有 501 清脏标，504/502/404/409/500 全都保持 `dirty`
  → `finally` 里无条件重排 250 ms 去抖 → 3.7 请求/秒。现在：**任何**结算结果都清脏标；失败**不自动重试**
  （错误留在面板上、给一个「重试」按钮）；轮询逻辑抽成 `lib/subagent-status-poll.ts`（时钟可注入、单飞、
  可选有界退避）。实测「连续 3 次失败 → 只发 3 次请求后停住」
- **`stopping` 的 60 s 降级是惰性的**：它只在 `applyAuthoritative()` 里算，而那个函数只由**成功**的 status 触发
  → status 一直失败时按钮永久变灰。现在由**真正的定时器**驱动 `expirePending()`（零 RPC）
- **两条流式护栏此前没有任何测试**：把 `emitTransient()` 改回 `emit()`、或删掉客户端 stall 时钟的排除，
  `npm test` 100% 全绿（审计变异 M1/M2 存活）。新增 `lib/subagent-streaming-guards.test.mjs`：
  行为层断言 `reduceAgentEvent` 对控制面事件返回空 patch（不把 idle 翻 running）+ 源码守卫断言
  `emitTransient` 方法体内没有 replay/运行计时副作用、stall 时钟那行确实排除控制面事件。
  **我自己做了反向验证**：注入 `bufferReplayEvent` → `not ok`；删掉排除 → `not ok`；复原 → 6/6 绿
- **控制面事件无条件重建 `Map`（整窗重渲染）**：`applyChildStatus`/`applyAuthoritative`/`rollback`/
  `expirePending` 在"什么都没变"时返回**同一引用**；面板关闭时 `child_status` 直接 return（不再 setState）
- **`stripAbsolutePaths` 漏短路径、误伤分数**：`/tmp/x`、`/a/b`、`~/…`、`../../etc/passwd` 现在全部脱敏，
  而 `50/50/50/50`、`1/2`、`2026/11/07`、URL、中文、markdown 链接一个字不动（13 组用例）
- **终态表缺 `rejected`/`partial`** → 上游拒绝的 run 会停在 `stopping` 60 s。两份枚举改为由
  `lib/subagent-run-states.ts` 单表派生，`rejected`/`partial` 归为终态
- **`interrupt` 是死按钮**（注释说"runId 存在"是第三道门控，代码没实现）；**成本行绕过 `cost` 能力门控**
  （审计 F6：按钮门控了，账本没门控）。成本行的门控抽成 `visibleCostLine()` 并单测
- **RPC requestId 碰撞**：in-flight id 集合，重复 id 立即 reject（`randomUUID` 不会撞，但测试注入点暴露过
  "一条应答结算两条请求"）
- **文档（第三次"宣布了但没做"）**：`NEXT-SESSION-HANDOFF.md` 的「**它现在是空的**」在 `v0.8.188` 的
  CHANGELOG 里被宣称已改正，实际**原封不动**——而那正是每个新 session 第一眼会读的那一行。
  现在删掉并改成「§20 已关（0.8.189）／**§21 仍未关闭，是当前唯一可开工条目**」，表格补上 §20/§21
- **`test:api` 的真值是 103 不是 97**（97 + 30e–30j 六条无条件断言，但**从未执行**）。四处文档统一为 103，
  并明确标注"推算值、未执行"；`tech-debt.md` 新增 §22 记这两处"等构建 / 等真机"
- **`AGENTS.md` 的 `File Map` 补 P1 的 6 个 lib 模块 + 2 个 hook + 2 个 component**（此前一个都没记）
- **修掉三处假注释**：`lib/subagent-integration.ts` 里那条"复核命令"（`grep eventBus` 实际 0 行命中，
  注入走的是 spread）、`lib/subagent-control.ts` 里 `resolveRowStatus`/`applyAuthoritative` 的"永不/唯一"
  （实测清零路径有 3 条）、`applyChildStatus` 的"以及权威终态时清 pending"（它不清）
- **`manual-verify-checklist.md` 补 P1 真机验证四步**（计划承诺过却不存在），每条写清怎么看结果与失败长什么样
- **门禁**：`npm test` 1047 → **1074/1074**、`smoke:ui` **71/71**（`--many 300` **74/74**）、
  `tsc`/`lint`/`node --check` 干净
- **一条被我否掉的断言**：本来想用浏览器断言"能力缺失时没有成本行"，实测**在夹具里永远不会红**
  （账本只在展开行里，且缺装夹具的行本来就无控件）——改为纯函数 `visibleCostLine()` + 单测。
  写了一发不会红的断言比不写更坏

## v0.8.190 — 2026-11-07

子 agent **控制层**：能停、能插话、能看成本。上一版只有 API，这一版把它变成按钮。

- **六条命令**：`subagent_capabilities / status / steer / interrupt / stop / cost`。宿主自己建一条
  `EventBus` 注入 `resourceLoaderOptions`，pi-subagents 的进程内 RPC bridge 注册在它上面 ——
  这条通道此前只有类型级证据，现在有真机验证：`status` 回扩展自己的数据、`cost` 出真实账、
  能力广告五项动作三项事件、`available` 在第一次 `get_state` 就已为 `true`（`ready` 事件先到，不用 ping）
- **每 wrapper 一条 bus**（刻意）：共用一条会让一个请求收到两条应答，并让 A 会话的 ping 被 B 会话的
  bridge 应答；`destroy()` 先 dispose box（in-flight `steer` 立刻失败，不挂 15 秒），
  且**绝不** stop 任何后台子 agent —— 销毁 wrapper 不是放弃会把结果写回来的工作
- **两条流式护栏**：控制面事件走新增的 `emitTransient()`，**不进 replay 环**（`jobs-changed` 每秒一次会把
  200 条环挤满 → 重连 `replay_gap` → 整段重载）、**不刷 `lastEventAtMs`**（否则 25 s 流式 stall 自愈被
  永久续命）；客户端也把这两种类型排除在 stall 时钟外，且 reducer 的 patch 为空（不把 idle 翻成 running）
- **能力门控**：`available === false`（未装插件）时**一个控制按钮都不渲染**，体验与之前完全一致
- **`stop` 的语义**：按钮进入 `stopping` 后**不会**显示 `stopped` —— RPC 的 `state:"stopping"` 是受理回执，
  不是终止证明；只有权威快照里的终态才清掉它（60 s 超时降级为"已请求，仍在运行"）
- **门的证据**：新增三条浏览器断言（`stop → stopping 而非 stopped`、能力缺失时控制按钮数为 0、
  成本行渲染 `$`），实际输出 `stop buttons=1 state=stopping` / `stop=0 controls=0` /
  `parent $0.5000 · children $0.2500 · total $0.7500 (下界)`
- **门禁**：`npm test` **920** → **1047/1047**（本版实际 +127；原文写「1015 → 1047」—— 1015 既不是
  上一版的终点 920，也对不上本版任何一个提交的声明数，那个 **+95 的断点从来没被记账**，
  由回归审计 R7 发现、在 `v0.8.192` 段更正）、`smoke:ui` 68 → **71/71**（`--many 300` 时 **74/74**）、
  `tsc`/`lint` 干净；`test:api` 97 → **103**（脚本里加了 30e–30j 六条，本轮**未执行** ——
  本机有在跑的服务，构建与浏览器验证都在克隆里做；103 是「97 + 六条无条件断言」的推算值）
- **验证方式**：build / `test:api` / `smoke:ui` 全在克隆里跑（`git clone --shared` + 软链 `node_modules`，
  端口 31299 / 31234）；本机 30141 的实例全程未触碰，仓库 `.next` 未重建

## v0.8.189 — 2026-11-07

清掉 `docs/tech-debt.md` §20 的三条触发式限制。三条里只有两条要改代码——第一条**实测后证明不需要改**。

- **fork-context 子会话：实测，不改代码**。用一次真实的 `context: "fork"` 运行确认布局：扩展会**同时**创建
  `<parentBase>/<runId>/`（空目录）与 `<parentBase>/forks/<runId>/<ts>_<uuid>.jsonl`，
  前者的存在正好让成员集检查通过，后者的 header 的 `parentSession` 指回父文件（亲缘校验也成立）。
  真实样本：`locateChildSession()` 命中、`hasSession: true`、时间线 11 条可读。
  上一版注释里"布局未验证 / fork-only run 不可达"的说法因此是**错的**，已改成事实；
  新增一条按实测形状（含空 run 目录、meta 无 `_<idx>_`）的回归用例。
  并行 fork run 仍 fail-closed —— 多个子节点文件同在一个目录、无法区分，这是设计内的拒绝
- **页内一条 > 4 MB 的行会让「加载更早」永久消失**：`projectTimeline()` 新增 `degraded: "budget"`，
  并且"这次没翻到 `offset` 那么深"时仍报 `hasEarlier: true`（修前是空页 + `false` → 按钮消失，
  前面 200 条永远读不到且无任何解释）。客户端用 `stalled` 挡住同一 offset 的重试（空页死循环的唯一防线
  从服务端挪到了知道"这个 offset 已经问过"的那一侧），`SubagentRunDetail` 把按钮换成一句说明。
  实测 5 MB 单行文件：`offset=1` → 空页 + `hasEarlier: true` + `degraded: "budget"`
- **列表 memo 看不见同名就地重写**：新增 `lib/subagent-memo-key.ts`，键里纳入
  `*_meta.json` / `*_output.md` 的 `name:mtimeMs:size` 签名（≤200 个文件，溢出计数），
  并把"stat 先读、内容后读，方向安全"的顺序纪律写进注释。实测：同名覆盖后 key 必变
  （同毫秒重写时 `mtimeMs` 不变，靠 `size` 生效——测试里写明了为什么只靠 mtime 不够）
- **门禁**：`npm test` 909 → **920/920**、`tsc`、lint 干净；`test:api` / `smoke:ui` 断言未动
- **还剩**：`tech-debt.md` §21 的三处覆盖缺口（api-auth 那条断言只测默认分支、route 参数校验与 memo
  零单测）。§20 现在是关闭状态，索引里也标了

## v0.8.188 — 2026-11-07

`v0.8.187` 的复审结果修复。两个复审子 agent（一个查代码、一个查"文档说的和代码是不是一回事"）
报了 **12 条**（2 高 / 3 中 / 7 低），其中最难看的一条是：**`v0.8.187` 自己宣布修好的事有两件没做**。

- **F1 的轮询部分没修好（高）**：`v0.8.187` 让 detached 行采纳磁盘终态，于是面板显示
  `Active (0)` —— 但 `runningSubagentCount` 取的是 **merge 之前**的 transcript 行，
  于是 3 秒轮询链**毫不停**。复审实测：`runningSubagentCount = 1` / `activeSubagentCount = 0`，
  两个数字互相矛盾，请求继续每秒一次。现在计数排除 detached 行（它们"running"只是因为没有消息），
  真机复核：merge 后 0 行 running，轮询随之停止
- **「`SubagentPanel` 死代码已修」是假的（中）**：`v0.8.187` 的 CHANGELOG 写了，代码**一行未改**。
  现在真的改了（共享空数组 + 只在真给 transcript 时解析）。这条是本项目最该记的教训：
  **宣布修好的东西必须真的在 `git show` 里**
- **前缀 owner 判定会静默丢掉本会话自己的 meta（中）**：4 KB 前缀里的正则没有层级概念，
  嵌套对象里同名 key 若排在顶层之前，就会把本会话的 meta 当成别人的 `continue` 掉，且不计数不报错。
  现在收集**所有**出现位置，只有"一处都不指向本会话"才跳过
- **`MAX_META_SCAN` 只是把静默从 200 挪到 1000（中）**：而且每次请求会重读 12–36 MB（别会话文件按 4 KB 前缀，
  但 >4 KB 的本会话文件被读两遍）。现在：≤4 KB 的文件一次读完即用（真机 reviewer meta 1.6 KB，原来开两次）、
  `scanCapped` 作为**返回值**给出并进 `omitted.scanCapped`，调用方再也分不清"没有更多"与"我们停止看了"的问题不存在了
- **forks 家族仍会给错答案（低）**：上一版只堵到 `child=1/5`，`child=0` 依旧拿字典序第一个文件。
  现在**只有恰好一个候选**才返回
- **detached 落在 `results[1]` 时两头都不生效（低）**：`isDetachedResult()` 只看 `results[0]`。
  改为任一子节点带 detached 回执即认
- **adopt 守卫比注释宽（低）**：`v0.8.187` 用赋值后的 `next.detached` 判断，等于让磁盘侧的证据给自己发许可证。
  改为只看 transcript 自己的证据（`run.detached` / `run.exitCode === -2`）
- **文档**：CHANGELOG 里"12 条（4 高 4 中 4 低）"实际是 **2/3/7**（指 `v0.8.187` 段；
  该段在 `v0.8.192` 已就地改正并标注了这次更正）；`subagent-run.ts` 注释仍写"8 行幻影"（实测 9）；
  两条 route 注释仍说"永不返回绝对路径"（时间线文本里就有子 agent 读过的路径，那是内容不是泄漏）；
  `tech-debt.md` 目录只列到 §16 而正文已有 §17–§21，且有两份文档说"tech-debt 现在是空的"——
  新的 session 照着这句话读，就永远看不见唯一两个未关闭的条目
- **门禁**：`npm test` 906 → **909/909**（新增：嵌套同名 key 不丢自己的 meta、小 meta 只读一次、
  扫描上限可见、forks 多候选 fail-closed）；`tsc`、lint 干净；`test:api` / `smoke:ui` 断言未动
- **复审纪律**：本轮 12 条里有 3 条是"上一版的修法自己引入了新问题"（N2 前缀判定、N5 守卫、N4 静默上限），
  2 条是"宣布了但没做"。所以这一版的规则是：**每条修复都必须有一个能在关掉它时变红的测试，
  且 CHANGELOG 的每一句都要能在 `git show` 里指出来**

## v0.8.187 — 2026-11-07

`v0.8.186` 的审计结果修复。审计子 agent 报了 12 条（2 高 / 3 中 / 7 低 —— 本轮原文误写为
「4 高 4 中 4 低」，`v0.8.188` 段已按审计原文更正为 2/3/7），其中**两条高通**都是真机上
可复现的语义缺陷，另外发现这一版的文档比代码更容易骗人——已一并改正。

- **detached 行永远显示 `running`（高）**：`pi-subagents` 在后台子 agent 活过父 turn 时把 toolResult 改写成
  `exitCode: -2` + `detached: true`，transcript 从此不知道结局。上一版把"假失败"改成了"假运行"：
  真机那个 run 的 meta 早就写了 `exitCode: 0`（5 天前跑完），面板仍挂在 `Active (1)`，并让
  `useSubagentRuns` 的 3 秒轮询**永不收敛**。现在 **detached 行**在磁盘给出终态时采纳磁盘 status
  （"disk 永不改 status"的唯一例外，理由写进注释与 `AGENTS.md`）；其余行仍以 transcript 为准。
  真机复核：该行 `running → completed`，面板里 **0 行 running**，轮询随之停止
- **共享 artifacts 目录的 200 文件上限会把本会话的 meta 全部挤掉（高）**：`subagent-artifacts/` 是同 cwd
  所有会话共享的扁平目录，而 `MAX_META_FILES` 原先作用在**目录**上、owner 过滤在其后。实测 253 个文件
  （250 个属于别会话，本会话 3 个名字排在后面）→ **返回 0 条**，且 `omitted` 报出了别人的 53 个文件。
  按每 run 4 个文件算，约 50 个 run 之后这个 cwd 里的新会话就开始静默丢字段。现在：上限只数**本会话**的
  meta，别会话的文件用 4 KB 前缀识别后跳过（`MAX_META_SCAN=1000` 兜住遍历），`truncatedFiles` 不再报别人的数字
- **`AGENTS.md` 一个字都没记这一层（中）**：新增两节——「Subagent children are a third kind of session」
  （目录名≠会话 id、四类 origin、artifacts 扁平共享、时间线只读文本、边界三件套）
  与「A detached subagent receipt is not a status」；`File Map` 补 8 个新文件与 2 条新路由
- **`tech-debt.md` 新增 §20/§21（中）**：三条已知限制（fork 布局无样本、>4 MB 行让"加载更早"消失、
  memo 看不见同名覆盖）+ 三处测试覆盖缺口，都按「现状 / 触发条件 / 验收 / 出处」写
- **文档比代码更会骗人（中）**：`NEXT-SESSION-HANDOFF` 同一个 bullet 列表里 **782 与 902 并列**；
  primer 还写 782；`manual-verify-checklist` 把刚作废的 62/93 又写了一遍；版本行还停在 0.8.185
  （registry 早就是 0.8.186）。现已统一到 **906 / 97 / 68 / 71** 与 `0.8.187`
- **CHANGELOG 的数字是本版改造前的（中）**：`v0.8.186` 段写的时间线 `40 条 / 9,289 B`
  是 **toolCall 目标行加入之前**的值，实测现在是 **11,248 B**。已改正，并把"8 行幻影查询"改成实测的 **9 行**
- **「响应里不含任何绝对路径」是字面假话（低）**：timeline 文本里就有子 agent 自己读过的
  `/Volumes/data/…/route.ts`——而那正是同一版在夸的 toolCall 目标功能。已把措辞改成
  "**路由自身**不返回服务端路径；时间线文本可能包含子 agent 记录的路径"
- **`forks` 家族不看 `childIndex`（低）**：那个布局没有 per-child 目录，原实现把第一个文件交给任何
  `child=N`——「错答比不答更坏」。现在只在"恰好一个候选"或 `childIndex === 0` 时返回，其余 fail-closed
- **detail 路由为了一个 summary 组装整个列表（低）**：每次点开一行都要走全部 run × 全部 child 的组装
  （50 run × 16 child 实测 ~53 ms）。改成只喂该 run 的 meta 与目录
- **`SubagentPanel` 的 `messages` 分支是死代码（低）**：`messages === undefined` 时每次渲染都新建 `[]`
  字面量 → 依赖恒变、`useMemo` 每帧重算。改为共享空数组 + 仅在真有 transcript 时解析
- **门禁**：`npm test` 902 → **906/906**（F1/F2/F9 各带一条**关掉修复必红**的回归测试，
  其中 F2 那条按审计的构造成立：253 个别会话文件排在前面）；`tsc`、lint 干净；`test:api` / `smoke:ui` 未改断言
- **审计纪律**：这一版的两条高通都是"把假话换了方向"造成的——F1 把假失败换成假运行，F2 把"读不到"
  换成"报别人的数字"。同一个根因：**没有在真机上把话说到底**

## v0.8.186 — 2026-11-07

子 agent 的**观察层**：能看见每个 run 在干什么，能钻进去读它的时间线与输出。全部只读，
零 `AgentSession` —— 一条 `readdir` + 一次有界反向读，不起 wrapper、不加载扩展。

之前只有一块"别人的快照"：`pi-subagents` 通过 `setWidget` 推一行 `PI_SUBAGENT_ASYNC_JSON:`，
我们解析成有界树显示。磁盘上其实一直躺着完整事实（子会话 JSONL、`*_meta.json`、`*_output.md`），
只是没有任何一条路把它们读过来。

- **会话四分类**（`lib/session-origin.ts`）：`root / fork / subagent / unknown` 按**路径形状**判定，
  header 的 `parentSession` 只做辅证 —— 实测同一台机器上子会话有的带这个 header 有的不带。
  `SessionInfo.origin` 必填，`buildSessionTree()` 只给真正的 fork 建边：将来谁把嵌套子会话纳入列表，
  它们也不会静默变成根节点
- **artifacts 层**（`lib/subagent-artifacts.ts`）：三种磁盘布局、成员集先于访问（坏 runId 零 fs 调用）、
  有界 meta 读、kernel 语义 realpath 容器检查、header 亲缘校验。**目录名不是会话 id**
  （目录 `9d14247a…`，其 header id 是 `01a19b36…`），所以子会话只能按目录枚举定位
- **时间线投影**（`lib/subagent-timeline.ts`）：从文件尾反向读，一条 734,545 B 的真实子会话
  `limit=40` → **40 条 / 11,248 B / 7.7 ms / 1 个 256 KB chunk**（`limit=100` → 26,296 B / 2 chunk）。不复用 `resolveSessionTailPage()`：
  turn 对齐会让 `limit=50` 返回 90 条 / 348 KB，且会挤掉**主会话**的 skeleton 缓存
- **两条只读路由**：`GET /api/sessions/[id]/subagents` 与 `…/subagents/[runId]`。路由**自身**不返回任何服务端
  路径（会话文件、artifacts 目录、子会话路径都只在服务端用）；时间线文本里可能出现绝对路径，那是子 agent
  自己读过的路径（见下条 toolCall 目标），不是我们泄露的；
  子会话不存在 / 产物已过期 / 文件不可读都是 200 + `degraded`，只有参数非法与"运行不存在"才 4xx
- **用量行**：`worker · deepseek/deepseek-flash:high · 89 tools · 100k→34k tok · 15m46s · exit 0`
  （数据来自父会话 `toolResult.details`，零额外读盘；`formatTokenCount` 是仓库唯一来源）
- **三条静默缺陷修掉**：`omitted` 解析出来却从不进摘要（20+ lane 时静默少数，现在 `+N not shown` 且在
  120 字裁剪**之前**拼入）；`mergeSnapshotRuns()` 用容器 id **覆盖** `runId`（钻取键），改 `parentNodeId`；
  `exitCode: -2`（detached 回执）被渲染成 `failed`，现在是 `running / detached`
- **两处只有真机才看得见的**：`subagent({action:"status"})` 是查询不是运行（真机会话里 31 行有 18 行幻影：
  9 行是这类查询、全部回 `Tool subagent not found`，另 9 行是真失败）；`locateChildSession()` 曾回退到**任意**兄弟子目录，
  让 `child=3` 拿到 `run-0` 的时间线 —— 现在只有"该 run 仅一个子目录"时才回退，回归测试关掉守卫必红
- **toolCall 行会说出目标**：真机时间线原本是四十行 `toolCall read`，现在 `read /Volumes/…/AGENTS.md`
  （白名单字段：`file_path`/`path`/`command`/`pattern`/`url`/`query`/`description`/`notebook_path`，
  payload 字段永不进预览）
- **前端**：面板关着 **0 请求**，打开 1 次列表；`详情`按页取 `view=timeline` / `view=output`（**不用
  `view=full`**，那会把两页叠成 36.5 KB），切回不重读
- **门禁**：`npm test` 782 → **902/902**、`test:api` 93 → **97/97**、`smoke:ui` 62 → **68/68**
  （`--many 300` 时 **71/71**）
- **验证方式说明**：本机 30141 上有一个正在服务的实例，所以 `build` / `test:api` / `smoke:ui`
  全部在克隆里跑（`git clone --shared` + 软链 `node_modules`，端口 31299 / 31234），
  仓库 `.next` 未被重建。新增的 6 条 drill-down 浏览器断言已进 `smoke:ui`（62 → 68）
- **同时修掉一处夹具陷阱**（`scripts/subagent-fixture.py`）：手写 JSONL 少一个括号会被 pi **静默跳过**，
  于是 UI 看起来像坏了。现在每一行由 `json.dumps` 生成，并在结尾逐行 `json.loads` 自证

## v0.8.185 — 2026-11-03

project-trust 横幅有了浏览器断言，`§3` 全部关账（`smoke:ui` 59 → 62）。

tech-debt §3 剩下这最后一条，原文还警告它「需要第三个未信任 cwd，会牵动 `GET /api/models` 的
`projectTrusted` 断言」。

- `ui-fixture.sh` 新增第三个项目 `cwd-c`，带 `.agents/skills/trust-demo`
  （`hasTrustRequiringProjectResources()` 的触发条件之一）且**不写 trust 条目**；
  `trust.json` 只给 `cwd-b`（文件非空，但 cwd-c 仍未信任）
- 三条断言：
  ①未信任项目显示「This project contains untrusted pi resources」+ `Trust project` 按钮；
  ②点击后横幅消失；
  ③**无此类资源的项目（cwd-a）不显示横幅** —— 这条负向对照防的是"横幅恒显示"
- **原文担心的副作用没有发生**：cwd-a/cwd-b 本身不含 trust-requiring 资源，`requiresTrust` 仍是 false，
  现有 models 检查全绿。这次是实测确认，不是推断
- **反向对照**：把 `ProjectTrustBanner` 的早退改成只有 `!cwd` 才返回（横幅恒显示）后，②③**同时**变红
  （60/62），①仍绿 —— 三条断言各自覆盖不同的东西，不是同一件事的重复
- 门禁：`tsc`、lint（0 warning）、`npm test` **782/782**、`smoke:ui` 59 → **62/62**
  （隔离副本生产构建 + 端口先验空闲）

至此 `docs/tech-debt.md` 里**没有"有风险但无自动化"的条目**了：§1 被裁决禁止为行数拆分、
§4 是季度人工复核（未到期）、§5 明确不做、§14 剩余项触发式（未触发）、§3 已全部完成。

## v0.8.184 — 2026-11-03

侧栏与顶栏不再把会话叫「(no messages)」：首批消息扫描有界放大 + 占位符不再当标题（`smoke:ui` 57 → 59）。

### 先把问题量化

在维护者自己的 **614** 个会话上统计，**103 个（17%）**拿不到名字，三种原因：

| 原因 | 数量 | 说明 |
|---|---|---|
| 首个用户消息在 **5 KB 表头窗口之外** | 15 | 前置有大量 `model_change` / `custom_message` |
| 首个用户消息**被窗口截断**（行不完整 → `JSON.parse` 抛错 → 静默跳过） | 33 | 首条消息较长（粘贴文档 / 附件） |
| 文件里**根本没有 user 消息** | 55 | 只有元数据 + `custom_message`，从未发过 prompt |

### 修法

- `lib/first-user-message.ts`（新，纯函数）：只接受**完整行**，调用方声明尾部是否被截断；
  `FIRST_MESSAGE_SCAN_BYTES = 256 KB` 为上限。`lib/session-reader.ts` 在 5 KB 头部找不到时
  **有界重读一次**，结果照旧写进 mtime 投影缓存
- **缓存自愈**：命中投影缓存且 `firstMessage` 是占位符时视为未缓存 —— 否则老用户的缓存会把
  `(no messages)` 一直留到文件本身变化（第一次跑真实数据时就是这个现象：87 → 57 只降到 86，
  补了自愈之后才降到真实的 57）
- `lib/session-display.ts`（新）：`sessionDisplayTitle()` / `sessionEditableTitle()`。
  侧栏行、顶栏标题、会话搜索统一走它 —— 占位符显示为 **未命名会话**，而重命名输入框**预填为空**
  （否则「打开就保存」会把占位文案存成真名字）
- 实测：614 个会话里 **557** 拿到名字（原 527），仍无名的 **57** 与「真的没有 user 消息」的数量一致

### 断言（smoke:ui 57 → 59）

- `ui-fixture.sh` 新增两个 fixture：一个只有元数据 + `custom_message` 的会话（`…b1a3`）、
  一个首个 prompt 在 8 KB `custom_message` 之后的会话（`…b1a4`）
- 两条断言都读 **`.topbar-session-title` 元素**，不是 `body.innerText` —— 第一版读整页文本，
  而会话正文里正好也有那句 prompt，于是**旧代码也能通过**（反向对照直接把它戳穿）
- **反向对照**：换回 0.8.183 的 `lib/session-reader.ts` 后，顶栏标题变回 `未命名会话` →
  恰好只有那一条红（58/59）

门禁：`tsc`、lint（0 warning）、`npm test` 768 → **782/782**、`smoke:ui` 57 → **59/59**
（隔离副本生产构建 + 端口先验空闲）。

## v0.8.183 — 2026-11-03

deferred media 的浏览器那一半终于有断言了（`smoke:ui` 55 → 57，债务 §3 只剩 trust 横幅）。

服务端把内联 base64 剥掉（`deferMedia=1`）只保留块索引，客户端再按 `(toolCallId, blockIndex)` 取回来 ——
API 契约早由 `test:api` 23a–23c 钉住，**但"图到底画出来没有"从来没人测过**。

- `scripts/ui-fixture.sh` 播一个 tool result 里带内联 1×1 PNG 的会话（`…b1a2`）；
- `scripts/ui-smoke.mjs` 走**真实的两次展开**（先 `[title="Expand process"]`，再
  `button[aria-expanded]:has-text("screenshot")`），断言 ①`img[src^="data:image/png"]` 真的画出来
  （`complete && naturalWidth > 0`），且请求参数是 `kind=image&blockIndex=1&toolCallId=call-media-smoke`
  —— **块索引必须穿过 deferral**；②同一 tool result 的文本仍在（证明剥离没有挪动块）。
- **反向对照**：把 `applyContextDeferral` 的 toolResult 分支改成不剥 payload，图片仍会显示（来自内联数据），
  但 **`requests=0`** → 恰好只有这一条变红（**56/57**）。这证明断言测的是"延迟往返"，而不是"页面上有张图"。
- **过程中两次断言错误，都是断言错、不是代码错**，值得记下来：
  ①第一版直接读页面找 `img`，但 tool result 在**折叠**的工具卡里，必须先展开流程面板**再**展开工具行；
  ②第二版把媒体检查插在了 `/smoke` 导航之后，后面的扩展条检查以为还在 gallery 页 —— 块顺序也是有语义的。
- 门禁：`tsc`、lint（0 warning）、`npm test` **768/768**、`smoke:ui` 55 → **57/57**（隔离副本生产构建 + 端口先验空闲）
- 仍未补：project-trust 横幅的浏览器断言（需要第三个未信任 cwd，会牵动 `GET /api/models` 的 `projectTrusted`）

## v0.8.182 — 2026-11-03

`smoke:ui` 终于断言 Save 按钮的**状态**（债务 §16 关账，`smoke:ui` 53 → 55）。

§16 记的是：把 `saveBlocked` 恒设为 `true`（谁都存不了）或把 footer 那条字段提示删掉，**49 条检查全绿**。
服务端闸门有 `test:api` 22c–22h 钉着，客户端这一侧一条断言都没有。

- **新增两条断言**（复用现有 `MODELS_CONFIG_API` mock，不动 `/smoke`）：
  ①合法配置（一个 model、id 非空唯一）上 Save **可点**；
  ②点 `+ model` 让新行 id 为空后 Save **被禁用**，且 footer 出现
  `providers.alpha.models.1.id` + 「model 必须有非空的 id」
- **不 PUT**（会污染 fixture），只断言按钮状态与文案；写路径继续由 `test:api` 覆盖
- **反向对照做了两次，第一次方法错了，值得记下来**：
  - 把 `saveBlocked` 钉成 `true` **不是** §16 描述的退化 —— 它会让空数组上的 `fieldIssues[0].path` 抛错，
    整页崩掉，8 条既有断言连带变红。**「钉死派生变量」不是合法对照**，因为它制造的失败与目标无关
  - 改成「Save 永远可点」（`disabled={saving || savedOk}`）才是「该灰没灰」：**恰好只有新加的那条变红
    （54/55）**，其余 54 条全绿
- `smoke:ui` 53 → **55**（`--many 300` 时 56 → **58**），在隔离副本的生产构建上真跑
- 门禁：`tsc`、lint（0 warning）、`npm test` **768/768**、`test:api` **93/93**（断言未改）

## v0.8.181 — 2026-11-03

关掉 §18 的尾巴；顺带修掉一个**会把测试打到别人实例上**的测试事故（`test:api` 92 → 93）。

### 先说事故

跑反向对照时我给 `test:api` 了一个端口，那端口上恰好还有一个**托管实例**在听（`ANNOVIBE_MANAGED=1`，
`PI_CODING_AGENT_DIR=/tmp/ui-b3d`）。`next start` 因端口被占而退出，脚本**默默连上了那个实例**，
把 fixture 写进了它的 agent dir —— 包括在「password-disabled」那一步删掉 `web-auth.json`，
导致该实例的 `/api/sessions` 一度**无凭据返回 200**。

- **已恢复**：`web-auth.json` 从 `~/.pi/agent/web-auth.json` 拷回并 `chmod 600`，复验两个端口都回到 401；
  写进去的 fixture `models.json` / `models-store.json` / `trust.json` 与临时 sessions 目录已删除；
  该目录的 `auth.json` 被清空过（2 字节 `{}`），凭据需要重新登录一次
- **根因不是运气**：脚本从不检查端口是否空闲。现在 `assertPortFree()` 在首次启动与每次重启前都会探一次，
  被占用就**拒绝运行**并提示 `API_SMOKE_PORT`，绝不连别人的服务
- 教训写进这里而不是只留在脑子里：**测试脚本的目标必须是自己起的进程**，任何「连上再说」的路径都算事故

### §18 关账

- `test:api` 28a：会话文件里塞 string content、缺 `thinking` 的 thinking 块、`content: null` 的 toolResult，
  再按 UI 默认参数（`deferThinking=1&deferMedia=1`）读，必须 **200 且 4 条消息**
- **反向对照已做**：把 `lib/context-deferral.ts` 换回 0.8.172 的版本后重跑，28a 返回 **500**，其余 92 条全绿
- 确认「没有显式 `stream_reset`」**不是缺口**：`agent_start` 在客户端已走 `streamAction: {type:"start"}`，
  `streamReducer` 直接把气泡清空，不需要额外事件
- 所以 §18 的剩余部分**没有代码改动**，只有断言补齐 —— 这也是「有风险但无自动化」清单的最后一项

门禁：`tsc`、lint（0 warning）、`npm test` **768/768**、`test:api` 92 → **93/93**（隔离副本 + `umask 022` 真跑）。

## v0.8.180 — 2026-11-03

关掉最后一处「有风险但无自动化」的缺口：删父会话时，正在运行中的子会话必须一个字节都不动（债务 §19 关账）。

- **为什么这条一直没测**：重挂的原子写已经有 26a–26d，但真正的风险是**并发**——子会话正在追加时重写它的文件。
  这需要一个**真的 busy** 的会话，而 `test:api` 的两个 fixture provider 都指向 `example.invalid`，prompt 会立刻失败
- **拿 shell 模式造 busy**：`POST {type:"bash", command:"sleep 12"}` 会让 wrapper 进入
  `busyOperations.add("bash")` 状态（`isBusy()` 为真）持续 12 秒
- **26e**：等 wrapper 真的 busy 之后（**轮询 `GET /api/agent/<id>` 的 `running`**，不能只 sleep——
  首个请求要加载扩展/技能，等 900ms 得到的「不 busy」是假的，第一版断言就这么假绿了），DELETE 父会话，
  断言子文件**字节完全一致**且 `parentSession` 仍指向被删父会话
- **26f**：同目录不出现 `.tmp` 残留（原子写的另一半）
- **反向对照已做**：去掉 `isBusy()` 跳过（等价于旧实现）后重跑，恰好只有 26e 变红
  （`bytes=false still-parented=false`），其余 91 条全绿
- **两个实现细节值得记住**：①`parentSession` 的比较必须用**字符串**而不是 `sameFile()` —— 后者走
  `realpathSync`，父文件已删，对"被跳过"的子会话也会返回 false（这是第二版断言假红的原因）；
  ②断言前必须在**运行开始之后**再取字节快照，否则运行本身的写入会被算到 DELETE 头上
- 门禁：`tsc`、lint（0 warning）、`npm test` **768/768**、`test:api` 90 → **92/92**（隔离副本 + `umask 022` 真跑）
- 顺带：`docs/NEXT-SESSION-HANDOFF.md` 的抬头从 `0.8.169` 对齐到 `0.8.180`（此前脱节 11 个版本），
  并把本机 umask 与 CI 不同这个教训写了进去

## v0.8.179 — 2026-11-03

三处「账不对」的收尾：`get_state` 不再谎报消息数、每次 `message_end` 不再全量扫描会话、删掉一个零调用点的死 hook。

- **`get_state.messageCount` 从常量 `0` 改成真实计数**（消息条目数，与会话列表同一口径）。写死 0 是**谎报**：
  任何相信这个字段的客户端都会把满会话渲染成「0 messages」。代价是每次 `get_state` 过一遍条目数组
  （`filter`，不复制消息体），只在 reconcile 时发生
- **`withLatestEntryId()` 的回退不再全量扫描**：`message_end` 不带 entry id，wrapper 要拿它去匹配会话条目，
  旧实现从尾部一直扫到文件头，并且对**每个**候选做 `JSON.stringify` —— 5000 条会话里带 base64 工具结果的
  情况下，这是每次 `message_end` 一次长时间同步阻塞。现在抽成 `lib/entry-match.ts` 的
  `findAppendedEntry()`：**先比对象身份**（SDK 通常直接给出条目里的那个对象），失败才序列化，
  且只看尾部 20 条；超出窗口就退回 `syntheticEntryId()`（比扫 5000 条更划算，客户端照样能去重）
- **删掉 `hooks/useStreamSnapshot.ts`**：零调用点。`lib/stream-session-manager.ts` 的 `connectionState`
  仍在内部使用（重连期间暂停 watchdog），只是那个 hook 没人用
- **`npm test` 763 → 768**：`lib/entry-match.test.mjs`（最新优先 / 只在尾部窗口内 / 窗口可调且 0 表示不搜 /
  空洞与抛错的谓词不影响后续匹配 / 空输入与非数组安全）
- 门禁：`tsc`、lint（0 warning）、`npm test` **768/768**；`test:api` 90、`smoke:ui` 53（`--many 300` 56）
  断言未改，由 CI 跑

## v0.8.178 — 2026-11-03

把「人工截图才发现的两个缺陷」变成门禁（`smoke:ui` 49 → 53）。

0.8.173–0.176 之间有两个缺陷**任何单测与 DOM 文本断言都看不见**，只有真渲染出来的截图能抓到：
`belowEditor` widget 一直卡在输入框上方（0.8.174 的 `placement` 只做了一半）、以及 `writeFileSync` 的
`mode` 被 umask 掩掉（0.8.175 在 `022` 主机上把 0664 变 0644）。这一版把它们搬进断言。

- **`/smoke` 新增两块 fixture**：Extension Strip（真实的 `PI_SUBAGENT_ASYNC_JSON:` 报文 + 一个
  `belowEditor` widget + composer 占位）与 Retry Banner（真实的 503 报文经 `classifyProviderError()`）。
  渲染的是**真实组件**，不是复制一份 markup
- **四条浏览器断言**（`scripts/ui-smoke.mjs`）：
  ①快照渲染成一行 `subagents: 2 running · 1 failed`，且该区块**不出现** `PI_` / `async-status-snapshot`
  （反向断言：泄漏即失败）；②`belowEditor` widget 的 y 坐标 ≥ composer 底边（实测 383 ≥ 377）；
  ③重试条折叠态**整块不含 `{` 或 `}`** 且显示模板文案；④点开 `详情` 后才出现 `Service is too busy…`
- **`RetryBanner` 从 `ChatInput` 抽出**（`components/RetryBanner.tsx`）：文案归 `lib/provider-error.ts`，
  渲染层不再拥有措辞；同时让它可被 `/smoke` 渲染，否则那条断言无处落地
- **`lib/extension-widget-placement.ts`**：把「above / below 分槽」抽成纯函数 `splitByPlacement()`，
  带 4 条单测（缺省算 above / 顺序保持 / 未知 placement 不丢弃 / 空输入）
- **反向对照已做**：故意让 `ExtensionBelowEditorBar` 返回 `null`（等价于 0.8.173 的"全塞一条"）后重跑，
  恰好只有那条断言变红（**52/53**），其余 52 条照常绿 —— 证明断言不是空转，也证明它**能**探测旧缺陷
- **`npm test` 759 → 763**；`smoke:ui` **53/53**（`--many 300` 时 **56/56**），均在隔离副本的生产构建上真跑
- **未覆盖（如实记录）**：`ChatWindow` 是否真的把 `ExtensionBelowEditorBar` 挂在 `<ChatInput>` 之后没有断言 ——
  那需要一个真实会话加上会写 widget 的扩展；`/smoke` 只能证明组件本身的语义

## v0.8.177 — 2026-11-03

四处静默失败收口：流断了会说、处理不了会说、重放缓冲不再吞内存、`!yes` 不再撑爆标签页（Wave 4/4）。

- **`destroy()` 会通知流了**：wrapper 的死亡（10 分钟闲置、项目信任变更、删除会话）与 SSE 传输的生命周期是
  独立的两件事 —— 路由的 heartbeat 属于流、不属于 wrapper。以前 wrapper 被销毁后，浏览器那条流继续对着一个
  **没人往里投递的 listener 列表**心跳：下一条 prompt 会新建 wrapper，于是回复**根本不流**，只在 reconcile 之后
  才出现，且**全程没有任何报错**。现在 `destroy()` 直接给 listeners 投递 `session_detached`（**不进重放缓冲**：
  后来的监听者不该重放一次已经发生的死亡）并清空 listeners/replay；events 路由收到即终结流，客户端重连
  拿到新 wrapper
- **解析失败 ≠ 处理失败**：`lib/sse-reader.ts` 的 `processLine` 用同一个空 `catch` 把两者一起吞了。现在只有
  `JSON.parse` 可以被当成传输噪声忽略，处理器抛错走 `onHandlerError` 节流上报（30 秒/会话）。
  丢一个 `message_end` 或 `bash_done` 的样子，就是「UI 随机忘了最后一条消息」
- **`tool_execution_update` 只发一行**：`partialResult` 是**累积快照**（bash 每 100ms 一份、最多 50KB/2000 行），
  原样转发让 wire 变成 O(n²)，还把这些快照留在 200 条重放缓冲里（≈10MB/wrapper）。客户端只用一行进度，
  于是投影成 `progress`（`getToolExecutionProgress()`）；`partialResult` 兜底保留给 raw/legacy 事件
- **`!cmd` 实时输出封顶 200 KB**：SDK 会截断持久化的 `bashExecution`（50KB），但实时路径原来没有上限 ——
  `!cat huge.log` 会把整段输出堆进 React state 并每 60ms 重渲染。新增 `lib/bash-live-buffer.ts`：
  保留**尾部** + 截断标记，单块超限就地裁切
- **`npm test` 750 → 759**：`lib/bash-live-buffer.test.mjs`（6 条：上限内不动 / 保留尾部并标记 /
  单块就地裁切 / 反复追加有界 / 空块 no-op / 零上限只留标记）、`lib/agent-event-wire.test.mjs`
  （一行 progress、1MB 快照投影后 ≤600 字节、无文本 → `null`）、`lib/agent-event-model.test.mjs`
  （`session_detached` → `reset` + `reconcile`，无 sid 时无副作用）
- **`test:api` 89 → 90**：27a 真开一条 SSE、再 DELETE 该会话，断言流**确实关闭**且 `session_detached` 到达。
  这条**能探测旧缺陷**（旧实现的流会一直心跳，读超时 → 失败），与 26a–26d 的"回归护栏"性质不同
- 门禁：`tsc`、lint（0 warning）、`npm test` **759/759**、`test:api` **90/90**（隔离副本 + `umask 022` 真跑）、
  `smoke:ui` 49（`--many 300` 52）断言未改

## v0.8.176 — 2026-11-03

模型故障不再糊用户一脸 JSON；顺手修掉 0.8.175 在 `022` umask 主机上的权限位缺陷（Wave 3 收尾）。

### provider 错误分类（`lib/provider-error.ts`）

- **病灶**：pi 把 HTTP 失败格式化成诊断串 `${status}: ${body}`（`pi-ai/utils/error-body.js`），SDK 原样通过
  `auto_retry_start.errorMessage` / `auto_retry_end.finalError` 传下来，Annovibe 直接贴进输入框：
  `Retrying (3/3)… — 503: {"message":"Service is too busy…","type":"service_unavailable_error"}`
- **分类而不是截断**：截断会丢掉唯一有用的信号（`503`、"too busy"）。12 类有序规则 → `{kind, retryable,
  message, actionHint, detail}`，**所有可见文案都是封闭模板**，原始字节只走 `humanizeProviderError()`
  （剥掉 `status:` 前缀、JSON 正文只取 `message` 字段、折叠成单行、500 字符上限）进 `detail`
- **排序规则（两条，都很容易写错）**：
  ①**显式 HTTP 状态优先于正文措辞** —— 503 的正文里写着 "service is too busy"，按措辞会归成 `overloaded`；
  ②但**额度耗尽 / 上下文溢出优先于状态** —— 额度耗尽同样回 429，按状态归成"限流，正在重试"会**永远循环**。
  所以这两类走 `PRE_STATUS_RULES`，其余信状态
- **策略边界写进文件头**：重试策略属于 SDK（`retry.js` 的 `isRetryableAssistantError()` 决定
  `agent-session.js` 是否重试），这里的 `retryable` **只是渲染提示** —— 任何人加客户端重试循环都会让两张表漂移
- **接入**：`auto_retry_start`（顺带把 `attempt`/`maxAttempts` 从未校验的 `as number` 改成有限数校验，
  不再出现 `Retrying (undefined/undefined)`）、`auto_retry_end`、`prompt_error`、以及
  `acceptCompletedMessage` 的 `stopReason === "error"` 分支
- **UI**：输入框上方的重试条改成「模板文案 + `· actionHint`」，原始报文收进 `详情` 折叠；
  消息流的错误块同样多出 hint 与折叠详情（`agentErrorHint` / `agentErrorDetail`）

### 0.8.175 的权限位缺陷（CI 抓到，本机看不到）

- `writeFileAtomicSync()` 原来用 `writeFileSync({ mode })` 设置权限 —— **这个参数会被 umask 掩掉**：
  `0664 & ~022 = 0644`。本机 umask 是 `002` 所以本地全绿，CI（umask `022`）单元测试与 `test:api` 26b 同时红
- 改为**先 `chmodSync(tempPath)` 再 rename**（`chmod` 不受 umask 影响），并加了显式设定 umask 的用例
  （`022` / `002` / `077` 三档），`test:api` 26b 也从"硬编码 664"改成"与删除前一致"
- **诚实记录**：0.8.175 已发布到 npm，其 CHANGELOG 里「保留原 mode」的说法在 `022` 主机上不成立

### 门禁

- `npm test` 734 → **750**：`lib/provider-error.test.mjs`（12 条：真实 503 / 状态优先 / 额度与上下文优先于状态 /
  传输类可重试与中断不可重试 / 未识别文案保持可读 / 任何可见文案都不含 `{`、`"type":`、`503:` / 详情折叠单行且
  500 字符上限）、`lib/agent-event-model.test.mjs`（真实 503 经 reducer 后 `error` 与 `retry.errorMessage`
  都不含负载；计数器非数字被强制）、`lib/session-reparent.test.mjs`（三档 umask + 私有写恒 0600）
- `test:api` 89 未变（26b 改为 umask 无关；在隔离副本里以 `umask 022` 真跑 89/89）
- **视觉验证**：隔离 worktree 生产构建 + Playwright 渲染**真实 `ChatInput`**，双视口 20/20 通过 ——
  折叠态整页无 `{`/`}`、无 `"type":`、无 `"message":`；展开后负载在 140px 内滚动框里；输入框仍可点；无 page error
- `smoke:ui` 49（`--many 300` 52）断言未改

## v0.8.175 — 2026-11-03

删会话不再撕裂兄弟会话文件：重挂子会话改成「有界扫描 + 跳过运行中 + 原子写」（债务 §19，Wave 3/4）。

- **旧实现的三个问题**：删除父会话时，为了把直接子会话的 `parentSession` 指回祖父，会
  `readFileSync` **整份**每个兄弟文件，再 `writeFileSync` **原地**重写 —— ①`open("w")` 先截断，
  崩在中间就留下**截断的会话文件**（侧栏把它显示成 orphaned）；②读与写之间落进来的 append 直接丢失；
  ③对**正在运行**的 child 也照写，等于和它抢同一个文件
- **新实现三步**（`lib/session-reparent.ts` + `lib/atomic-file.ts`）：
  ①**先廉价筛**——每个兄弟只读 64 KB 内的首行，只有 `parentSession` 真指向被删会话的才进候选；
  ②**跳过运行中**——`getRpcSession(childId)?.isBusy()` 的 child 一个字节都不动（父级指向会是 dangling，
  但那是显示元数据，远好过损坏数据）；
  ③**原子写**——新增 `writeFileAtomicSync()`（临时文件 + rename，`wx` 不覆盖、`flush: true`），
  并**保留被替换文件的 mode**；`writePrivateFileAtomicSync()` 改为它的 0600 特例，`models.json` /
  `auth.json` 的行为不变
- **只改首行，其余字节逐字保留**：`reparentSessionContent()` 把首行之后的全部内容原样接回去
  （包括没有末尾换行的情况），且不需要改就返回 `null`，调用方**根本不会写盘**
- **删根会话不再留悬空指针**：被删会话本身没有 `parentSession` 时，子会话的该键**消失**
  （以前会写成 `undefined` 再被 `JSON.stringify` 丢掉 —— 行为一样，但现在有断言钉住）
- **`npm test` 724 → 734**：`lib/session-reparent.test.mjs`（uuid 解析 / 路径归一化 / 只改首行 /
  根删除删键 / 无关兄弟返回 null / 畸形内容不重写 / 无末尾换行不补 / 有界读且半写首行返回 null /
  `writeFileAtomicSync` 保留 0664 且不留临时文件）
- **`test:api` 85 → 89**：26a（重挂到祖父）、26b（只改首行 + mode 仍为 664）、26c（非子会话的兄弟
  字节完全一致）、26d（删根会话后子会话没有 `parentSession` 键）。**诚实标注**：这四条是回归护栏，
  旧实现也能全绿 —— 旧实现的真正风险是崩溃窗口与并发抢写，黑盒 HTTP 观测不到，已在 §19 记下缺口
  （需要一个会挂住的 fixture provider 才能补 26e/26f）
- 门禁：`tsc`、lint（0 warning）、`npm test` **734/734**、`test:api` **89/89**（在隔离副本里真跑过，
  非「CI 应该会过」）、`smoke:ui` 49（`--many 300` 52）断言未改

## v0.8.174 — 2026-11-03

`setWidget` 里的机器载荷不再当文案渲染：跑 subagent 时 composer 上方不再吐一整段 JSON（债务 §17，Wave 2/4）。

- **病灶**：`setWidget` 是普通扩展的显示通道，但 RPC 宿主会被同一个调用喂**协议**。`pi-subagents` 在
  `ctx.mode === "rpc"` 时写 `setWidget("subagent-async", ["PI_SUBAGENT_ASYNC_JSON:{…}"])`，其同族的
  `subagent-inspect`（`PI_SUBAGENT_INSPECT_JSON:`）在文档里明确写着 hosts **must not render**。
  Annovibe 原来 `lines.join("\n")` 原样渲染，`placement` 也不看 —— 于是 1373 字符的 JSON 直接铺在
  `ChatInput` 之上
- **分类闸门**：新增 `lib/subagent-widget.ts`（零依赖、可 `npm test`）—— 前缀识别 `PI_*_JSON:`、
  `JSON.parse` **之前**拒收 >256 KB、`kind`/`version` 白名单、`runs≤20` / `children≤8` / `depth≤3`
  （取扩展自报 caps 与本地硬上限的**较小值**，伪造 caps 抬不高）、label/id/model/thinking 逐字段截断、
  state/kind 走封闭集合（未知 → `unknown`，永不猜）
- **渲染层拿不到原文**：`hooks/useExtensionUi.ts` 的**两个**入口（流式 `setWidget` 与 `applyFromState`）
  都只暴露 `classifyExtensionWidgets()` 的结果；`ExtensionStatusBar` 改成一行
  `subagents: 2 running · 1 failed` 的 chip（tone 分 active/error），点击打开 subagent 面板，并首次
  **尊重 `placement`**（`aboveEditor` / `belowEditor` 分两槽）；任何未知 `PI_*_JSON:` widget 直接丢弃
- **顺手让 lane 在运行中可见**：`lib/subagent-run.ts` 的 `mergeSnapshotRuns()` 把快照并进
  `extractSubagentRuns()` 的结果 —— 以前 workflows 的每条 lane 要等 `subagent` 工具返回（`toolResult`
  落盘）才出现。快照的 `state` 优先（文件那份滞后），快照没覆盖到的历史 run 保留；容器节点（workflow）
  不算一个 run，避免 `N running` 虚高。`SubagentRun.status` 增加 `queued`，面板 Active 区把
  queued/paused 一并算作未结束
- **视觉走查发现并修掉的两处（单测看不出来的）**：
  ① `placement` 只做对了一半 —— 两个槽都在 composer 上方那一条里，`belowEditor` 根本没落到输入框下面。
  拆出 `ExtensionBelowEditorBar`，由 `ChatWindow` 挂在 `<ChatInput>` **之后**；
  ② 快照独有 run 的 `label` 被丢弃，三条并发 lane 全显示成 `reviewer`，彼此无法区分 ——
  现在 `label` 进 `task`（transcript 有 task 时以 task 为准），行的 meta 也不再显示无意义的原始 `kind`（`step`）
- **实测**：把用户贴出的真实报文喂进分类器 —— `humanWidgets` 为空，chip 为
  `subagents: 2 running · 1 failed`；渲染字符数 **1373 → 33**
- **`npm test` 707 → 724**：`lib/subagent-widget.test.mjs`（真实报文解析 / 固定顺序摘要 / 全零为静默 /
  畸形与截断 JSON / 错误 kind / `version:2` / caps 裁剪 / `runs:[null,42]` 与 `children:"x"` / 深度裁到 3 层 /
  **任何返回字符串都不含 `PI_`** / 后到的快照覆盖先到的）、`lib/subagent-run.test.mjs`（快照补出运行中 lane /
  快照 failed 覆盖文件 running / 已被快照遗忘的历史 run 保留 / 九种 state 的映射 / unknown 不臆造状态 /
  无快照时返回新数组以保持 memo 语义）
- 门禁：`tsc`、lint（0 warning）、`npm test` **724/724**；`test:api` 85、`smoke:ui` 49（`--many 300` 52）
  断言未改，由 CI 的 `release-preflight` 跑
- **视觉验证**：隔离 worktree 建生产构建（不碰主实例 30141、不污染主 `.next`），Playwright 双视口 + 暗色主题
  截图，**25/25 断言通过**：AFTER 列无任何 `PI_` 字样、chip 实测 216×22、BEFORE 列确实是 1373 字符原始 JSON、
  `belowEditor` widget 实测在 composer 之下（top 280 > 216）、三条 lane 的 label 可见、无 page error
- 边界：只解析 snapshot `version: 1`；扩展升版本时按「丢弃」处理，**不会**回落到渲染原文

## v0.8.173 — 2026-11-03

一条坏消息不再白屏整个应用：流式装配不再留空洞，裁剪过的重放不再谎称「完整」（债务 §18，Wave 1/4）。

- **根因是稀疏数组**：`lib/streaming-message.ts` 的 `updateContentBlock` 用 `content[contentIndex] = next`
  赋值，index 跳号就留下空洞；`blocks.entries()` / `for (const block of content)` 对空洞产出 `undefined`，
  于是 `block.type` 抛 `Cannot read properties of undefined (reading 'type')`，最近的一层边界是
  `app/error.tsx` → 整页「页面出错了」，`reset()` 立刻二次抛出，只能刷新
- **跳号是协议允许发生的**：wire 是 delta-only（`projectClientEvent` 剥掉 `partial`，客户端没有快照可自愈），
  而 `planEventReplay()` 只在**带游标**的重连上判断 gap —— 首次挂载（刷新 / 切页面回来 / 点重试）没有游标，
  于是把已经从头裁剪过的 200 条环形缓冲整段重放且**不报 gap**。长回合（subagent 类）delta 数远超 200，
  重连必踩；刷新还可能用同一份被截断的缓冲**重建同一个空洞**，所以「重试没用、刷新也没用」
- **修法三层**：① reducer 用 `{type:"text", text:"", padding:true}` 占位块填满跳过的槽位
  （`lib/content-blocks.ts` 的 `isPaddingBlock()` 供渲染层与文本提取丢弃；`contentIndex > 128` 直接丢，
  不让伪造索引分配大数组）；② `planEventReplay` 在无游标且缓冲已裁剪时改报 `replayGap: true`，走既有
  `replay_gap → reload` 通路，并同时 `reset` 流式气泡（半截气泡不再被当成消息渲染）；
  ③ 九处 `message.content` 迭代点统一 `isContentBlock()` 守卫（`message-view-model` / `MessageView` /
  `ChatMinimap` / `SubagentPanel` / `turn-written-files`），服务端 `context-deferral` 一并加固，
  畸形 JSONL 也不再让 `GET /api/sessions/[id]` 抛出 `content.map is not a function`
- **`MessageErrorBoundary`（新）细到单条消息**：`MessageList` 的每一行与流式气泡各自成界，
  失败只降级成一行「此消息渲染失败 · 重试」，重试走 key 重挂（换新 hook state），不再牵动 shell
- **`AssistantBlockView` 补兜底**：未知 block 类型以前会 fallthrough 成一张 `toolCallId` 为 `undefined`
  的假工具卡片，现在渲染为空
- **`npm test` 691 → 707**：`lib/streaming-message.test.mjs`（跳号不产生空洞 / padding 被真实 delta 取代 /
  padding 不被文本 delta 追加 / 10⁶ 索引被拒 / 负数与小数索引被拒）、`lib/sse-replay.test.mjs`（无游标 +
  已裁剪 → gap；无游标 + 完整 → 不报）、`lib/message-view-model.test.mjs`（新：稀疏 / null / padding 不抛，
  thinking 时长不被占位块挤位）、`lib/content-blocks.test.mjs`（新）、`lib/agent-event-model.test.mjs`
  （`replay_gap` → `reset` + `reload`）
- 门禁：`tsc`、lint（0 warning）、`npm test` **707/707**；`test:api` 85、`smoke:ui` 49（`--many 300` 52）
  的断言未改，按脚本实际输出为准（浏览器门禁需生产构建，由 CI 的 `release-preflight` 跑）
- 未做（留在 §18 / 后续 Wave）：显式 `stream_reset` 事件、`rpc-manager` 的 `message_end` 注入路径统一过
  `normalizeMessageContent`

## v0.8.172 — 2026-11-02

`models.json` 有了并发栅栏：另一个标签页改过之后，你的保存不会再把它整份回滚（债务 §15，方案预留的最后一版）。

- **revision 用内容 sha256**（`lib/models-config-revision.ts`，取前 32 位 hex；文件不存在 → `""`）。刻意不用 mtime+size：写盘走「临时文件 + rename」的原子写，一次内容没变的重存也会换 mtime —— 那会把用户自己的保存变成假冲突
- **走 HTTP 头而不是 body 字段**：`GET /api/models-config` 响应带 `X-Models-Config-Revision`，`PUT` 读同名头。**不带这个头 = 无条件写**，老客户端 / 脚本 / curl 零影响；放 body 的话，「GET 响应原样 PUT 回去」会把版本号落进磁盘
- **冲突时磁盘一个字节都不动**：比对发生在读盘之后、合并与写盘之前，不匹配返回 `409` + `code: MODELS_CONFIG_CONFLICT`；客户端据此提示「配置已在别处被修改」并**重新载入最新配置**（不会用本地那份把别人的改动盖掉）
- **回读失败时 revision 置 `null`**：下一次保存不带版本头 = 无条件写，避免在网络抖动后制造假冲突
- **`test:api` 83 → 85**：`25a`（过期版本 → 409 + 字节不变 + code）、`25b`（当前版本与**无头**都能写，且内容不变时 revision 保持不变 —— 这条钉住「不用 mtime」的取舍）
- **`npm test` 687 → 691**：`lib/models-config-revision.test.mjs`（同字节同 hash / 一字节差异不同 hash / `null` 与 `undefined` → `""` / 空内容照常哈希 / 32 位小写 hex）
- **接受风险**：比对与 rename 之间仍有毫秒级 TOCTOU，不引入文件锁（真实写者只有第二个标签页、手改编辑器、第二个进程）
- 门禁：`tsc`、lint（0 warning）、`npm test` **691/691**、`node scripts/audit-prod.mjs` 通过、`test:api` **85/85**、`smoke:ui` **49/49**（`--many 300` **52/52**）

## v0.8.171 — 2026-11-02

改名不再丢 model 级认证头，内联 `apiKey` 终于能删；保存成功后编辑器采用磁盘回读当基线（债务 §11 + §12 + §14-7）。

三条**用户可感知的行为变化**：

- **改 model id 不再静默丢掉 model 级 headers**：model 级 `headers` 的值只在磁盘上按 id 存、从不回传浏览器，以前改个 id 保存一次就把认证头永久删掉。现在编辑器在改 id 的那一刻记下「新 id → 磁盘旧 id」（`modelIdFrom`，与 `apiKeyFrom` 同构），服务端按旧 id 取回原值（单跳、只在同 provider 内生效）
- **可以删除已保存的内联 `apiKey`**：provider 详情里「已保存的 key 不会回显」那一行多了「删除已保存的 key」（`window.confirm` 二次确认，文案说明 `auth.json` 的登录凭据不受影响）。`apiKey` 的语义是「空 = 沿用磁盘值」，所以删除走显式墓碑 `apiKeyRemoved`：落盘后**没有这个键**，不是 `""`；清空后占位符变成「保存后删除该 key」
- **保存成功后不再立刻变成「未保存的修改」**：保存后编辑器采用 `GET` 回读的配置作为新基线，而不是自己发出去的 payload。服务端 `sanitize` 会补齐 `cost` 四键、收敛 `input` 模态、滤掉空 id 行 —— 用 payload 当基线永远差一点点，于是保存完立刻 dirty、再点 Cancel 又要确认一次

其余：

- **`modelIdFrom` 与「header 墓碑」互通**：改 id 时把同名墓碑的 `modelId` 一起换成新 id（否则保存后墓碑指向不存在的 id 被丢弃，用户删掉的 header 会在新 id 上复活）；`blankSecretsForBaseline()` 增加第 5 个参数按别名找回基线行
- **新增 `lib/models-config-credential-draft.ts`**（零 import 的纯逻辑）：`parseModelIdAliases` / `modelIdAliasPayload` / `parseApiKeyRemovals` / `apiKeyRemovalPayload`，畸形输入一律忽略、绝不阻断保存；`apiKeyRemovalPayload` 会剔掉「Clear 之后又打了新 key」的条目（那是替换，不是删除）
- **测试**：`npm test` 672 → **687**（别名解析/过滤、单跳与跨 provider 隔离、别名 + 墓碑顺序、`apiKeyFrom` 先于 `apiKeyRemoved`、两个 UI 键被 `stripUiOnlyKeys` 摘掉、回读基线的派生布尔…）；`test:api` 82 → **83**（24a：写 header → GET 脱敏 → 改 id + 带别名 PUT → 磁盘上新 id 仍是原值）；`smoke:ui` 48 → **49**（「a saved config becomes the editor baseline」——反向验证过：不采用回读基线时该检查变红、弹一次 confirm）
- 门禁：`tsc`、lint（0 warning）、`npm test` **687/687**、`node scripts/audit-prod.mjs` 通过、`test:api` **83/83**、`smoke:ui` **49/49**（`--many 300` **52/52**）

## v0.8.170 — 2026-11-02

编辑器不再「打开即 dirty」，新建/改名 provider 在保存前就被拦住；deferred media 的块索引契约钉在 api 层；
`ModelsConfig` 的第一块表单基础件搬出（债务 §14 六条 + §3 + §1 首步）。

三条**用户可感知的行为变化**：

- **打开手写的 provider 不再变成「未保存的修改」**：`ProviderDetail` 挂载时补 `api: "openai-completions"` 的副作用已删除（Select 用 `provider.api ?? "openai-completions"` 显示默认值，pi 的 schema 全 Optional、合成时也有 fallback）。以前只要点开一个没写 `api` 的 provider，`stableJson(config)` 立刻偏离基线 → Cancel 必弹「放弃未保存的修改？」，embedded 回滚又让它永不收敛
- **「+ Add provider」不填内容就存不了**：`providerDraftErrors()`（照抄 pi `provider-composer` 的两条判据：`oauth` 必须带 `baseUrl`；整个 provider 空着则合成不出来）并入字段闸门，footer 显示原因并禁用 Save，`PUT` 同样 400。provider 重命名只允许 `[A-Za-z0-9._-]`（名字是 `models.json` 的键，也会进 `provider:model` 标识）
- **「探测模型」默认只勾选新增项**：`preselectDiscoveredModels()` 只勾目标 provider 里还没有的 id，footer 变成「N new / M selected · 将写入已有 provider「x」」——以前全勾会让计数与实际新增条数对不上

其余：

- **删除模型会连带删掉同名 `modelOverrides`**（确认框写明）；删到空时保留 `models: []`，与 `sanitizeModelsConfig` 的权威形状一致（形状不一致会多算一次 dirty）
- **`deleteProvider` / `addModel` 的 updater 恢复纯函数**：选中项从闭包 `config.providers` 算出，不再在 `setConfig(prev => …)` 里 `setSelection`
- **`test:api` 78 → 82**：23a–23c 钉住 deferred media —— `deferMedia=1` **保留块索引**、只剥 `data`（`deferred: true`）、`/media?kind=image&toolCallId=…&blockIndex=1` 取回原 base64，以及「不带 `deferMedia` 时 `data` 仍在」的反向对照
- **`smoke:ui` 47 → 48**：「a provider saved without an api field opens clean」（打开 → 连点两次 Cancel → 零 confirm）；反向验证过：把 effect 加回去会弹两次确认并让该检查变红
- **结构（§1 首步）**：新增 `components/ModelsConfigFields.tsx`（412 行），`ModelsConfig.tsx` 2645 → **2371**；`FlattenConfirmLabel` / `stableJson` / `inputStyle` 一并搬出（`inputStyle` 因为 `ModelOverridesSection` 还在用，导出），props 逐字未改、行为零变化
- **`lib/base-url.ts`**：`normalizeBaseUrl()` 抽成零 import 的纯函数（客户端组件不能 import `lib/model-discovery.ts`，它依赖 `node:net`，webpack 会以 `UnhandledSchemeError` 失败）；与服务端那份的一致性由 `lib/base-url.test.mjs` 钉住
- 门禁：`tsc`、lint（0 warning）、`npm test` **672/672**、`node scripts/audit-prod.mjs` 通过、`test:api` **82/82**、`smoke:ui` **48/48**（`--many 300` **51/51**）

## v0.8.169 — 2026-11-02

写盘闸门的第二批（债务 §10）：编辑器与脚本都无法再写出「pi 自己加载不了」的 `models.json`。

三条**用户可感知的行为变化**（发版前审核要求逐条写明）：

- **保存会收敛 `input` 模态**：`models[].input` 与 `modelOverrides.<id>.input` 里的 `pdf` / `audio` 在写盘时被收敛成 SDK 的 `["text","image"]`（过滤后为空则删键，回落到 schema 默认 `["text"]`）。编辑器的输入模态复选框本来就没有这两个值，用户无从察觉；而这类值今天已经让**整份** `models.json` 加载失败，收敛是修复不是损失
- **`+ model` 后不填 `id` 现在会阻塞保存**：`models[].id` 必填、非空、同 provider 内唯一。旧行为是保存时被 `sanitizeModelsConfig()` 静默丢弃那一行（回读后凭空消失，且 header 按 id 配对时还会串台）；现在 footer 显示首条字段路径 + `（共 N 处）` 并把 Save 置灰，服务端同一份规则返回 400
- **只填了部分价格时，保存后磁盘上会出现 `output` / `cacheRead` / `cacheWrite: 0`**：SDK 的 `ModelCostSchema` 四个 rate 全是必填的 `Type.Number()`，缺一个就整份文件作废 —— 只填「input 价格」曾经等于写出一份 pi 不认的文件。`cost.tiers[]` 同样逐条补齐（阈值算不出来的条目丢弃）

- **闸门顺序：`① body → ② 形状 → ③ 读盘 → ④ 字段 → merge → sanitize → 写盘`**（`app/api/models-config/route.ts`，注释里的编号就是这道管线）。字段闸门 `validateModelsConfigFields()`（`lib/models-config-validate.ts`，纯函数、零 import，编辑器 footer 与服务端共用同一份规则）跑在 `mergeModelsConfigSecrets()` **之前**、`sanitizeModelsConfig()` **之前**：sanitize 会静默丢弃空 id 的 model 行，校验放在它后面就只剩「你刚才那行不见了」。所以非法配置是**拒绝写盘**（磁盘字节不变），不是静默丢行
- **`400` + `code: "MODELS_CONFIG_INVALID"` + `fields[]` 字段路径**（`apiErrorResponse(..., expose: true)`，`summary` 是 `models.json 有 N 处字段不合法，未写盘`，单次响应最多 20 条 issue）。规则表逐条对照 SDK schema 并由单测钉住：`contextWindow` / `maxTokens` 必须是大于 0 的**整数**；`cost` 的四个 rate 与 `tiers[]` 的阈值必须非负；`promptCache.{short,long}` > 0；`inputLimits.*` 是 >= 1 的整数、`jpegQuality` 是 1..100；`models[].id` 与同 provider 内的重复 id
- **`cost` 的四 rate 完整性（写盘层收敛）**：`sanitizeModelCost()` 只补 `input` / `output` 的历史写法改成补全 `input` / `output` / `cacheRead` / `cacheWrite`，`tiers[]` 改为**逐条**清洗（只有 tiers 的组也算「有内容」，不再整组丢掉）；同时把 provider / model 的 `name` / `api` / `baseUrl` 空串删键（schema 是 `minLength: 1`，空串的语义就是「未设 / 继承」）
- **`modelOverrides` 的写盘缺口（审计补的两处）**：override 面板没有 `cost` / `input` 字段，编辑器造不出非法形状，但 `PUT` 脚本能。`ModelOverrideSchema.cost` 是 `Type.Partial(ModelCostSchema)` —— 顶层四个 rate **可以缺省**（「只覆盖 input 价格」是正常用法），而 `tiers[]` 的元素仍是完整的 `ModelCostTierSchema`（阈值 + 四个 rate 全必填）；`input[]` 必须是 `MODEL_INPUT_MODALITIES` 的枚举。于是 override 的 tiers 缺键 / input 非法值现在都 `400`，sanitize 对 override **只收敛不补全**（补默认 rate 会把「只覆盖 input 价格」变成「重定义整块价格」，丢半填 tier 则是在改用户写过的价格档位）
- **客户端：数字字段只有一个取值口径**：新增 `parseNumericField(raw, { min, integer })`（`lib/models-config-model.ts`，纯函数 + 3 条单测）—— 空 / 空白 / `NaN` / `Infinity` → `undefined`（= 继承），`integer` 取整数部分，低于 `min` **clamp 到 min**（不静默丢弃）。`NumInput` 增 `min` / `integer`（默认 `min: 0, integer: true`）并落到 DOM 的 `min` / `step`，6 个调用点（两组 `contextWindow`/`maxTokens`、`setCost` 与 cost 四框）不再各自 `parseInt` / `parseFloat`（旧代码让 `0`、负数、小数直接进 state）；footer 用同一份闸门的首条 issue 提示并禁用 Save，不做 per-field 就地红字
- **`INPUT_CAPABILITIES` 收窄到 `["text","image"]`**（`lib/models-config-model.ts`）并加一条**直接**断言它逐字等于 pi-ai 的 `MODEL_INPUT_MODALITIES` —— 原来只有 `toggleInputCapability` 的输出顺序用例在常量改回四值时**碰巧**变红
- **新增/扩充的单测（`npm test` 641 → 664）**：`lib/models-config-validate.test.mjs` 21 条（形状 8 + 数值/身份 8 + `modelOverrides` 4 + issue 上限 1）、`lib/models-config-sanitize.test.mjs` 13 条（新增 cost 四键、tiers-only 保留、空串删键、`input` 收敛、override 只收敛 `input`）、`lib/models-config-model.test.mjs` 18 条（`parseNumericField` 3 条 + `INPUT_CAPABILITIES` 对 SDK 枚举的直接断言）
- **`test:api` 72 → 78**：22c（`contextWindow: 0` → 400 + 字段路径 + 磁盘字节不变）、22d（同 provider 两行同 id → 400）、22e（正常往返：留空 `apiKey` 仍沿用磁盘值）、22f（只填 `cost.input` → 落盘四键齐全）、22g（`input: ["text","pdf"]` → 落盘没有 `pdf`）、22h（`modelOverrides` 半填 tier → 400 + 字段路径 + 字节不变，完整 override → 200 且原样落盘）。22c–22g 的 payload 由 GET 派生，失败时降级成「检查失败」而不是抛异常中断整段；22h 用固定 payload
- **已知副作用**：磁盘上本来就非法的手写配置会**暂时存不了**（footer 显示原因），直到用户改对为止 —— 这正是目的，回退方式是按提交回退（客户端提交单独 revert 即恢复「能存但存坏」）
- 门禁：`tsc`、lint（0 warning）、`npm test` **664/664**、`node scripts/audit-prod.mjs` 通过（1 条 minimatch 白名单，未扩大）、`test:api` **78/78**、`smoke:ui` **47/47**（`--many 300` **50/50**），后两者在 `/tmp` 生产构建副本内实跑

## v0.8.168 — 2026-11-02

`PUT /api/models-config` 新增形状护栏：`providers` 必须存在且是对象，否则 `400`（客户端错误不再走 500）。

- **`PUT /api/models-config` 的形状闸门（债务 §13）**：新增 `lib/models-config-validate.ts` 的 `validateModelsConfigShape()`（纯函数、零 import，编辑器 footer 与服务端共用同一份规则）—— body 必须是对象且 `providers` 是 plain object，否则 `400` + `code: "MODELS_CONFIG_SHAPE"`（`apiErrorResponse(..., expose: true)`，`fields` 给出出错路径）。校验位置在 `req.json()` 之后、读盘 / `mergeModelsConfigSecrets()` 之前，所以被拒绝的请求**磁盘字节完全不变**。原来只拒绝「body 不是对象」，`{}` 会被 `stripUiOnlyKeys()` 原样写盘 —— 一次请求就把用户的 models.json（连同凭据）清空
- **编辑器路径碰不到这条 400**：GET 恒返回 `providers` 对象（`redactModelsConfigSecrets` 对非对象按 `{}` 归位），客户端 `fetchModelsConfig()` 再兜一层 `providers: data.providers ?? {}`；能触发它的只有脚本 / 手写请求
- **新增 `lib/models-config-validate.test.mjs`（8 条纯逻辑单测）**：`{}` / `{providers: null}` / 数组 / `providers` 是字符串 / `providers` 缺省 / 正常 body 都有断言；`npm test` **633 → 641**
- **`test:api` 70 → 72**：新增 22a/22b —— `PUT {}` 与 `PUT {providers: null}` 都断言 `400` + `code: MODELS_CONFIG_SHAPE` 且**磁盘字节与请求前逐字节一致**（不只看状态码：写了一次等价的空文件同样是事故）；正常往返仍 `200`
- 门禁：`tsc`、lint（0 warning）、`npm test` **641/641**、`node scripts/audit-prod.mjs` 通过、`test:api` **72/72**（后两者在 `/tmp` 生产构建副本内实跑）

## v0.8.167 — 2026-11-02

会话 header 物化统一 + Host 白名单不再把绑定地址当成「显式配置」。

- **三处会话 header 物化统一（N3，债务 §8）**：新增 `lib/session-header-file.ts` 的 `materializeSessionHeader(sessionFile, header)`（递归建父目录 + 单行 JSONL + `flag: "wx"`，与 SDK `_persist()` 的 `openSync(path, "wx")` 一致），三处调用点全部改用它 —— `lib/rpc-manager.ts` 的 fork 空会话分支与 `openOrCreateSessionManager()`，以及 `app/api/agent/new/route.ts` 的 `parentSessionId` 分支（审稿时发现的第三处）。失败语义因此统一：文件已存在一律 `EEXIST`，去掉默认 `w` 的「已存在即截断」写法，也关掉 `existsSync` → 写 之间的 TOCTOU 窗口
- **新增 `lib/session-header-file.test.mjs`（3 条）**：钉住单行 JSONL + 结尾换行 + 父目录递归创建、二次调用抛 `EEXIST` 且第一次写入的内容一字不变、`parentSession` / `id` / `version` 原样落盘；`npm test` **630 → 633**
- **Host 白名单细化（ADR-0005 Amendment）**：`hasExplicitHostAllowList()` 改为通过 `isUnconditionallyAllowedHostname()` 判断，把**通配绑定地址 / IP 字面量 / loopback 名**排除在「显式白名单」之外 —— 这些值本来就被 `isApiRequestHostAllowed()` 无条件放行，算作操作者意图只会把默认值重新收紧。修掉 `annovibe -H 192.168.1.10`（反代 + 自定义域名 + 已设密码）又 403 的回归；`isApiRequestHostAllowed()` 的闸门本身**不变**（未列出的 `Host` 仍拒绝，含 `ANNOVIBE_ALLOWED_HOSTS` 里只有 LAN IP 的情形）。`lib/request-security.test.mjs` 补用例，`AGENTS.md` / `README.md` / ADR-0005 同步
- **`test:api` 68 → 70**：新增 18n/18o 钉住 `POST /api/agent/new` 带 `parentSessionId` 时的子会话 header 物化 —— 文件首行且**恰好一条** `type: "session"`、`id` 与返回的 sessionId / 文件名一致、`parentSession` 指回父文件，随后 `GET /api/sessions/<id>` 可读（`context.messages.length === 0`）并能被 `GET /api/sessions?cwd=` 列出（`parentSessionId` 指向父 fork）；反向验证：不物化 header 时该 id 会 404
- 门禁：`tsc`、lint（0 warning）、`npm test` **633/633**、`node scripts/audit-prod.mjs` 通过（1 条 minimatch 白名单，未扩大）、`test:api` **70/70**、`smoke:ui` **47/47**（`--many 300` **50/50**），后三者均在 `/tmp` 生产构建副本内实跑

## v0.8.166 — 2026-11-02

自定义域名开箱可用：Host 白名单只在「没有别的门」时才强制（ADR-0005）。

- **已设密码时自定义域名零配置可用**：新增 `hostAllowListRequired(state, explicitHostAllowList)`（`lib/auth-config.ts`），只在三种情况下要求 `Host` 命中白名单 —— `web-auth.json` 不可读（可能意味着密码没了，fail closed）、没有密码（文件缺失或 `enabled: false`）、或显式配置过域名。有密码时未列出的 `Host` 放行，请求停在 401，`proxy.ts` 为此把 Host 与 Origin **两道门拆开评估**（Origin 永不放宽，仍是 bearer/internal 通道的 CSRF 门）；旧的合并版 `isApiRequestAllowed()` 只为测试保留，生产路径不再调用
- **放行会留痕但不刷屏**：每个进程、每个未列出的 `Host` 只 warn 一次（上限 20 条，字段先 sanitize 再截断到 100 字符），随机 Host 扫描填不满日志
- **`X-Forwarded-Host` / `X-Forwarded-Proto` 始终参与同源推导**，不再需要 `ANNOVIBE_TRUST_PROXY_HEADERS` —— TLS 在代理终结的部署开箱可用（这两个头只喂「和 `Origin` 比一比的推导值」，能伪造它们的客户端本来就可以干脆不发 `Origin` / `Sec-Fetch-Site` 跳过整个比较）。该变量现在只管 `X-Forwarded-For`：TOTP 受信 IP（`lib/auth.ts`）与登录限速（`lib/auth-rate-limit.ts`），那里伪造的客户端 IP 才真能换到东西
- **新增 `hasExplicitHostAllowList()`**（`lib/request-security.ts`）：`-H host` / `ANNOVIBE_ALLOWED_HOSTS` / `ANNOVIBE_HOSTNAME` 一旦配置就恢复强制白名单，因此该改动只能放宽默认值、不会解开有人刻意收紧的设置；`--hostname 0.0.0.0` / `::` / `0:0:0:0:0:0:0:0` / `[::]` 视为**绑定地址**而非显式白名单（`bin/pi-web.js` 会把绑定地址塞进 `ANNOVIBE_HOSTNAME`）
- **安全边界没有放宽**：无密码模式（`web-auth.json` 缺失 / `enabled: false`）仍强制白名单，配置不可读仍 fail closed，Host 校验仍只读 `Host` 头（伪造的 `X-Forwarded-Host` 不能放行请求）。残留风险写进 ADR-0005「Accepted risks」：有密码时 rebound 页面可以渲染登录页、探知是否设了密码、发起密码猜测（全局 10 次/小时 + 30 分钟锁定），拿不到 cookie、读不到文件、跑不了 agent
- **测试 628 → 630**：`lib/auth-config.test.mjs` 新增 `hostAllowListRequired` 矩阵（有密码 / 无密码 / 配置损坏 / 显式配置四态）；`lib/request-security.test.mjs` 重写 Host/Origin 评估（转发头在 flag 关闭时也生效、`Host` 被代理改写时靠 `X-Forwarded-Host` 复原、跨源仍 403）并新增 `hasExplicitHostAllowList` 用例（含通配绑定地址）
- **`test:api` 62 → 68**：11a–11c（密码模式下陌生 Host → 401 / 带 cookie → 200 / 公开路径 → 200）、12b–12c（`X-Forwarded-Proto: https` + https `Origin` → 200 且无需 flag；缺转发头时仍 403）、16c–16d（显式 `ANNOVIBE_ALLOWED_HOSTS` 恢复 403，列出的域名 → 401）
- **文档**：新增 `docs/adr/0005-host-allow-list-auth-gated.md`（决策 / Accepted risks / 被否方案）；`AGENTS.md`「Host / Origin security」按「两种门不同强度」重写，`README.md` 的远程访问与 HTTPS 反代两节改为零配置描述；`docs/manual-verify-checklist.md` §F 第 14/19/20 行与 `docs/prompts/03-regression-verification.md` 的 curl 矩阵同步；门禁基线统一为 `npm test 630` / `test:api 68`
- **`docs/tech-debt.md` 新增 §11–§14**（同一轮 models / provider 增删审稿的后半部分）：改 model id 会静默丢掉 model 级 headers（缺 `apiKeyFrom` 的等价物）、provider 内联 `apiKey` 没有删除通道、`PUT /api/models-config` 既无并发栅栏也无形状护栏（`{}` 能把配置清成 `providers: {}`）、`ModelsConfig` 增删路径的局部杂质（挂载副作用改配置、updater 里 setState、index 当身份、新建 provider 零校验、Discover 导入会改到别人、删模型不清同名覆盖）
- 门禁：`tsc`、lint（0 warning）、`npm test` **630/630**、`test:api` **68/68**（在 `/tmp` 生产构建副本内实跑）；`smoke:ui` 本次未重跑（改动不涉及 UI）

## v0.8.165 — 2026-11-01

编辑器支持 `modelOverrides`（N1b）：SDK 的「深合并覆盖」机制终于有了 UI。

- **「模型覆盖（modelOverrides）」折叠区**（Settings › Models › provider）：列出每个 `modelId` 与它覆盖了哪些字段，支持新增（内联输入、空/重名禁用）、删除（二次确认）、展开编辑；字段用现有控件实现 —— API override / Reasoning（写显式 `false`）/ thinking level map / context window / max output tokens / request headers。**不提供** `cost` / `compat`（手改 JSON 更清楚）
- **前端 header 墓碑管线补 `kind: "modelOverride"`**（`lib/models-config-header-draft.ts`）：`HeaderRemoval` 增加 `kind` 与 `headerScopeOf()`；`addHeaderRemoval()` 按 `(provider, scope, modelId)` 三元组去重（同一个 id 可以同时存在于 `models[]` 与 `modelOverrides`，按 id 合并会串台）；`headerRemovalPayload()` 按 scope 取 headers、「用户手打回来了」的判断不再只看 `models[]`；`blankSecretsForBaseline()` 覆盖 `modelOverrides`（值清成 `""`、空结果删键、其它字段原样保留）。服务端**未改**（0.8.160 已支持）
- **防误写**：手写的 `"modelOverrides": "abc"` 不再被 `Object.entries` 拆成索引行（保存会把字符串改写成对象），现在只显示一条提示并拒绝编辑
- **测试 613 → 628**：新增 11 条纯逻辑单测（scope 推断、三态墓碑不串台、payload 丢弃已删 override 的墓碑、基线清空语义）+ **4 条跨模块往返测试**（编辑器 `headerRemovalPayload()` 直接喂给服务端 `mergeModelsConfigSecrets()`，断言「没改=沿用磁盘值 / 新值=覆盖 / 墓碑=删一个留其余 / 删整条=不复活」）——把原先只存在于临时 Playwright 探针里的保证固化进 CI
- **文档**：`docs/tech-debt.md` §1 记录 `ModelsConfig` 回到 2645 行（越过 2400 线）→ **明确不再为行数继续拆**；`docs/component-split-plan.md`、`docs/plans/2026-10-31-next-steps.md`（N1b 完成）、`NEXT-SESSION-HANDOFF.md`（版本漂移修正）同步
- 门禁：`tsc`、lint（0 warning）、`npm test` **628**、`test:api` **62/62**、`smoke:ui` **43/43**（`--many` **46/46**），后两者在 `/tmp` 生产构建副本内实跑

## v0.8.164 — 2026-10-31

编辑器左栏拆出（N1a）：纯搬迁，零行为变化。

- **新增 `components/ModelsConfigTree.tsx`（241 行）**：Settings › Models 的左栏导航树（OAuth 订阅 / API-key provider / 自定义 provider 及其 model 行 / `+ model` / `+ Add provider`）改成纯展示组件，props 显式列全（不再把整个 `config` 透传）；`ModelsConfig.tsx` 2569 → **2380** 行，状态与保存逻辑位置不变
- **`ProviderIcon` 并入 `components/ProviderIcons.tsx`**：注册表（31 个 provider id）与 `ProviderIcon` 组件从 `ModelsConfig.tsx` 搬出，避免 `ModelsConfig ↔ ModelsConfigTree` 循环依赖；同时把 25 个图标的 `displayName` 从 `ProviderIcon` 改成 `ProviderSvgIcon`，DevTools 里不再出现 26 个同名节点
- **凭据点映射改用 `Map`**：provider 名来自 models.json，`obj["__proto__"] = …` 会走原型 setter 而不是建 own key；`Map` 让树的「名字 → 凭据状态」查找不再依赖这个名字不可达的假设
- **文档**：`docs/tech-debt.md` §1 记录左栏树已抽出（剩余 `ChatInput` / `useAgentSession` 仍待触发）；`docs/component-split-plan.md` 与 `AGENTS.md` File Map 同步；`docs/plans/2026-10-31-next-steps.md` 标记 N1a 完成，并写明 **N1b 的前置**（前端 `HeaderRemoval` 还没有 `kind` 字段，发不出 `kind: "modelOverride"`）
- 门禁：`tsc`、lint（0 warning）、`npm test` **613**、`test:api` **62/62**、`smoke:ui` **43/43**（`--many` **46/46**）

## v0.8.163 — 2026-10-31

修复「空会话 fork 返回一个打不开的会话 id」的 latent bug（API-only）。

- **根因**：`case "fork"` 的空会话分支用 `SessionManager.create()` + `newSession()` 只**分配**了文件名，
  pi 的 `_persist()` 在会话还没有 user/assistant 消息时不会落盘；随后 `SessionManager.open(不存在的文件)`
  会内部重新 `newSession()`、**铸出一个与文件名不一致的新 id**，而路由把新 id 与旧路径一起缓存，
  `resolveSessionPath()` 的 `statSync` 校验失败 → `GET /api/sessions/<id>` 404
- **修法**：id 只取一次（`newManager.getSessionId()`），并把 `newManager.getHeader()`（就是 `newSession()`
  放进 `fileEntries[0]` 的同一个对象，`version` 由 SDK 给）按单行 JSONL 立即物化到会话文件
  （`flag: "wx"`、默认 `0o666&~umask`，与 SDK `_persist()` 的 `openSync(path,"wx")` 一致）。
  此后 `open()` 读到的就是同一个 id，文件立刻可读、可被侧栏列出。空会话 fork 的语义保持不变
  （首条消息之前分叉 = 空会话 + `parentSession`），**没有**改成返回 `cancelled`
- **`test:api` 60 → 62**：18k–18m 从「两种形态都接受」收紧为单一期望 —— 18k = 200 + 新 id；
  18l = `GET /api/sessions/<id>?includeState&limit=50` **200**、`context.messages.length === 0`、
  `totalMessages === 0`、文件名以 `<id>.jsonl` 结尾、文件**只有一行** header、`parentSession` 指回原文件；
  18m = `GET /api/sessions?cwd=` 能列出该会话（`messageCount === 0`、`parentSessionId` 正确）。
  反向验证：注释掉物化那一行后 18l/18m 变红（`view=404` / `found=false`），18k 仍绿
- 文档：`docs/tech-debt.md` §7 关闭（含回退说明：代码与 18k–18m 必须一起回退），门禁基线统一为
  `npm test 613` / `test:api 62` / `smoke:ui 43`（`--many` 46）
- 门禁：`tsc`、lint（0 warning）、`npm test` **613**、`test:api` **62/62**、`smoke:ui` **43/43**（`--many` **46/46**）

## v0.8.162 — 2026-10-31

给 pdf.js 的两条真实调用路径补浏览器断言，并据此把 `pdfjs-dist` 升到 6.x。

- **PDF 断言（`smoke:ui` 41 → 43，`--many` 44 → 46）**：`scripts/ui-fixture.sh` 生成一份**偏移现算**的确定性单页 PDF（626 B，无新依赖、幂等）；`smoke:ui` 新增
  - `PDF preview paints the canvas without a pdf error`：打开 PDF 浮窗 → 轮询画布像素直到出现墨迹 → 断言 `Page 1 / 1`、无 PDF 错误文案、**且没有 fake-worker 回退**（`pdf.js` 在 worker 解析失败时会降级到主线程，仍然能画，只靠墨迹抓不到）
  - `PDF attachment extracts text (getTextContent)`：通过 composer 的文档输入附上同一个 PDF → 断言附件 chip 显示 `· text`
  - 两条都做过**灵敏度探针**：分别把 `page.render` 改成空操作、把 `extractPdfText` 改成抛错，对应断言单独变红
- **`pdfjs-dist 5.7.284 → 6.4.299`**（major）：`legacy/build/*` 入口与 `getDocument` / `page.render({canvas,viewport})` / `getTextContent()` 签名均未变，**组件零改动**；`GHSA-HQ66-CQWQ-W95J`（恶意 PDF 执行 JS，high）清零。全量 `npm audit --include=dev` 从 **29 (0C/3H)** 降到 **28 (0C/2H)**，`audit-prod` 白名单不变
- **`smoke:ui` 的等待改成轮询**：PDF 画布不再用固定 1.5 s 睡眠（渲染慢时会假红，而且红法与「真的没画」一样），改为 `waitForFunction` 轮询墨迹；`expectedChecks` 保持严格相等（41→43 的漂移正是靠它被发现）
- **文档**：`docs/tech-debt.md` §4 记录升级前后与 6.x 评估、补**回退步骤**；`docs/manual-verify-checklist.md` §H 从「唯一回归手段」改成「自动化之外的人工补充」；各文档门禁数统一为 `npm test 613` / `test:api 60` / `smoke:ui 43`（`--many` 46）
- 门禁：`tsc`、lint（0 warning）、`npm test` **613**、`test:api` **60/60**、`smoke:ui` **43/43**（`--many` **46/46**）

## v0.8.161 — 2026-10-31

债务清单落地：浏览器冒烟补齐模型菜单新交互、`rpc-manager` 纯逻辑抽测、季度审计记录。

- **`smoke:ui` 33 → 41 条**（`--many 300` 时 36 → 44）：模型菜单搜索（>8 个模型时出现、无命中提示）、空态引导（「尚未配置模型」+「打开设置 › 模型」）、models.json headers 占位符（「已保存，留空保持不变」），以及新块自身的 pageerror 守卫。三条都用 `page.route` 在浏览器侧 mock，不改 fixture、不写盘、不触发任何模型/凭据；断言块独立 page，主 page 的「无请求循环」守卫不受影响
- **`rpc-manager` 纯逻辑抽测**（`npm test` 592 → 613）：`classifyCompactionError` → `lib/compaction-error.ts`、`planFork` → `lib/fork-plan.ts`、7 个命令的 busy 门闩 → `lib/agent-command-gate.ts`（`prompt`/`bash` 显式留在表外）；新增调用点守卫测试，删掉任意一行 `assertCommandIdle(type)` 会红
- **季度全量审计记录**：`docs/tech-debt.md` §4 记录 `env -u NODE_ENV npm audit --include=dev` 结果（29 项 = 0C/3H/18M/8L，去重 5 条 advisory）、`audit-prod` 白名单状态，并给出 `pdfjs-dist` 6.x 的评估与前置条件（`page.render` 与 `getTextContent` 都还没有浏览器断言）
- **文档基线校准**：`AGENTS.md` / primer / handoff / roadmap / tech-debt / README / session-scale / manual-verify 统一为 `npm test 613` / `test:api 60` / `smoke:ui 41`（`--many` 44）；`tech-debt.md` 关闭 §2（rpc-manager 抽测）、目录与编号修正；`AGENTS.md` File Map 补三个新模块
- **`smoke:ui` 的 `expectedChecks` 改为严格相等**：多跑一条也会失败，避免条数漂移只能靠人肉发现
- 门禁：`tsc`、lint（0 warning）、`npm test` **613**、`test:api` **60/60**、`smoke:ui` **41/41**（`--many` 44/44）

## v0.8.160 — 2026-10-31

全仓 review 建议的落地轮：端到端覆盖补洞、发布包依赖升级、文档基线校准。

- **`test:api` 39 → 60 条断言**：新增 fork 契约（连续两次 fork 的 `parentSession` 都指回原文件、原会话消息数不变、空会话 fork 分支）、in-session branch（`GET /context?leafId=` 两个叶子解析到不同消息）、file-tree symlink 逃生（delete / rename / **write** 三条都期望 403，且根外目标未被创建/删除）、`/api/apps` 越界 403、以及 `models.json` 的 `!cmd` 正负对照（磁盘来源会执行、请求体字面量**绝不**执行）
- **发布包依赖升级（只动 `package-lock.json`）**：`mermaid 11.15.0 → 11.17.2`、`dompurify 3.4.11 → 3.4.17`（critical 清零）、`js-yaml → 4.3.2`。这三个包是 `devDependencies`，但经 client component 打进 `.next` 并随包发布——`npm audit --omit=dev` 结构上看不见它们。全量 `--include=dev` 从 1 critical / 15 high 降到 **0 critical / 3 high**（剩余 `linkify-it` ×2、`pdfjs-dist` 需 major 6.x）
- **端到端验证**：生产构建副本内 `test:api` **60/60**、`smoke:ui` **33/33**（`--many` 36/36）、浏览器内 mermaid 真实渲染通过；`npm test` **592**
- **文档校准**：`AGENTS.md` / `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` / `docs/roadmap-0.9.md` 统一到 0.8.159 基线与真实门禁数（`npm audit` 不再声称 0）；`docs/roadmap-0.9.md` 顶部标 CLOSED；`README.md` 的审计描述改为 `scripts/audit-prod.mjs` 现状；primer 代码地图按 `wc -l` 重算
- **ADR-0003 纠错**：补上「顶层 `message` 被丢弃、toolcall delta 补 `{id, toolName}`」两条事实，并记录 pi 1.4 的 `message_update` 仍携带 `partial`
- **新增 `docs/tech-debt.md`**：每条带触发条件与验收——拆分 ModelsConfig/ChatInput/useAgentSession（trigger-based）、`rpc-manager` 纯逻辑抽测（`classifyCompactionError` / `planFork` / busy 门闩表）、ui-smoke 第二步、bundled devDependencies 审计盲点与季度复核、空会话 fork 的 id/落盘缺陷、models.dev 价格目录（明确不做）
- **新增 `docs/plans/2026-10-31-project-review-recommendations.md`**：原始 review 建议 + §8 审稿裁决（三个独立 reviewer 的结论、改判与修正后的执行顺序）
- 门禁：`tsc`、lint（0 warning）、`npm test` **592**、`test:api` **60/60**、`smoke:ui` **33/33**、`node scripts/audit-prod.mjs` 绿

## v0.8.159 — 2026-10-31

模型配置剩余缺口收尾：`modelOverrides` 的 header 删除、discovery 的凭据值解析，以及端到端验证。

- **`modelOverrides[].headers` 的删除通道**：`headersRemoved` 新增 `kind: "provider" | "model" | "modelOverride"`（缺省按有无 `modelId` 推断，向后兼容）；删除后 `headers` 为空即删键，`modelOverrides` 条目本身保留
- **discovery 解析 `$ENV_VAR` / `!shell-command`**：新增 `lib/model-config-value.ts`（整串 `$NAME` / `${NAME}`；`!cmd` 用固定 `/bin/sh -c`、5s 超时、64 KiB 输出上限、60s 结果缓存；命令与输出**永不记录**）。`discover` 路由只对**磁盘来源**的 `apiKey` / header 值解析，解析不出来就丢弃该条；用户在弹框里刚输入的 key 仍按字面量处理，不会因为写了 `!` 就执行命令
- **判定去重**：`components/ModelsConfig.tsx` 的 `hasNonEmptyHeaderValue` 并入 `isSecretConfigured`；`stripEmptyHeaderValues({})` 与旧内联实现一致（空对象也删除该键）
- **端到端验证（首次实跑）**：在 `/tmp` 副本（symlink `node_modules`，不碰开发工作区的 `.next`）里 `npm run build` 后，
  `npm run test:api` **39/39 PASS**（含 4 条 `?cwd=` 断言：允许目录 200、越界 400、不存在 400、两个 fixture cwd 的默认模型互不污染）、
  `npm run smoke:ui` **33/33 PASS**、`npm test` **592/592 PASS**
- 文档：`docs/plans/2026-10-30-model-ui-phase2.md` §6.5 回填本轮结果与仍未做的取舍（Aria 金标、价格目录、新交互的 smoke 断言）
- 门禁：`tsc`、lint（0 warning）、`npm test` **592**（+18）
## v0.8.158 — 2026-10-31

模型配置收尾：discovery 支持请求头、headers 编辑器、`?cwd=` 路由断言。

- **discovery 支持 `headers` 鉴权**：`buildDiscoveryHeaders()` 把 apiKey 转成 `Bearer`，用户配置的 header 大小写不敏感覆盖；`fetchModelsFromBaseUrl` / `enrichModelsWithRemoteMetadata` / `/api/show` 全部透传（Ollama 的 `content-type` 不再硬覆盖用户值）。非法头名与含 `\r\n\0` 的值直接丢弃，避免 undici 把明文值拼进异常日志
- **`discover` 凭据优先级**：显式输入的 key > 磁盘 `headers` > 磁盘 `apiKey`；输入新 key 时会剔除磁盘上的认证类 header（`authorization` / `x-api-key` / `api-key`），否则旧凭据会顶掉新值
- **models.json 的 headers 编辑器**：provider 级与 model 级各一个折叠区（`HeaderRowsEditor`），值写-only（留空 = 沿用磁盘值），删除整行走新的 `headersRemoved` 墓碑——服务端在合并之后才删，落盘时不带墓碑。修复此前的错误陈述「删除该行 = 不再发送」（实际是空操作）
- **headers 大小写语义**：合并改为大小写不敏感（`authorization` 与 `Authorization` 是同一个头），只改大小写的重命名不会再在磁盘上留下两个认证头
- **`test` 路由**：header-only provider（不配 apiKey）不再被提前判定为「没有 key」；model 级 `headers` 也会从磁盘回填；失败日志只记 `error.name`
- **`headersConfiguredProvider`**：provider 粒度的「已保存 header」布尔（旧字段 `headersConfigured` 保留并标 deprecated）
- **保存往返纯逻辑**：`blankedHeaders` / `blankSecretsForBaseline` / `stripEmptyHeaderValues` 抽到 `lib/models-config-header-draft.ts` 并补 14 条测试
- **`?cwd=` 路由断言**：`scripts/api-smoke.mjs` 新增 4 条（允许目录 200、越界 400、不存在 400、两个 fixture cwd 的默认模型互不污染）；`docs/manual-verify-checklist.md` 补 G1–G6
- 门禁：`tsc`、lint（0 warning）、`npm test` **574**（+34）、`node --check scripts/api-smoke.mjs`

## v0.8.157 — 2026-10-30

模型配置第二阶段：多项目隔离、凭据写-only、默认值与思考强度的会话记忆。

- **多项目模型目录**：`GET /api/models` 支持 `?cwd=`，按会话所在项目解析 `settings.json`（默认模型 / `enabledModels` / 项目信任），缓存键改为 `agentDir + "\0" + cwd`；`cwd` 必须通过 `isProjectCwdAllowed()`（realpath），否则 400 且文案不含路径。客户端只把 cwd 字符串放进依赖并加请求序号守卫，切会话时旧响应不会覆盖新目录
- **`enabledModels` 委托 pi**：`lib/model-scope.ts` 不再维护第二套 glob / 模糊实现，改为复用 SDK 的 `resolveModelScopeWithDiagnostics()`（通过只实现 `getAvailable()` 的最小 runtime 替身），歧义裸 id 会产生 warning 而不是静默选中
- **默认模型与思考强度记忆**：`set_model {persist:true}` 写入 settings.json（`flush()` 后失效模型缓存），`set_thinking_level {persist:true}` 写**按模型**的档位（不污染全局默认）；composer 菜单新增「设为新会话默认模型」「记住该模型的推理强度」两个动作。落盘失败以 422 + `MODEL_PERSIST_FAILED` 返回，不再误报成功
- **切模型留痕**：模型真的变化且会话已有消息时，追加一条 `custom_message`（`customType: "model-selection"`，`triggerTurn: false`），说明此前的 assistant 消息由哪个模型生成；effort 变化不写。`custom_message` 是 context-visible 类型，`entryIds` 对齐不受影响
- **凭据写-only**：`GET /api/models-config` 把 `apiKey` 与**所有 `headers` 值**（provider / `models[]` / `modelOverrides`）脱敏为 `""`，只回 `apiKeyConfigured` / `headersConfigured` 布尔表；`PUT` 对空值按名（headers 按 key）保留磁盘原值，重命名通过 `apiKeyFrom` 把凭据带到新名，三个 UI 专用键不落盘。`test` / `discover` 路由改为服务端从真实 models.json 补回凭据——修掉「脱敏打断测试连接」与「重命名丢 key」两个回归
- **models.json 损坏保护**：解析失败时 GET 返回空配置 + `configError`（编辑器顶部红色横幅），PUT 直接 500 拒绝覆盖（此前会把整份配置写成空）
- **provider 行摘要**：列表行显示凭据状态点与模型数，不展示在线状态
- **上下文用量面板**：顶栏百分比按钮可点开，显示窗口 / 已用 / 剩余，并对「系统提示 / 对话」给出字符数**估算**（明确标注估算，不与精确 usage 混用）
- **统一与收敛**：`lib/format-tokens.ts`（工具栏 / 菜单 / 面板共用）、`lib/model-menu-filter.ts`（搜索过滤，只匹配名称与 id）、`lib/models-types.ts`（模型条目三处重复声明收敛）、effort 三档提示（未知 / 明确不支持 / 已知，`["off"]` 视为不支持，与 SDK 实际一致）
- 文档：新增 `docs/plans/2026-10-30-model-ui-phase2.md`（含契约、计划勘误、审核结论、已知缺口）；`AGENTS.md` 补 cwd 作用域、凭据写-only、切换 notice 三条不变量
- 门禁：`tsc`、lint（0 warning）、`npm test` **540**（+50）

## v0.8.156 — 2026-10-30

模型选择与配置 UI 的系统性加固（依据四个 agent 产品的模型配置对比评审）。

- **思考等级单一来源**：新增 `lib/thinking-levels.ts`，补齐 pi 的 `max` 档；composer、models.json 编辑器、`/api/models` 的 compat 兜底、`enabledModels` 的 `:level` 后缀解析四处不再各自硬编码；测试直接解析 SDK 的 `defaults.js` 做双向断言，SDK 改档位会立即失败
- **模型目录故障可见**：`/api/models` 新增 `modelError`，compat 兜底用 `MODEL_CATALOG_UNAVAILABLE`、整体失败用 `MODEL_CATALOG_EMPTY` 且不再下发 `modelList`（避免用空数组覆盖已有列表）；composer 上方新增错误 / 告警两条 banner（`role="alert"` + 重试、`role="status"`）；带 `modelError` 的快照不写入 60s 缓存，`GET /api/models?refresh=1` 可穿透缓存——修掉「重试按钮空转」
- **切模型失败可操作**：新增 `lib/model-selection-error.ts`，`set_model` 的 `MODEL_NOT_FOUND` / `NO_MODEL_CREDENTIALS` 以 422 + `code` + 封闭文案返回，前端在 composer 就地展示并提供「去配置模型」；错误与运行期 `agentError` 分离，不再互相覆盖
- **模型菜单**：超过 8 个模型时出现搜索（只匹配名称与 id，不匹配 provider）、未配置模型时给出空态引导、搜索优先的焦点策略（打开即可用 ↑↓）、trigger 补 `aria-haspopup/expanded/controls`、移动端 sheet 补 `role="dialog"`、模型行显示上下文窗口（`200k` / `1M`）与 reasoning 徽标
- **models.json 编辑器**：GPT-5 默认值不再覆盖用户显式关闭的 reasoning（新增 `withModelIdDefaults` / `reasoningValueFor`）、`input` 改为 text/image/pdf/audio 四个复选框并保留未知模态、provider 重命名拒绝重名、删除与取消加确认（凭据说明改为「已保存的登录凭据不受影响」）、`PUT` 对非对象请求体返回 400（此前会把配置写空）
- **写盘归一化**：新增 `lib/models-config-sanitize.ts`，模型条目改白名单式（非字符串 id 丢弃）、cost 组半填补 0 / 负价丢弃 / 空组删除，`modelOverrides` 不动
- **文档**：`AGENTS.md` 修正 `session-reader` 的过时描述，补充缓存 / 档位 / 错误码三条不变量；新增 `docs/plans/2026-10-30-model-ui-config.md`（工作包、执行编排、审核结论、落地结果）
- 门禁：`tsc`、lint（0 warning）、`npm test` **490**（+14）

## v0.8.155 — 2026-10-30

修复旧 glibc 主机上 `next.config.ts` 无法加载导致服务端无法启动。

- **启动失败根因**：glibc < 2.29 的主机无法加载 `@next/swc-linux-x64-gnu`，Next 回退到 `@next/swc-wasm-nodejs`；WASM 版 SWC 忽略 `module: { type: "commonjs" }` 并输出 ESM，Next 用 `Module._compile` 以 ES module 执行该输出，`next.config.ts` 中的 `__dirname` 因此抛出 `ReferenceError: __dirname is not defined in ES module scope`
- **修复**：`next.config.ts` 改用 `import.meta.url` 定位 `package.json`（SWC 在 CJS 路径会将其改写为 `pathToFileURL(__filename)`），版本解析改为 env → `package.json` → `0.0.0` 且永不抛错；不再使用 `__dirname` / `__filename` / `process.cwd()`
- **回归测试**：新增 `lib/next-config-version.test.mjs`，用 Next 真实的两种加载路径（原生 SWC→CJS、原生 ESM）运行真实配置文件，并禁止配置文件在注释外出现 `__dirname` / `__filename` / `process.cwd()`
- **CI**：`release-preflight` 新增 `NEXT_TEST_WASM=1 next start` 步骤，强制走 WASM binding 验证配置可加载
- **文档**：`AGENTS.md` 记录 `next.config.ts` 必须与加载器无关（含 WASM SWC 这一分支）
- 门禁：`tsc`、lint（0 warning）、`npm test` **451**；`test:api` 与两套浏览器冒烟在发版工作区验证

## v0.8.154 — 2026-10-30

项目选择器与模型发现的边界记录与小加固（决策评审后的落地项）。

- **文档（文件边界）**：`docs/adr/0001` 新增 “Accepted risks”，明确 `GET`/`POST /api/projects/browse` 与 `POST /api/projects {create:true}` 是有意的「新根」入口（session 类、单段、已存在父目录、非递归、无内容），并修正此前「所有文件路由都走 `lib/file-access.ts`」的不准确表述；`AGENTS.md` 的 File access boundary 同步说明该例外与契约测试
- **文档（模型发现）**：`docs/adr/0004` 记录 provider base URL 的网络范围策略——保留 loopback / RFC1918 / CGNAT（100.64/10，Tailscale）/ ULA 供本地 Ollama、LM Studio、vLLM 使用，并明确否决连接期 IP 固定（Next patched `fetch` 无法可靠注入 undici dispatcher/lookup）
- **模型发现加固**：三处 outbound `fetch` 改为 `redirect: "manual"`，GET 仅跟随一次同主机（或 http→https 升级）重定向，POST `/api/show` 不跟随；新增 `discoveryAddressBlockReason()` 拒绝 link-local / 云元数据字面量（`169.254.0.0/16`、`fe80::/10`、`fd00:ec2::254`、`100.100.100.200`、`0.0.0.0`、`::` 及 IPv4-mapped 形式），`discover` 路由对此返回 400；有意不解析 DNS、不封禁私网
- **测试**：新增 `lib/model-discovery.test.mjs`（地址表、重定向规则、预算耗尽、`parseModelList`）；`scripts/api-smoke.mjs` 钉住项目选择器契约（未注册父目录建目录 200、重复 409、`a/b` 与 `..` 400、新目录可列出）、两个路由的 401 凭据断言，以及 discover 的 link-local / `file://` 400
- 门禁：`tsc`、lint（0 warning）、`npm test` **444**；`test:api` 与浏览器冒烟在发版工作区验证

## v0.8.153 — 2026-10-30

实时事件对齐、会话生命周期与信任边界加固。

- **custom 消息实时对齐**：pi 对 `role:"custom"` 的 `message_start`/`message_end` 不带 id，客户端曾把该行加入 `messages` 却不加入 `entryIds`，此后 Fork/Continue 全部错位；服务端改为按 `customType`+`content` 匹配 `custom_message` 条目并回填真实 id（匹配不到时绝不回退到 `synth:`），reducer 不再让非 assistant/toolResult 消息把 idle 翻成 running，缺 id 时改以文件 reload 为权威
- **分支切换竞态**：`loadContext` 增加单调请求序号与 sessionId 校验，快速连点两次分支时最后一次点击获胜，旧响应不再覆盖新分支
- **中断状态残留**：`handleAbort` 清理 `isCompacting` / `retryInfo` / 排队消息；SSE 断开后 `compaction_end` 不再可达，界面不会卡在「压缩中」
- **加载更早**：滚动抑制改为 500ms 定时清理，不再被无关渲染提前消费；窗口 offset 与 `hasMore` 改用文件条目数，`pending:` 占位不再让下一次翻页跳条；30s 强制同步后从 refs 重建窗口缓存，展开过的窗口不再丢失
- **渲染预算**：`ChatWindow` 的 `visibleMessages` / `subagentRuns` / `activeSubagentCount` 与 hook 的 `sessionStats` memo 化，40ms 流式 flush 期间不再每次全量遍历
- **删除会话**：运行中的会话返回 409 `SESSION_BUSY`（避免 unlink 后 pi 继续 append 产生无 header 的僵尸文件）；侧边栏改为检查响应，失败时保留条目并显示原因
- **项目信任**：`/api/plugins` 之前因 SDK 默认 `projectTrusted: true` 使项目级安装的信任检查形同虚设；现在传入真实信任状态，项目级安装额外校验文件访问根
- **会话恢复**：`resolveSessionPath` 缓存命中先校验文件仍存在；三个 agent 路由去掉 `?? process.cwd()` 兜底（缺失 cwd 返回 404），不再把 agent 落到安装目录或复活已删除的会话
- **登录**：TOTP / 恢复码失败计入限流；无 passwordHash 时拒绝签发与校验 temp token，不再用固定后缀当密钥
- **文件监听**：`subscribe()` 的 unsubscribe 幂等，重复调用不再删除其他客户端的 watcher
- **参数与转发**：`/api/sessions/[id]` 的非法 `limit`/`offset` 返回 400；`cwd` 不再二次 `decodeURIComponent`；`/api/apps` 代理不再转发 `cookie` / `authorization` / 内部 token
- **模型发现**：`discover` 仅接受 http(s)，响应体 2MB 上限 + 45s 总预算（仍允许回环地址，兼容本地 Ollama / LM Studio）
- 门禁：`tsc`、lint（0 warning）、`npm test` **439**；浏览器冒烟由 CI `release-preflight` 在 push 后验证

## v0.8.152 — 2026-10-30

文件树边界与 realpath 授权语义修复。

- **安全（realpath 语义）**：授权用的 `fs.realpathSync` 先按词法折叠 `..`，而 `open`/`lstat`/`unlink`/`rename` 按内核顺序逐段解析，`<root>/<link>/../x`（`link` 指向根外）在授权侧看着在根内、实际命中根外。新增 `lib/realpath.ts` 的 `realpathForSecurity()`（`realpathSync.native` + 去掉 Windows `\\?\` 前缀），`path-security` / `session-list-guard` / `skills-path-guard` / `external-app-guard` 全部改用它
- **文件树删除 / reveal**：改为对目录项本身授权与操作（`isFileEntryAllowed()` + `lib/file-tree-entry-ops.ts` 的 `lstat`/`unlink`），不解析最后一段；悬空链接与指向允许根外的链接都可删除、可 reveal，链接目标不受影响
- **文件树重命名**：改为 entry 授权 + `lstat` 冲突检查；悬空链接可作源，任何已占用的目标（含悬空链接）返回 409，不再静默覆盖；目录→自身子目录返回 400，目标父目录消失返回 409
- **写入**：项目根本身是符号链接时不再被 `mkdirNoFollow` 判成 `ELOOP`（新增 `canonicalizeAuthorizedWritePath()`，先 realpath 最近存在祖先，再做严格 no-follow 遍历）；含链接段的越界写入仍拒绝
- **搜索**：会话扫描上限差一——`scannedSessions` 改为在计入本文件之前捕获，第 200 个会话不再在第一个分块就停
- **`/smoke` 生产门禁**：`/smoke` 与 `/api/smoke/*` 仅在 `ANNOVIBE_ENABLE_SMOKE=1` 时可访问，否则 404；`app/smoke/layout.tsx` 用 `force-dynamic` + 服务端注入 repoRoot（`ANNOVIBE_SMOKE_REPO_ROOT ?? process.cwd()`），构建产物不再硬编码本机路径；两个 python 冒烟脚本遇 404 立即报错提示
- **项目 IM 设置页**：gateway token 显示「已生成 · <前缀>…」/「已生成」/「未生成」
- **文档**：README 与 AGENTS 补 `ANNOVIBE_TRUST_PROXY_HEADERS`（代理终结 TLS 时的同源判断）与 file-tree entry 语义；AGENTS File Map 补 `realpath.ts` / `file-tree-entry-ops.ts`
- 门禁：`tsc`、lint（0 warning）、`npm test` **434**、`npm audit`（prod）0；浏览器冒烟与 `npm run test:api` 由 CI `release-preflight` 在 push 后验证

## v0.8.151 — 2026-10-30

剩余缺陷修复（2026-10-30 工作包，Task 1–7）。

- **运行计时**：`prompt_admitted` 起表后 `agent_start` 不再把排队等待归零；`agent_settled` 与最终 `agent_end` 仍会清表
- **steer / follow-up**：乐观用户气泡同时写入 `pending:` entryId；命令失败时消息和 `entryIds` 一起回滚，不动 `windowMessageCountRef`
- **分支叶子 pin**：pin 写入会话缓存，同一会话重挂载或切换会话后从该会话缓存恢复；`followsFileTip` + null pin 继续跟随文件尖，`pending:` / `:extra:` 不作为 pin
- **搜索**：改为分块读取 JSONL，下一次 `read` 前检查时间预算；读一半的结果不写入 entries LRU，也不改文件；保留 20MB 字节上限与目录 `lstat` 守卫
- **Origin 校验**：`X-Forwarded-Host` / `X-Forwarded-Proto` 仅在 `ANNOVIBE_TRUST_PROXY_HEADERS` 为真时参与；Host 允许列表仍只看 `Host`
- **项目 IM**：浏览器 JSON 不再返回完整 gateway token，只返回 8 字符前缀和 `gatewayConfigured`；设置页仍显示前缀
- **目录创建**：`file-tree/write` 的父目录和 `file-tree/mkdir` 的目标统一走 `mkdirNoFollow`；最后一段或中间段是符号链接时返回 `ELOOP`，不会在允许根外建目录，也不会删除链接
- 门禁：`tsc`、lint（0 warning）、`npm test` **402**、`npm audit`（prod）0、生产构建、`npm run test:api` **26/26**、浏览器冒烟 **33/33**、`npm run pack:check`

## v0.8.150 — 2026-10-30

换支叶子在刷新后仍保留，悬空符号链接不能把写入带到允许根外。

- **会话内分支**：点选的叶子在聚焦对账和空闲刷新后仍是当前叶子；`GET /api/sessions/[id]?leafId=` 返回该叶子的尾窗；已有会话发送成功后才跟随新的文件尖。侧枝页面不写回文件尖的全文缓存
- **符号链接写入**：最后一段是符号链接（含悬空）时 `isNewPathWithinRoots` 拒绝；用户路径写入走 `O_NOFOLLOW`；`.annovibe-uploads` 若是符号链接则拒绝且不删除
- **SSE**：同一 TCP 块里的下一条事件读到上一条已经打上的状态补丁，结束后的 `message_end` 仍不会重新打开 spinner
- **Fork**：乐观用户气泡使用 `pending:` 占位 id，fork / navigate 不会把这个 id 发给服务端
- **搜索**：当前项目与全库使用同一个 20MB 上限；条目扫描中途检查时间预算；列目录不跟随越出会话根的符号链接
- **外部应用**：项目文件按 realpath 授权；子进程环境去掉内部 token 等凭证变量，保留 `PATH`
- **错误响应**：模型发现、模型测试、debug-models 和应用代理不再把运行时 / 文件系统错误原文返回给浏览器

## v0.8.149 — 2026-10-29

大会话尾窗 + review 剩余行为修复（W0–W9）。基于 v0.8.148 安全修复之上。

- **尾读分页**：`limit`/`offset` 走 JSONL 倒读骨架 + 页正文 `pread`；挂载 `includeState&limit=50`；客户端 `replace` / `keep-append`；`replaceFetchLimit` 超硬顶钳到 200（不再退回全量）
- **skeleton 缓存**：缓存前丢掉 `entry` 正文 + 字节预算；同路径只留一个 mtime 版本；15.5MB / 3000 条夹具 `retainedSkeletonBytes ≈ 1.06MB`（约 6.8%）
- **entryIds**：compaction 多投影用 `${id}:extra:N`；Fork/Continue 经 `realEntryId()`；窗口计数不含 pending 气泡
- **流式 markdown 前缀**：Streamdown `parseMarkdownIntoBlocks` 冻结前缀；引用定义（含 URL 另起一行）不拆
- **auth**：`enabled: true` 且无密码 hash → fail-closed（`invalid`）；public 登录/status 仍可达并提示配置错误
- **项目写边界**：skills install / IM project / plot-kernels / memory promote / apps start 统一校验允许根，outside → 403
- **Windows 盘根**：`canonicalizeCwd` 保留 `C:\` / UNC 根
- **`ws` 直接依赖** + pack allowlist
- **`/api/search` 扫描预算**（会话数 / 时间 / 大文件跳过 + `truncated`）
- **ChatWindow 计时**：`runStartedAt` 收进 `useAgentSession`，去掉每帧覆盖的 ref 包装
- **错误响应 / safeStringify / internal token**：events 与 auto-name 走 `apiErrorResponse`；JSON close 不再 O(n²) 回扫
- **侧栏 messageCount**：头 5KB 计数标 `~N msgs`；prepend 缓存同页 entryId 去重
- 门禁：`tsc`、lint（0 warning）、`npm test` **350**、`npm audit`（prod）0、`npm run bench:session-open`、生产构建、`npm run test:api` **26/26**、浏览器冒烟 **33/33**、`npm run pack:check`

## v0.8.148 — 2026-10-29

安全修复（review v2/v3 工作包 W1）。本次不包含 large-session 尾窗改动，该改动在后续版本单独发布。

- **修复 `/api/file-tree/reveal` 命令注入**：改用 `execFile` + 参数数组，路径不再拼接进 shell；新增 Darwin / Windows / Linux 平台映射，以及引号、`$()`、反引号等 shell 元字符单测
- **`web-auth.json` 损坏时 fail-closed**：`proxy` 与 `lib/auth` 共用 `readAuthConfigState()`；文件不可读、JSON 非法或语义错误时，受保护路由返回 503，`/api/auth/status` 返回 `authConfigError: true`，登录页提示修复配置；文件缺失仍保持现有 open-LAN 行为
- **SVG/HTML 同源文档沙箱**：`/api/files` 对 `image/svg+xml`、`text/html`、XHTML 响应加 `Content-Security-Policy: sandbox`；`raw=1` 额外加 `Content-Disposition: attachment`，`<img>` 内联预览不受影响
- **登录 redirect 白名单**：只允许站内相对路径，拒绝 `//`、绝对 URL、`javascript:` 和反斜杠绕过
- 门禁：`tsc`、lint（0 warning）、`npm test` **285**、`npm audit`（prod）0、生产构建、`npm run test:api` **26/26**、浏览器冒烟 **33/33**、`npm run pack:check`
- 手工验证：损坏 `web-auth.json` 后 `/api/sessions` 与 `/api/auth/login` 返回 503，`/api/auth/status` 返回 `{"authEnabled":true,"authConfigError":true}`，`/login` 仍可加载并显示错误提示

## v0.8.147 — 2026-10-29

大型会话（40MB+ / 5000+ entry）性能改造。对比调研见
`docs/plans/2026-10-28-large-session-cross-repo-review.md`，审核修复见
`docs/plans/2026-10-29-review-fixes.md`。

- **会话接口瘦身**：`GET /api/sessions/[id]` 返回投影树（root / 分叉点 / 叶子 + `compressedEntryIds`）；
  608 entry 的 51MB 会话响应 **106.9MB → 761KB**（实测）；`?treeView=full` 保留原始树用于排查
- **去掉重复解析**：session name 从已解析 entries 推导，缓存命中不再 `SessionManager.open()` 整个文件
  （51MB ≈ 323ms → 0）；`/context`、`/shadowed` 复用同一份 entries；实现早已被前端请求的 `?infoOnly=1`（749B）
- **修复深树崩溃**：5000+ entry 的线性会话 `JSON.stringify(tree)` 溢出，之前每个请求都走 `tryStringify` 回退；
  投影后树深为 2，回退路径基本退役
- **渲染隔离**：`MessageView` 白名单 `memo`（`toolResults` 按 `toolCallId` 比较）；reload 按 entryId 复用消息对象
  （顺带去掉每轮 `JSON.stringify` 全量比较）；列表行改稳定 key，`Load earlier` 不再全量重挂载；`ChatMinimap` 不再随每个 delta 重建
- **流式合并**：delta 40ms 合并后 dispatch（~100 次渲染/s → ≤25）；非 `message_update` 事件与
  `message_end`/`agent_settled` 先 flush，不会出现半截气泡（`lib/stream-delta-batcher.ts`）
- **长内容边界**：工具输出折叠只挂 10 行 / 8k 字符、展开 200k 分块、ANSI 上限；>100k 字符消息退化为纯文本
  （Copy 仍给全文）；折叠态图片路径扫描改为头/尾窗口
- 门禁：`tsc`、lint（0 warning）、`npm test` **260**、`npm audit`（prod）0、浏览器冒烟 **33/33**（生产构建）
- 手工验证（生产构建）：51MB 会话首屏 1.8s、0 pageerror；13MB/180 消息 fixture 的 `Load earlier`
  50→100→150 正常且无 duplicate key；130k 字符回复显示 “rendered as plain text”

## v0.8.146 — 2026-10-28

- **修复长会话“无意 fork”**：自动 fork 默认关闭；旧 `annovibe-settings.json` 里的 `forkEnabled: true`
  通过 `forkSettingsVersion` 一次性迁移为关闭，升级后不会继续自动创建子会话
- 新增 **Settings → Sessions**：
  - “Fork suggestion”（默认开，180k tokens）：只显示建议按钮，点击并确认后才创建；
  - “Auto-fork long sessions”（默认关，400k tokens / 20 条消息）：显式打开后才会自动 fork；
  - 两个阈值与最小消息数可改，保存后当前会话立即生效（AppShell 重新读取设置）
- 手动 fork 按钮 **“New session” → “Fork from here”**，并与“Fork 新会话”建议一样增加确认框，避免误触
- 新增 5 个设置单测（默认值、旧配置迁移、读写、clamp、类型回退）；`npm test` **200**
- 门禁：`tsc`、lint（0 warning）、`npm audit`（prod）0、API 26/26、UI 33/33、分页 36/36
- 手工验证：默认/旧配置均显示 auto-fork 关闭、suggestion 开启；Sessions 页保存后持久化；手动 fork 取消不产生会话、确认后正常创建；0 pageerror

## v0.8.145 — 2026-10-27

0.9 工作包 A–G（D 仅静态检查）。门禁：`tsc`、lint（0 warning）、`npm test` **195**、`npm audit` **0**、
`npm run test:api` **26/26**、浏览器冒烟 **33/33**、分页冒烟 **36/36**。

- **A — CI 守卫**：`release-preflight.yml` 增加 `lint` 与 `build-and-smoke`（生产构建 + `next start` +
  `ui-fixture.sh` + 冒烟）；`scripts/ui-smoke.py` 移植为 `scripts/ui-smoke.mjs`（`npm run smoke:ui`，
  28 项全部保留，`playwright` 进 devDependencies），CI 只需 Node 一个运行时。失败时上传截图
- **B — 文档收敛**：25 篇已完成/已废弃的设计稿 `git mv` 到 `docs/archive/`（内容不改，附 README 说明）；
  `AGENTS.md` 增加 Docs Index；primer/handoff 基线刷新；README 补技术栈、安全 ADR、audit 与 CI
- **C — API 集成测试**：`scripts/api-smoke.mjs`（`npm run test:api`）在 `mkdtemp` agent dir + 生产构建上
  断言 26 项：无 cookie / `Host: localhost` / `X-Forwarded-For` / 错误 bearer / internal token /
  Host 与跨站 Origin / skills 成员写边界 / 无密码模式 / Secure cookie / debug-models 缓存 / IM cwd 校验 / 会话分页。
  故意移除 `GATEWAY_PATHS` 中的 `/api/im/projects` 时，当时的 18 项脚本变成 17/18（已还原），CI 复用同一次构建
- **D — 扩展与子代理**：用 `deepseek-flash` 完成真实模型验证（临时 agent dir + 符号链接凭据）：
  `kernel_plot_run` 产出 PNG 并在上下文中保留/延迟正确；`retain`/`recall`/promote 落盘；
  `subagent` delegate 返回 `SLOWDONE`（9.0s，exit 0），UI Agents 面板显示 COMPLETED；四个会话页
  0 pageerror / 0 console error。goal 先验证并修复了 `session-meta` 同步，随后按用户决定整体移除。
  证据与 token 用量见 `docs/extension-verification.md`
- **移除**：goal mode（`lib/goal-mode-extension.ts`、`session-meta` 的 goal 字段、UI Goal 面板、
  `get_state.goal`）；`kernel_plot_render` 及 `POST /api/plot-kernels/save`、replay-token store、
  `ImagePreviewWithSave`（`@seqyuan/kernel-lite-core@0.2.1` 没有 render API，链路本来不可用），以及
  Kernels 设置页的 Save defaults（`saveFormat`/`saveDpi`/`saveWidth`/`saveHeight`）。
  `kernel_plot_run` / `inspect` / `stop` / `artifacts` 保留；历史 `render.v1` 条目按普通图片显示
- **F — 安全响应头**：`next.config.ts` 下发 nosniff / `Referrer-Policy: no-referrer` /
  `X-Frame-Options: SAMEORIGIN` / `Permissions-Policy`；CSP **lite**（`base-uri` / `object-src` /
  `frame-ancestors` / `form-action`），不上 `script-src`（widget 是 srcdoc iframe、会继承父 CSP）。
  登录 Cookie 仅在 `ANNOVIBE_HTTPS=1` 或 `x-forwarded-proto: https` 时带 `Secure`；
  `PATCH /api/im/project` 拒绝不存在的 cwd；`/api/debug-models` 加 60s 缓存 + in-flight 合并。
  冒烟新增 widget 渲染检查，确认 CSP 没有打断 srcdoc 内联脚本
- **E — 模块拆分**：`AppShell` 1283 → 867（`AppToolbar` 291 + `SessionTitleEditor` / `AutoTitleButton` /
  `TopBarSessionStats`）；标签状态抽到 `hooks/useWorkspaceTabs.ts` + `lib/workspace-tab-model.ts`
  （6 单测）；`ChatWindow` 1059 → 850（`MessageList` 310 + `SubagentFloatingPanel` 93）。行为不变，
  冒烟新增 4 项文件标签检查
- **G — 会话规模**：`GET /api/sessions` 支持 `limit`/`offset`，返回 `total`/`hasMore`；**不带 `limit`
  仍返回全量**（旧调用兼容）。分页切片作用在缓存的完整快照上，缓存仍是一 cwd 一条。侧栏每项目加载
  50 条 + 「Load more」。新增 `ui-fixture.sh --many N` 与 `npm run bench:sessions`；
  1000 会话 / 5 cwd 实测冷启动 **760 ms**、热态 p95 **24 ms**（记录于 `docs/session-scale.md`）
- **修复**：`/api/agent/new` 写在文件头部的 `session_info` 在文件超过 8 KB 尾部窗口后丢失，侧栏显示
  「(no messages)」——现在尾部没有名字时回退扫描头部；小于 5 KB 的文件不再多读一次尾部
- 评审修复：分页后工作区记忆恢复不再只看当前页（按 id 回查）；投影缓存升到 **v3**，让旧的空会话名
  重新扫描；session-list 分页加入 4 项集成断言；冒烟脚本校验实际检查数（防静默跳过）；IM cwd 先
  canonicalize；`getClearCookieHeader` 支持 `Secure`；`/api/debug-models` 加 `no-store`；文档数字与文件地图对齐
- 其他：`package.json` 新增 `smoke:ui` / `test:api` / `bench:sessions`；CI 分页冒烟使用独立 agent dir
  与端口，避免继承第一次冒烟的运行状态

## v0.8.144 — 2026-10-26

- **事件处理改为纯 reducer**：`handleAgentEvent` 从约 300 行 switch 变成约 60 行分发器；状态推导集中到 `lib/agent-event-model.ts`（`reduceAgentEvent` → `{ patch, streamAction, effects }`），副作用变成数据（completion-sync / refresh-runtime / reload / clear-stream / reconcile / delegate-extension · bash / completed-message），由 hook 执行。`useAgentSession` 1932 → 1826 行
- reducer 保住两条既有不变量：客户端认为空闲时收到 `message_update` 要重新标记 running（否则丢回复尾巴）；运行结束后到达的陈旧 `message_end` 不得重新打开 spinner
- 新增 **22 个事件序列单测**（delta/snapshot、agent_end willRetry、agent_settled 幂等、工具 start/update/end、prompt_error、queue、auto retry、compaction、delegate、无 sessionId 不出 reload）
- 修复最后一处测试抖动：token 篡改用例把签名末位无条件改成 `0`，若原本就是 `0` 则样本仍合法（约 1/10 概率失败）；改为翻转该位，单测连跑 20 次稳定
- 真实模型验证成功路径（deepseek-flash）：流式渲染、`message_end` 权威追加不重复、`entryIds` 对齐、`agent_end` 收敛不停轮询
- `tsc`、lint（0 warning）、`npm test` 189 通过、UI smoke 28/28、`npm audit` 0

## v0.8.143 — 2026-10-25

- 拆分继续（全部经真实浏览器验证）：
  - `components/ComposerOverflowMenu.tsx` — 移动端「更多」菜单（ChatInput 2190 → 2143）
  - `components/SidebarProjectSwitcher.tsx` — 项目切换器 + pin 按钮（SessionSidebar 1576 → 1377）
  - `hooks/useAgentStream.ts` — SSE 连接生命周期（connect/replay/disconnect/isActive + 重连记账）；回调走 ref，返回函数身份稳定（避免 0.8.141 那类 effect 循环）
- `scripts/ui-fixture.sh` 入库：一条命令重建浏览器夹具（两个假 provider + 两个项目）
- `scripts/ui-smoke.py` 扩到 **28 项检查**：新增项目下拉、prompt 路径确实建立 agent SSE 连接、失败 prompt 不产生页面错误
- `tsc`、lint（0 warning）、`npm test` 167 通过、`npm audit` 0

## v0.8.142 — 2026-10-25

- **修复 0.8.141 引入的严重回归**：从侧栏选择会话会无限重跑会话 effect——4 秒内 3600+ 次 `get_tools`/`get_commands`，界面永久停在「Loading session...」。原因：`useBashLive` 抽离时把内联的 `onRunningChange` 传进了 hook 的 `useCallback`，`beginBash` 每次渲染都变身份，而它被列在会话 effect 的依赖里。现在回调存 ref，返回的函数身份稳定（浏览器实测：整轮 39 次 API 调用）
- `xlsx@0.18.5` → `@e965/xlsx@0.20.3`（SheetJS 0.20.3 重发布，修掉 CVE-2023-30533 / CVE-2024-22363；API 不变，仍支持 xls）
- 巨型模块拆分继续：ChatInput → `components/ComposerModelMenu.tsx`（2421 → 2190）；SessionSidebar → `components/SessionTreeItem.tsx` + `lib/session-sidebar-model.ts`（1897 → 1576，9 单测）；ModelsConfig 纯逻辑 → `lib/models-config-model.ts`（8 单测）
- 顺带修复：父子会话互相指向（`x → y → x`）时整棵树从侧栏消失；shell 模式的 flush 定时器随 hook 卸载清理
- 新增 `scripts/ui-smoke.py`（Playwright + 生产构建，23 项检查，含无限请求循环与 shell 模式两个回归守卫），并在 AGENTS.md 记录「hook 回调必须身份稳定」这条陷阱
- 验证：`tsc`、lint（0 warning）、`npm test` 167 通过、UI smoke 23/23、`npm audit` 0

## v0.8.141 — 2026-10-25

- 继续拆分巨型模块：`bashLive` / `bashRunning` / 60ms flush 从 `hooks/useAgentSession.ts` 抽到 `hooks/useBashLive.ts`（`handleEvent` + `begin`/`finish`/`isRunning`）；主 hook 累计 2116 → 1993 行（连同 `useExtensionUi`）
- 顺带修掉 `bash_done` 后 live buffer 与 reload 之间的定时器悬挂：flush 定时器现在随 hook 卸载清理
- `docs/component-split-plan.md` 更新已完成项与后续 4 步（ChatInput 模型菜单 → SessionSidebar → ModelsConfig → useAgentStream），并注明后续步骤需要浏览器验证
- `tsc`、lint（0 warning）、`npm test`（150）通过；`POST {type:"bash"}` 实测 start → 4 chunk → done，`bashExecution` 正确落盘

## v0.8.140 — 2026-10-25

- **pi SDK 0.84.2 → 1.4.0**（真实模型回归通过）：`npm audit` 从 3 high 降到 **0 vulnerabilities**。`PromptDisposition` / `steer|followUp` 返回值、`agent.state.systemPrompt` 变只读、`Theme()` 的 token fallback 校验均已适配；system prompt 改由 `before_agent_start` 注入（`lib/system-prompt-extension.ts`）
- **修复 `set_tools` 后工具段不更新**（既有缺陷，0.84.2 上同样复现）：prompt 现在每轮用 pi 当轮渲染结果组合，并在 handler 内先对齐 `systemPromptOptions.selectedTools`；会话创建不再传窄工具白名单，改为创建后用 `setActiveToolsByName` 收窄。修复前模型会在开启工具后回答「我无法读取文件」或把 DeepSeek 原生 `DSML` 调用当普通文本输出
- **修复 compact 错误被过度脱敏**（0.8.139 引入）：`CompactionError` 重新以 409 + `code` 返回，用户能看到「会话太短」这类领域信息
- `overrides` 固定 4 个传递依赖（undici 8.12.3 / zod 4.6.7 / source-map-js 1.2.2 / baseline-browser-mapping 2.11.32），全部为同 major 的 patch/minor，已用真实 prompt + 工具调用验证
- 真实模型回归覆盖：流式文本、工具调用与执行、工具中途开关、abort、steer、follow-up、compact 分类、fork（`docs/pi-1.4-upgrade-notes.md`）
- `tsc`、lint（0 warning）、`npm test`（150）通过

## v0.8.139 — 2026-10-25

- **API 错误不再回显原始异常**：新增 `lib/api-error.ts` / `lib/api-error-message.ts`，5xx 一律返回与状态码对应的通用文案，真实信息（含绝对路径、errno）只写服务端日志（`[api] POST /api/file-tree/write failed (403): EACCES …`）；只有内核/npm/provider 这类用户必须看到的领域错误用 `expose: true` 透出。迁移 40 个路由的 60 处调用点
- **仓库治理**：删除 `bun.lock`（CI 与文档都以 `package-lock.json` 为唯一 lockfile）；删除 `npm run release` 脚本（它会本地 `next build` + `npm publish`，绕过 tag/版本校验，发布只走 tag 触发的 GitHub Actions）
- **模块拆分（第一步）**：扩展 UI bridge 从 `hooks/useAgentSession.ts` 抽到 `hooks/useExtensionUi.ts`（statuses/widgets/dialogs/notices + `handleEvent`/`applyFromState`/`respond`），主 hook 从 2116 行降到 2036 行；顺带修掉 notice 定时器在切会话后仍写 state 的泄漏。后续拆分顺序见 `docs/component-split-plan.md`
- 新增 `lib/api-error-message.test.mjs`、`lib/safe-session-id.test.mjs` 等用例，`npm test` 150 通过；`tsc`、lint（0 warning）通过
- 说明：pi SDK 1.4.0 升级（消除最后 4 个 high 传递依赖）在分支 `feat/pi-1.4-upgrade`，编译与无模型路径已验证，仍需真实模型对话回归后再合并，见 `docs/pi-1.4-upgrade-notes.md`

## v0.8.138 — 2026-10-25

- **安全：关闭 API 认证绕过链**。`proxy.ts` 原本把 `Host`/`X-Forwarded-For` 为 localhost 的请求当作「本机 sidecar」而跳过密码认证。远程客户端只要发送 `Host: localhost` 就能读取 IM gateway token、改写项目 IM 配置与 bot secret、用配对码把自己加入白名单，然后让 agent 在项目内执行（已在 LAN 绑定 + 已设密码的实例上复现）。
- 新增 `lib/api-auth.ts`：`classifyApiPath()` 是唯一的路由凭据表（public / internal / gateway / memory / session，未知路径 fail-closed），`proxy.ts` 只做分支；不再由任何请求头推导信任（ADR-0004）
- 删除 `GET /api/im/gateway-token`：gateway 与服务端本来就每请求读 `~/.pi/agent/im/gateway.json`（0600），无需 HTTP 引导；`verifyGatewayToken()` 去掉 localhost 回退并改为 timing-safe，未配置 token 即拒绝
- `PATCH /api/skills` 增加成员白名单校验（`lib/skills-path-guard.ts`）：只允许改写 loader 为同一 cwd 返回的 SKILL.md，修掉任意文件写
- `GET /api/internal/runtime` 在开启密码后可访问（此前恒 401，CLI 状态/自动重启静默失效）；`/api/debug-models` 移出 public 列表
- 凭据卫生：`web-auth.json` / `im-secrets` / `im/gateway.json` 改为 0600 原子写；session token 增加 30 天服务端过期与时钟偏移校验；删除签名密钥的默认兜底值；TOTP `requireMode=untrusted` 在无法获取客户端 IP 时改为「要求验证码」并在 UI 提示；移除永远不可达的 `check-recovery` 分支
- IM gateway：改为读取 `PI_CODING_AGENT_DIR`（此前只读 `PI_AGENT_DIR`，数据目录搬迁后 IM 永久 401）；新增单实例锁；退出时不再清空 gateway token
- 依赖：`next` / `eslint-config-next` 16.2.1 → 16.4.3（修复影响 proxy 鉴权的 middleware bypass 等公告；`npm audit` critical 1 → 0）
- 新增 `app/error.tsx`、`app/global-error.tsx` 错误边界；`/api/file-watch` SSE 改用 `JSON.stringify` 输出 cwd；session meta 写入前校验 sessionId
- `.annovibe/`、`.annodex/` 纳入 .gitignore 并解除跟踪（这些运行时文件含 botId 与配对码）
- `tsc`、lint、`npm test`（145 tests）通过；方案与两轮审核记录见 `docs/plans/2026-10-25-api-auth-hardening.md`

## v0.8.137 — 2026-10-24

- 移除 Workbench UI：删除 Workbench 右侧 tab、启动器、运行时弹窗、状态条、侧栏新建入口与会话徽标；新建会话直接创建 Agent Chat
- 清理 Workbench 后端：删除 `kernel-state`、`workbench-review`、`workbench-artifact` 三个 API 与 `workbench-artifacts` / `workbench-notes` / `workbench-review` / `workbench-prompts` 四个 lib；`kernel_plot_*` 工具链与暖内核保持不变
- 统一 Kernel 语义：Settings 的 `workbench-runtime` tab 更名为 `kernels`，模型提示块改为 `<kernel-guidelines>` / `<kernel-state>`（仍会清理旧 workbench 提示），工具 label 与设置文案去掉 Workbench
- 兼容旧会话：保留 `sessionKind: "workbench"` 与 `PRESET_WORKBENCH` 的读取逻辑，历史 Workbench 会话可按普通 chat 打开且内核工具不丢失
- `tsc`、lint、`npm test`（118 tests）通过

## v0.8.136 — 2026-10-23

- 升级 pi SDK 0.80.2 → 0.84.2（pi-agent-core / pi-ai / pi-coding-agent）：模型与认证层迁移到 `ModelRuntime`，模型列表、provider 列表、API key 保存/删除、OAuth 登录/登出统一走新运行时；会话启动使用 `resolveModelScopeWithDiagnostics()` + `scopedModels`
- 会话上下文改用 SDK `buildContextEntries()` 生成 `messages` 与 `entryIds`，custom_message、branch_summary、compaction 与 Fork/Continue 的 entry 映射不再错位；接入 `agent_settled`，重试/压缩/follow-up 全部结束后界面才收敛
- 修复新会话在项目信任、插件变更或空闲回收后重启时丢失 cwd / session id 的问题：启动时持久化 session header，首次持久化不再触发 EEXIST
- Skills 设置页新增上游更新检查与一键更新：新增 `/api/skills/check`、`/api/skills/update` 与 `lib/skill-lock.ts` / `lib/skill-updates.ts`，`/api/skills` 返回安装来源与版本信息；检查由用户显式触发，不会在打开页面时自动联网
- 新增 16 个 Skills lock/update 单测；`tsc`、lint、`npm test`（118 tests）通过

## v0.8.135 — 2026-08-26

- 继续对齐 dsh 视觉：新会话未选模型时显示「Select model」而非伪装列表第一项，模型选中后 chip 显示「模型名 · 推理档位」，未选模型时隐藏推理强度入口；模型/推理强度菜单改为 dsh 风格两级菜单（240px 宽、12px 圆角、紧凑行高、右侧勾选）；空会话提示、Settings > Models 配置树与 detail 区域、输入框与按钮对齐 dsh 风格
- 修复流式回复中途停止显示、点击左侧 session 刷新后才出现剩余内容的问题：agent_end 改到下一 macrotask 转发，为最终 message_end 的持久化与补 entry id 让路；收到 agent_end 后不再立即断开 SSE，晚到的最终消息仍可幂等追加；结束后按 0 / 0.5s / 2s / 5s 串行核对持久化 session，底层漏发事件时界面也会自动收敛
- npm run lint 清零（0 error / 0 warning）：Mermaid 随机 id 改用 useId、补齐 hook 依赖、对 bin/*.js 局部放行 CommonJS 规则、清理无用变量与 suppression

## v0.8.134 — 2026-08-19

- 模型选择与推理强度合并为 dsh 风格的两级选择器（重做 v0.8.132 的拆分）：单一 chip 同时显示「模型名 · 推理档位」，点开先进入根面板（模型 / 推理强度 两个钻取项），再进入对应列表
- 模型列表按 provider 分组并吸顶显示组标题，选项为名称 + 能力标签（如 image · pdf）两行布局，选中标记改为右侧对勾；推理档位列表同样为名称 + 描述两行 + 右侧对勾
- 菜单支持方向键移动焦点、Esc 逐级返回；移动端 sheet 同步支持两级钻取，overflow 菜单的 Thinking 卡片直接打开推理档位页

## v0.8.133 — 2026-08-19

- 修复 npm 发布失败：`scripts/check-npm-pack.mjs` 的运行时依赖允许列表缺少 `@earendil-works/pi-agent-core`（v0.8.131 会话自动命名新增依赖），导致 `prepublishOnly` 校验拒绝发布，v0.8.131/v0.8.132 均未推到 npm

## v0.8.132 — 2026-08-19

- 恢复输入框下方独立的推理强度选择器：模型按钮只负责模型选择，旁边单独显示当前推理档位（Default/off/high/max 等），点击直接切换，不再藏在模型菜单二级页中
- 推理选择器只依赖会话可调能力显示，不再因 `availableThinkingLevels` 暂未加载或模型元数据缺失而整个消失；具体档位仍按当前模型的 `thinkingLevels` / `thinkingLevelMap` 过滤和映射，移动端同步加入独立 Thinking 入口

## v0.8.131 — 2026-08-19

- chat 会话自动命名（移植自 pi-web）：顶栏新增 Auto title 按钮，用当前会话同款模型生成标题（shadow agent 运行，工具全部禁用，90s 超时，生成/成功/失败三态反馈）；新增 `POST /api/sessions/[id]/auto-name` 与 `lib/session-title.ts`（标题清洗：去围栏/引号/前缀、限长 80 字符）；新增依赖 `@earendil-works/pi-agent-core`
- rpc-manager 新增 `set_session_name` 命令，agent 可自行改名（写 `session_info` 条目并刷新列表索引）
- 修复侧栏列表读不到会话名的既有问题：名字写在 .jsonl 文件末尾的 `session_info` 条目中，而列表只扫描文件头 5KB；`listSessionsFast` 增加有界尾部读取（8KB，反向取最后一条 session_info，结果持久化到投影缓存）

## v0.8.130 — 2026-08-19

- 项目目录选择器重做为 Miller 双列浏览 UI（与 dsh 添加 workspace 同款）：面包屑路径条 + 点击编辑路径（前缀过滤、防抖导航）、双列预览下钻、New folder 嵌套对话框、Show hidden files 切换、浮动加载 pill；后端 `/api/projects/browse` 新增 crumbs/home/hidden 字段与 POST 建目录接口（已存在返回 409）
- 侧栏：移除项目切换下拉中的 "Add project…" 入口；+New Project 按钮改为 dsh 风格圆形图标按钮（28×28 无边框，文件夹+加号图标）
- 移除顶部栏与消息中基于 usage 的会话花费（cost）显示，仅保留 token 统计

## v0.8.129 — 2026-08-18

- 会话/项目列表实时刷新（session-list-live-refresh-design-v7 落地）：CLI 新建/修改/fork/删除 session 与项目 registry 变更自动收敛到侧栏
  - 新增文件身份索引 `lib/file-identity.ts`（ns/ms 时间戳 + size/ino/dev，unknown 哨兵）与 generation-safe probe（single-flight + nonJoinable after 语义，无 attempt/barrier）；cwd/project manifest 以 SHA-256 产生 opaque revision，作为唯一稳定快照真值
  - 新增 SSE `GET /api/session-index/events`（初始 invalidate + 30s heartbeat + watch hint）；`/api/sessions`、`/api/projects` 升级为 fingerprint/stable 协议：revision、stale/retry、force；mutation 只返回 ack，客户端 probe 后重拉；项目列表 cache 采用 revision+generation CAS 写入
  - 侧栏接入 revision 状态、SSE/轮询（cwd 10s / project 30s ±20% jitter）、指数退避重试、requestSeq 防竞态、stale 保留旧数据；已加载项目 chatCount/lastAccessed 改为两个稳定快照合并派生（maxIso）
  - 写路径全面接入显式失效：session 创建/fork/删除/重命名、message_end/compaction、session metadata 写（未知 cwd 走 validated projection 查找，失败兜底 all-cwds）、项目 registry 结构写（仅 lastAccessed 的 touch 不 bump）
  - 项目 registry 改为 strict 读取 + temp/rename 原子写入 + 结构 digest 对比，malformed 拒绝覆盖；投影缓存升级 v2（FileIdentity 完全匹配才命中，reverse lookup 需验证）；目录编码碰撞目录 full list 精确过滤；遗留 `cwds` 批量接口返回 410

## v0.8.128 — 2026-08-18

- 修复回复完成后「闪半截 / 回复不全需刷新」问题
  - 完成消息覆盖层：SSE `message_end` 交付的完整回复在 5s 宽限期内不回退到半截文件版（`role:timestamp` 关联，不依赖文件 entryId）
  - `__entryId` 反查失败时合成稳定 id 兑底，幂等去重不再全押在文件反查上
- fork 建议从整条 banner 改为 AI 回复 footer 内的低调按钮（与 usage/copy 并列，仅最后一条回复显示），不再打扰
- 修复 `models[]` 重声明导致的思考强度档位丢失：`/api/models` 对缺失的 `thinkingLevelMap`/`reasoning` 做 SDK 目录回填，DeepSeek 等模型恢复 off/high/max 档位

## v0.8.127 — 2026-08-17

- 模型选择器重构为 dsh 风格：模型与推理强度合并为一个胶囊按钮（触发按钮显示「模型名 · 推理等级」，两级级联菜单：模型按 provider 分组 + 推理等级列表），桌面端移至输入栏右侧，移动端保持第一行全宽并支持子页返回按钮
- 模型列表中移除 image 标记
- 彻底移除 plan mode 功能（前后端全部删除，含 Plan/Code 切换按钮、/plan 命令、计划面板与 API）
- 移除完成提示音开关按钮及完成音效（useAudio）

## v0.8.126 — 2026-08-17

- 修复流式回复中断（「吐一半」）问题
  - 流停滞自愈：流式输出 25s 无进度时自动从会话文件追平，不再需要手动刷新
  - message_update / message_end 不再被 running 守卫丢弃，流尾完整落定
  - agent_end 延后一个 microtask，保证 message_end → agent_end 事件顺序
- 压缩历史可展开查看原文
  - 压缩摘要消息新增「Show N compacted messages」按钮，点击按需加载被折叠的原始消息（新增 /api/sessions/[id]/shadowed 接口）
- 手动压缩改进
  - 失败分类（会话过短 / 已压缩 / 已取消），错误信息友好化
  - 成功显示「Compacted ~N → ~M tokens (−K)」token 反馈
- 会话列表冷启动优化
  - 持久化投影缓存（~/.pi/agent/session-projections/），未变化的会话跳过头部重读
  - session meta 内存缓存，列表刷新不再全量扫描 meta 目录
- 新会话 header 立即落盘：fork / 新建的子会话立即可浏览、会话 id 稳定
- periodic-fork guard：大上下文会话出现 fork 建议 banner，超过阈值且空闲时自动 fork 新会话（阈值可在设置中调整）

## v0.8.125 — 2026-08-07

- 修复部分 session 中 show-widget 显示为源代码而非渲染的问题
  - 解析器宽容化：LLM 输出的坏 JSON 自动修复（widget_code 未转义换行、漏逗号、HTML/SVG 文本内裸引号），历史坏数据在渲染时即修复，无需迁移
  - marker 正则改为必须行首，正文行内代码 `show-widget` 不再被误认为 fence 而吞掉真实 fence 开头
  - 非 JSON 的 HTML 代码块识别从固定白名单放宽为任意常见标签开头
  - widget system prompt 规则 1 增加具体正/反例，从源头减少坏 JSON 输出

## v0.8.123 — 2026-07-30

- 修复 agent 回复完成后消息短暂消失
  - SSE 已通过 message_end 展示的持久化 entry 不再被 agent_end 触发的旧文件基线覆盖
  - 文件基线追上后自动清理保护标记并正常收敛；相同消息复用对象避免无意义重渲染
  - 120s TTL 兜底，防止异常 replay 或外部重写永久阻止同步
  - 分支切换时清除保护，不影响 branch navigation
  - 增加 smoke：文件基线暂时落后的场景下 assistant 数量不回归

## v0.8.122 — 2026-07-29

- 后台 Tab 保持 session SSE 常驻，不再隐藏后释放
  - 移除 `canMaintainLiveStream` visibility gating 和 1 秒后台关闭定时器
  - 恢复前台/focus/online 时仍执行状态对账；replay、reconcile、SharedWorker running feed 全部保留
  - 增加隐藏期间接收 agent_end 和最终回复的 smoke 覆盖

## v0.8.121 — 2026-07-28

- 支持大量浏览器标签页并行运行不同 session
  - 使用 SharedWorker 在同源标签页间复用唯一的 running-status SSE，不支持时回退到短轮询
  - 后台标签页释放 agent SSE，重新可见时通过状态对账和 replay 恢复；文件 watch 仅在 Files 面板可见时连接
  - prompt 在服务端原子取得 admission，并绑定提交标签页的 branch、model、thinking level 和 tools；并发 prompt 返回 HTTP 409，不再干扰已运行任务
  - 修复 409 期间远端消息到达时 optimistic user message 残留，以及 branch leaf ref 短暂不同步
  - 增加 prompt admission、后台流恢复和 10-tab 单连接浏览器 smoke 测试

## v0.8.120 — 2026-07-27

- 修复 session 加载超时和 Agent 运行状态不同步
  - session 加载请求支持去重、切换取消和可识别的超时原因，不再显示无原因 `AbortError`
  - 服务端显式跟踪 waiting、streaming、tool execution、compaction 和 idle phase，切回运行中 session 时恢复真实状态
  - prompt 启动阶段异常不再被吞掉，前端会退出 Waiting 并显示模型请求失败原因
  - 修复自动重试期间过早结束 running 状态，并为 `stream_read_error` 接入 Pi 现有重试预算
  - 最终模型错误在消息和 IM 通道中正确呈现
  - 增加 runtime phase、retry、prompt failure 和 session 切换浏览器回归测试

## v0.8.119 — 2026-07-26

- 修复活跃 session 消息回复推送与最终状态一致性
  - prompt 在 SSE 确认连接后发送，失败时回滚乐观消息并清理流状态
  - 完成、abort、分支切换和远端更新时正确失效消息缓存，持久化 session 文件作为最终消息基线
  - 增加固定周期 runtime 对账、跨标签页 running 状态订阅和空闲 session 网络校准
  - SSE 支持 stream epoch、递增事件 ID、`Last-Event-ID` 断点续传和 replay gap 检测
  - `message_end` 附加持久化 entry ID，避免文件基线与 replay 重复追加
  - 修复新 session 晋升时 effect cleanup 提前关闭 SSE 的连接所有权竞态
  - 增加 SSE/replay 单元测试和跨标签页远端完成浏览器 smoke 测试

## v0.8.118 — 2026-07-26

- 修复打开旧 session 时连续滚动/刷新抖动问题
  - 根因：15s 自动刷新（limit=50）截断 mount 时加载的全量消息列表，触发 messages.length 变化导致滚动
  - 根因：backgroundPreloadAll 每批 setMessages 触发滚动
  - 根因：每次 loadSession 都重新触发 backgroundPreloadAll
  - 修复：fullMessageCountRef 防止截断、suppressScrollRef 抑制后台加载滚动、backgroundPreloadDoneRef 防止重复触发
  - 后台预加载触发移至 loadSession 缓存命中路径和 mount effect

## v0.8.117 — 2026-07-26

- 修复 agent 回复完成后 session 连续刷新/滚动抖动问题
  - 删除 `agent_end` 中多余的 `loadSession`（SSE 已通过 message_end 传递消息，不需要再从文件读）
  - 删除 fetch 回调中冗余的 `setAgentRunning(false)` / `setAgentPhase(null)` / `dispatch`
  - 渲染次数从 ≈9 次降至 ≈4 次

## v0.8.116 — 2026-07-26

- 修复 SSE 流式输出失效：connectEvents 改为 fire-and-forget 不再阻塞等待 connected 事件
  - 流式输出回到 v0.8.89 的并行模式：SSE 连接和 prompt 发送同时进行
  - 新增 `lastSseEventAtRef` 追踪最后 SSE 事件时间戳
  - 自动刷新间隔增加 SSE 活性检测：45 秒无事件则强制从文件加载恢复
  - 解决 "waiting for model" 卡死、消息一次性跳出、Timed out waiting for event stream connection 问题
- 延长侧边栏加载超时：SIDEBAR_FETCH_TIMEOUT_MS 从 30s 提高到 60s
- Session 消息内存缓存：切换 session 再切回时即时恢复，无需重新从服务端加载
  - `lib/session-message-cache.ts`：globalThis Map 缓存，5 分钟 TTL
  - loadSession 非 includeState 路径优先查缓存，命中则即时恢复
  - loadMoreMessages / backgroundPreloadAll 自动更新缓存
- Session 消息后台预加载：初始加载完成后自动在后台分批拉取更早的消息
  - backgroundPreloadAll 每次拉取 100 条，800ms 间隔，直到加载完毕
- 侧边栏 project 列表改为非阻塞后台加载，不再显示全局 Loading spinner

## v0.8.115 — 2026-07-26

- 修复切换到运行中 session 时的消息闪烁问题
  - `loadSession` 在 agent 运行中跳过 `setMessages`/`setEntryIds`，让 SSE stream 独家管理消息状态
  - 避免 mount 时 fast path SSE replay 与 async loadSession 竞态导致的消息被覆盖再恢复
- 新 session 创建后 SSE 连接失败时自动清理孤儿 session 文件
  - `handleSend` catch 块中检测 `isNew && sessionIdRef.current`，发送 DELETE 请求删除空 .jsonl

## v0.8.114 — 2026-07-25

- Session 元数据从中心化 JSON 改为 per-session 文件存储
  - `~/.pi/agent/session-meta/<sessionId>.json` 替代 `annovibe-session-meta.json`
  - 单 session 读写 O(1)，不再每次读全量；写操作不再需要全局锁
  - 启动时自动迁移旧文件，完成后重命名为 `.migrated` 备份
- Session 列表改为头切片读取，不再全量解析 .jsonl
  - `listAllSessions()` / `listSessionsByCwds()` 每个文件只读前 5KB
  - 只解析 header 行 + 统计 message 标记 + 提取首条用户消息
  - parentSessionId 从 header 的 parentSession 路径 UUID 正则提取
  - 不再调用 `SessionManager.listAll()` 全量读全量解析
- 上下文 LRU 缓存从 5 增加到 16

## v0.8.113 — 2026-07-25

- 修复多标签页打开历史 session 时永久 loading 的问题
  - 根因是 `GET /api/sessions/[id]` 每次加载都调用 `listAllSessions()` 全量扫描所有 session 文件，仅为了提取 `parentSessionId` 和 `sessionMeta`。当另一标签页有 agent 正在高频读写 session 文件时，磁盘 I/O 阻塞事件循环导致请求卡死
  - 改为直接从 session 文件 header 的 `parentSession` 字段通过 UUID 正则提取 `parentSessionId`，`sessionMeta` 直接按 id 读取
  - 为 `sessions/[id]` 和 `agent/[id]` 路由补充缺失的 `dynamic = "force-dynamic"`
  - 客户端 `loadSession` 的 fetch 添加 30s AbortController 超时，防止服务端阻塞时 loading spinner 永不消失

## v0.8.112 — 2026-07-24

- 修复 v0.8.111 在 npm 安装环境中的模型运行时回归
  - 根因是 `^0.80.2` 在全局安装时解析到带破坏性 SDK 变更的 pi `0.80.10`，services 字段由 `modelRegistry` 改为 `modelRuntime`，再次触发 undefined `find()`
  - 将 `pi-ai` 与 `pi-coding-agent` 精确锁定为已验证的 `0.80.2`，包括其 shrinkwrap 固定的配套传递依赖
  - 模型列表正常路径和 fallback 统一以 `models.json` 的显式 provider/model 为准
  - fallback 保留 `reasoning` 与 `thinkingLevelMap`，恢复模型对应的可用思考档位
  - 切换模型后同步 SDK 实际 clamp 的思考级别，避免显示旧模型不支持的强度

## v0.8.111 — 2026-07-24

- 修复模型列表可见但无法选中的问题
  - 根因是 Next.js bundle 中 `AgentSession.modelRegistry` 为 undefined，模型切换请求在调用 `find()` 前即返回 500
  - 使用 pi SDK services API 显式创建并持有 model registry，保持原有工具、扩展和会话恢复行为
  - 使用服务端返回的规范模型标识更新前端，并防止会话自动刷新回滚刚完成的选择
  - 模型切换失败时显示错误提示，不再仅记录到浏览器 console

## v0.8.110 — 2026-07-24

- 彻底修复模型选择器：使用 models.json 作为权威数据源，同时利用 SDK 数据补充
  - v0.8.109 的修复限制了仅显示 models.json 中的用户模型，但丢失了 SDK 支持输入类型（如 image）的信息
  - v0.8.110 修复：以 models.json 用户配置模型为主，通过归一化匹配 SDK 模型补充输入类型信息
  - 解决自定义 provider（如 deep-provider）在 compat 回退路径中完全消失的问题
  - 使用 models.json 的 provider key 作为规范名称（已验证 registry.find() 接受 hyphenated 格式）

## v0.8.109 — 2026-07-24

- 修复模型选择器与 Settings → Models 标签页不一致的根因
  - 之前 v0.8.108 的 compat 回退会将 SDK 内置模型补充到用户配置的模型列表中
  - 当 SDK 内置模型与 models.json 中模型 ID 不同时（如 moonshot-ai），模型选择器会多出大量用户未配置的模型
  - 修复: compat 回退在有配置 provider 时仅使用 models.json 中的用户模型，不再补充 SDK 内置模型
  - SDK 内置模型仅在 models.json 无 provider 配置时作为全量回退使用
## v0.8.108 — 2026-07-24

- 修复模型选择器与设置中 Models 标签页不一致的问题
- 根因: ModelRegistry 抛异常后, compat 回退路径只返回 SDK 内置模型, 忽略用户 models.json 中自定义的模型
- 修复: buildModelListFromCompat() 新增 readUserConfiguredModels(), 优先展示用户配置模型, SDK 内置模型作为补充


## 0.8.107 - 2026-07-24

### Fixed

- **Model selector not appearing** — Root cause was a stale Next.js compilation cache after pi SDK upgrade (v0.8.67), causing `ModelRegistry.create()` to throw `Cannot read properties of undefined (reading 'create')` inside the bundled server context. Added a compat fallback that uses `@earendil-works/pi-ai/compat`'s `getModels()`/`getProviders()` directly when the registry fails. (`app/api/models/route.ts`)
- **Provider name mismatch in models.json filter** — `models.json` uses `moonshot-ai` but pi SDK uses `moonshotai`. The configured-provider filter (added in v0.8.64 to hide unconfigured providers) did exact string matching, silently hiding all moonshot models. Added `normalizeProvider()` (lowercase + strip hyphens) for comparison. (`app/api/models/route.ts`)
- **Debug endpoint improvements** — `/api/debug-models` now shows `filteredCount` (after configured-provider filter) alongside `totalBuiltin`, and also uses the compat fallback. (`app/api/debug-models/route.ts`)

## 0.8.106 - 2026-07-24

### Fixed

- **Model selector disappearing when models.json has no providers** — `/api/models` filtered all models through `configuredSet` (derived from `models.json`). When the file was empty or missing, every model was removed, making `modelList` empty and `canSelectModel` false. Now falls back to all available models when `configuredProviders` is empty. Also fixed `defaultModel` to use all-available as fallback. (`app/api/models/route.ts`)

## 0.8.105 - 2026-07-23

### Fixed

- **Remove chokidar from runtime deps** — accidentally added during dev, broke npm publish. Not actually used (file watcher uses Node.js `fs.watch`). (`package.json`)

## 0.8.104 - 2026-07-23

### Fixed

- **Proxy cookie fallback** — v0.8.95 changed the auth cookie name to `annovibe-auth-{port}` but the proxy only fell back to `pidex-auth`, not the old `annovibe-auth`. Users with the pre-upgrade cookie were rejected by all authenticated APIs, including `/api/models`, causing the model selector to disappear. Added `COOKIE_NAME` as a middle fallback. (`proxy.ts`)
- **CI type errors** — Fixed `SessionHeader` type assertions, duplicate `url` variable, missing `SessionInfo` export, and missing `totalMessages`/`hasMore` type fields. (`lib/session-reader.ts`, `app/api/sessions/[id]/route.ts`, `app/api/sessions/route.ts`, `hooks/useAgentSession.ts`)

## 0.8.103 - 2026-07-23

### Fixed

- **Proxy cookie fallback** — restore model selector by adding COOKIE_NAME fallback to proxy auth. (`proxy.ts`)

## 0.8.102 - 2026-07-23

### Fixed

- **Lazy loading review fixes** — cache header in P1, concurrency lock on loadMore, export loadedMessagesCount, remove unused state. (`lib/session-reader.ts`, `app/api/sessions/[id]/route.ts`, `hooks/useAgentSession.ts`, `components/ChatWindow.tsx`)

## 0.8.101 - 2026-07-23

### Added

- **content-visibility auto** — browser-native off-screen message rendering optimization. (`components/ChatWindow.tsx`)

## 0.8.100 - 2026-07-23

### Added

- **Session content pagination** — `GET /api/sessions/[id]?limit=50&offset=0` returns only the last 50 messages. The full session is still parsed (necessary for tree walking) and cached via P1 LRU cache, but the API response is smaller. A **"Load N earlier messages"** button appears above the message list on sessions with more messages than the initial page. (`app/api/sessions/[id]/route.ts`, `hooks/useAgentSession.ts`, `components/ChatWindow.tsx`)

## 0.8.99 - 2026-07-23

### Added

- **Session list cache** — per-project session listings are now cached server-side (10s TTL on `globalThis`). Rapid project switching or expand/collapse no longer triggers repeated directory scans. Cache invalidated on session create/delete. (`lib/session-list-cache.ts`)
- **Optimized `?cwd=` API** — `GET /api/sessions?cwd=/path` now uses `listSessionsByCwds` (single directory scan) instead of scanning all session directories then filtering. Sidebar per-project loads are O(1) filesystem I/O per project. (`app/api/sessions/route.ts`)
- **Break**: The `?cwds=` parameter also uses per-cwd cache now via `listSessionsByCwdsCached`.

## 0.8.98 - 2026-07-23

### Added

- **Session context LRU cache** — `buildSessionContext` results are now cached in memory (max 5 sessions, globalThis-based). Opening a session you've recently viewed is instant — no JSONL re-parse, no tree rebuild. Cache is invalidated on file mtime change (agent writes new messages), PATCH rename, and DELETE. (`lib/session-reader.ts`, `app/api/sessions/[id]/route.ts`)

## 0.8.97 - 2026-07-23

### Added

- **Right panel file tree rewrite** — replaced the recursive useState-based FileExplorer with a modular virtual-scrolling architecture (`components/file-tree/`):
  - In-memory cache with `dirCache`, `pathIndex`, `loadedDirs` for O(1) lookups and no redundant fetches
  - Manual virtual scrolling (`OVERSCAN=10`, `ROW_HEIGHT=26`) — handles 10K+ file directories without lag
  - Right-click context menu (Open, Rename F2, Delete Del, Copy Path, Copy Relative Path, @mention, @explore h5ad, Reveal in Finder)
  - Keyboard navigation (↑↓←→ Enter F2 Delete)
  - Toolbar (New File, New Folder, Refresh, Collapse All + item count)
  - Inline rename with auto-select file name (exclude extension)
  - Optimistic file operations (create/rename/delete) with cache invalidation
  - Secondary directory dimming (`node_modules`, `.git`, `dist`, etc.)
  - File operation API routes (`/api/file-tree/write|mkdir|rename|delete|reveal`)
  - Preserved: drag-and-drop upload, @mention, @explore, search filter
- **Real-time file watcher** — `fs.watch`-based SSE endpoint (`/api/file-watch?cwd=...`) pushes file changes to all connected clients. Watchers live on `globalThis.__piFileWatchers` (survives hot-reload), use reference counting for shared directories, and debounce events at 300ms per batch. (`lib/file-watch.ts`, `app/api/file-watch/route.ts`)

## 0.8.96 - 2026-07-23

### Added

- **Running Sessions SSE**: new `/api/agent/running/events` SSE endpoint pushes the set of currently-running session IDs to the sidebar in real time, eliminating the 30-second poll for busy badges. Sessions now show a green pulsing dot while the agent is working. (`lib/rpc-manager.ts`, `app/api/agent/running/events/route.ts`, `components/SessionSidebar.tsx`)
- **Stale event guards**: `agentRunningRef.current` checks in `handleAgentEvent` prevent buffered SSE events from a completed run from resurrecting ghost streaming bubbles after tab backgrounding. `promptRunIdRef` guards reconciliation responses against crossing run boundaries. (`hooks/useAgentSession.ts`)
- **`prompt_done` event**: emitted by `AgentSessionWrapper` when the prompt Promise resolves, enabling faster completion detection for slash commands and reducing reliance on `agent_end` polling. (`lib/rpc-manager.ts`, `hooks/useAgentSession.ts`)
- **Running session IDs in sessions API**: `/api/sessions` responses now include `runningSessionIds` as a fallback before SSE connects. (`app/api/sessions/route.ts`)

## 0.8.95 - 2026-07-04

### Changed

- **Per-port cookie isolation**: auth cookie name now includes the port suffix (e.g. `annovibe-auth-30141`) so multiple AnnoVibe instances on the same host with different ports no longer collide. The `PORT` env var is explicitly passed to the Next.js child process. (`lib/auth-token.ts`, `proxy.ts`, `bin/pi-web.js`)
- **passwd simplified**: changing password no longer requires the old password — terminal access is trusted as sufficient authorization, matching annodex behavior. (`bin/pi-web.js`)

## 0.8.94 - 2026-07-04

### Fixed

- **HTTP context compatibility**: replaced `crypto.randomUUID()` with `generateLocalId()` in `useAgentSession` so the web UI works on plain HTTP (non-SSL) deployments. `crypto.randomUUID()` requires a Secure Context (HTTPS / localhost) and threw `TypeError` on HTTP, silently crashing `handleSend` before adding the user message to state or making any API calls.
- **New chat first-message reload flash**: `selfCreatedSessionIdRef` prevents the mount effect from re-running `loadSession` / `loadTools` and tearing down the active SSE connection when `onSessionCreated` triggers a parent re-render. The agent now streams uninterrupted from the first message.

## 0.8.93 - 2026-07-03

### Fixed

- **SSE connection timeout**: added `POST /api/agent/[id]/prepare` to warm up AgentSession before connecting the event stream, avoiding 10s timeouts from `startRpcSession()` blocking the SSE route. Increased default timeout to 30s.
- **User input disappearance**: optimistic user messages are now tracked with a `pendingLocalMessagesRef` keyed by UUID and confirmed via text-content + image-count fingerprint. `loadSession`/`loadContext` merge pending messages instead of replacing, and `steer`/`followUp` use the real sent content for confirmation.
- **Sidebar loading timeout**: refactored `SessionSidebar` from a single bulk-fetch to per-CWD loading (`loadProjects` + `loadSessionsForCwd`). Each CWD has independent timeout, error, loading, and `stale` states. UI shows loading/error/empty/session-list with proper four-state rendering. Auto-refresh scoped to `effectiveCwd` only.
- **New session double-prompt**: `POST /api/agent/new` now accepts `deferPrompt: true` to create the session only, letting the client send the first prompt after connecting SSE, eliminating duplicate prompt execution.

## 0.8.92 - 2026-07-02

### Fixed

- **Chat reply streaming**: wait for the SSE event stream to confirm connection before sending prompts, preventing turns from running in the background without live UI updates.
- **User message duplication**: align chat message handling with pi-web by treating session files as the source of truth and ignoring user messages from SSE completion events.
- **Skill install diagnostics**: surface npm cache and disk quota failures as actionable install errors instead of raw tar extraction messages.

## 0.8.91 - 2026-07-02

### Fixed

- **Skill installation cwd handling**: run `npx skills add` from a verified working directory and fall back to a stable agent/home/tmp directory when the server cwd is unavailable, preventing npm `uv_cwd` ENOENT crashes during skill installs.
- **Project skill install errors**: validate project install directories before spawning the installer and return a readable error when the selected cwd no longer exists or is inaccessible.

## 0.8.90 - 2026-07-02

### Fixed

- **Startup robustness**: ensure the AnnoVibe agent directory exists before opening the managed IM gateway log, preventing v0.8.89 from failing to start with `ENOENT` on fresh or custom `PI_CODING_AGENT_DIR` deployments.

## 0.8.89 - 2026-07-01

### Added

- **Workbench runtime popover**: top-bar Workbench memory now opens a focused runtime popover instead of jumping to Status, grouping warm R/Python kernels by Workbench session with memory, pid, project, idle time, and per-session release actions.
- **Safer runtime release**: `/api/plot-kernels/stop` can release a detected Workbench kernel by pid after re-validating it as a plot kernel process.

### Changed

- **Workbench kernel attribution**: runtime status now scans detected kernel process cwd values for recent owner manifests, improving cross-project session attribution.

## 0.8.88 - 2026-07-01

### Added

- **Artifact provenance**: derived every Workbench artifact from session JSONL with full cell/tool-call/code/runtime/status provenance; added deterministic artifact ID based on SHA-1(session|toolCallId|path).
- **Artifacts/Notes/Review views**: replaced the old Gallery toggle in WorkbenchTab with a four-view segmented control (Runs, Artifacts, Notes, Review). Artifacts view shows thumbnails with Open/Ask/Edit actions; Notes view shows deterministic per-cell research log with Copy action; Review view lists traceability issues.
- **Artifact-level Ask/Edit**: prompts builders (`buildAskAboutArtifactPrompt`, `buildEditArtifactPrompt`) include artifact path, cell index, status, code, and stdout/stderr excerpts; wired into WorkbenchTab card buttons and image FileViewer toolbar.
- **Deterministic Reviewer MVP**: checks artifact file existence, failed/unknown producing-cell status; exposed via `/api/sessions/:id/workbench-review` endpoint and inline in kernel-state response.
- **Artifact lookup endpoint**: `/api/sessions/:id/workbench-artifact?path=...` returns an artifact record with filtered review issues by path.

## 0.8.87 - 2026-07-01

### Added

- **Workbench provenance/reviewer implementation plan**: documented the scoped roadmap for artifact provenance, Artifacts/Notes views, artifact-level Ask/Edit, and deterministic review checks while explicitly deferring compute/HPC and access-approval work.

### Fixed

- **Workbench right-panel startup**: newly launched Workbench sessions now carry `sessionKind: "workbench"` immediately in frontend state and automatically open the right-side Workbench tab, so the notebook-like run record is available without refreshing or reselecting the session.

## 0.8.86 - 2026-07-01

### Fixed

- **聊天输入显示稳定性修复**：`loadSession()` 重新加载 session 文件时保留尚未落盘的 optimistic 用户消息，避免 agent 回复过程中用户输入短暂消失、回复结束后才重新出现

## 0.8.85 - 2026-07-01

### Fixed

- **Plan mode 状态同步修复**：后端 `get_state` 返回 plan 状态，前端刷新/重新打开 session 时恢复 Plan/Code 按钮状态和计划任务面板
- **Plan mode 持久化降噪**：只在 enabled/todos/executing 变化时写入 `plan-mode` entry，避免每个 turn 产生 `enabled:false` 空快照
- **Plan todo 结构兼容**：新增统一解析层，将持久化的 `{step,text,completed}` 转换为前端任务面板使用的状态结构

## 0.8.84 - 2026-07-01

### Changed

- **左侧栏懒加载优化**：解决 "Loading timed out" 问题
  - `loadSessions` 改为先获取轻量项目列表（跳过全量 session 扫描），再按 pin 项目 + 当前项目定向拉取 session
  - 后端新增 `listSessionsByCwds()` 只扫描指定 CWD 目录，避免全量扫描 125 个 session 文件
  - `/api/projects?sessions=false` 跳过 session 扫描，大幅降低超时概率
  - 新增 `/api/sessions?cwds=` 参数，支持批量按 CWD 定向拉取

## 0.8.83 - 2026-06-30

### Fixed

- **企业微信 IM 配置修复**：修复 IM gateway 与企业微信握手失败的问题
  - `proxy.ts` 添加 localhost sidecar API 旁路（`/api/im/*`），避免 web-auth 拦截 gateway 请求
  - `lib/im/gateway-auth.ts` 无 token 时允许 localhost 请求，让 gateway 能首次同步 token
  - `app/api/im/project/route.ts` 启用 IM 时自动调用 `upsertProject(cwd)` 注册项目
  - `lib/im/config.ts` `isUserAllowed()` 空列表改为拒绝访问，与 annodex 一致；`pairUserIfCodeMatches()` 支持 `PAIR <code>` 格式和已配对检测

## 0.8.82 - 2026-06-29

### Changed

- **SSE 流处理全面升级**：
  - 心跳从 SSE 注释 (`:`) 改为真实 data 事件 (`{"type":"heartbeat"}`)，客户端 idle watchdog 可感知
  - 服务端 SSE 路由重连空闲 session 时立即补发 `agent_end`（仅 `replay=1`），防止客户端卡 running 状态
  - 客户端用 `createSSEReader`（fetch+ReadableStream）替代 `EventSource`，支持指数退避重连（1s→2s→4s→…→30s）
  - 新增 `lib/stream-session-manager.ts` — 基于 `globalThis` 的流快照层，React remount/hot-reload 不丢流状态
  - `agent_end` 后保留 completed snapshot，mount 恢复时优先读 globalThis 快照而非等 server poll
  - 文本 delta 推送按 100ms 合并节流，减少 React render
  - 180s idle watchdog：无事件且无心跳时自动置 error + 通知 UI
- **WeCom 流式回复推送节流**：`WeComLiveReply` 新增 `schedulePush`/`flushPush`（300ms 间隔），防止高频推送被企业微信限流
- **IM 配置存储重构**：
  - 配置从 `~/.pi/agent/im/<sha256>.json` 迁移到 `<project>/.annovibe/im.json`（项目目录）
  - `botSecret` 独立存储到 `~/.pi/agent/im-secrets/<sha1>.json`（非项目目录，防 Git 泄露）
  - Session binding 移至 `~/.pi/agent/im-sessions/<sha1>.json`
  - 旧格式自动迁移，gateway 项目发现修复为读取 `annovibe-projects.json`

## 0.8.81 - 2026-06-29

### Changed

- **Remove System tab** from right channel — the read-only System Prompt panel was low value. Cleaned up related state (`systemPrompt`) and prop chain across AppShell, ChatWindow, and useAgentSession.
- **Top bar Workbench memory** now shows per-session usage alongside total: `1.2G / 3.5G` when the current session's memory differs from the global total.

### Added

- **WorkbenchTab Runtime Memory card**: per-kernel memory breakdown (R/Python, PID, RSS, last activity) + "Release Memory" button.
- **WorkbenchTab "Ask" button** on each cell: inserts an "Explain this cell" prompt into the chat input.
- **Domain-expert mode** in Workbench launcher: "I describe, you code" checkbox injects targeted instructions for non-coder domain experts.
- **WorkbenchTab image previews**: expanded cells show thumbnail grid of generated PNG/JPEG/WebP artifacts.
- **WorkbenchTab Gallery view**: toggle between cell list and a grid browse of all generated images.
- **Export .ipynb**: download the workbench session as a Jupyter notebook (code + stream outputs + artifact metadata).

## 0.8.80 - 2026-06-29

### Fixed

- **npm publish failure**: `scripts/check-npm-pack.mjs` 依赖白名单缺少 `otplib` 和 `qrcode`，导致 v0.8.71 ~ v0.8.79 均未成功发布到 npm。已补全白名单。

## 0.8.79 - 2026-06-29

### Added

- **Chat 与文件视图联动增强**: Chat 代码块新增 apply/run 操作；当前打开文件自动作为上下文注入并显示 badge；文件 tab 支持 Ask AI 预填提示；Chat 中的 `file:line` 引用可跳转并高亮文件行。
- **Notebook 风格执行展示**: bash 工具调用改为命令与输出内联展示，减少折叠面板跳转感。
- **Diff 审阅工作流**: `diff`/`patch` 代码块渲染为结构化增删视图，并提供让 agent 应用 diff 的操作入口。

### Fixed

- **Widget 渲染异常处理**: widget HTML 中脚本抽取和重挂载逻辑纳入 `try/catch`，渲染异常会通过 `notifyError` 上报。

## 0.8.78 - 2026-06-28

### Fixed

- **移动端输入框布局优化**: 三点菜单（`•••`）和完成提示音按钮从第二行移到第一行模型选择器右侧，消除空行。Plan 模式切换加入三点菜单内，手机端不再看不到 Plan 开关。
- **完成提示音不响**: `AudioContext` 移动端默认为 `suspended` 状态，新增 `resume()` 调用使振荡器能正常播放。

## 0.8.77 - 2026-06-28

### Fixed

- **移动端 SSE 断线后 agentRunningRef 卡死问题**: 新增 `reconcileAgentState()` 统一函数，SSE onerror 后不再仅依赖本地 running flag，改为向服务器确认真实 agent 运行状态。新增 `visibilitychange` + `focus` 事件监听，手机锁屏/切 app 切回后自动向服务器对齐状态并拉取最新 session 消息，不再需要点击左侧 chat session 手动刷新。

## 0.8.76 - 2026-06-28

### Added

- **`kernel_plot_inspect` tool**: Inspects live variable state in warm kernel (Python globals / R .GlobalEnv) without side effects. Returns object name, type, shape, and key attributes. Added to workbench tool preset.
- **Freshness model for kernel state**: `WorkbenchKernelState` now distinguishes `"live"` (from latest inspect) vs `"inferred"` (from historical code analysis). Prompt summary and WorkbenchTab UI both display freshness.

### Fixed

- **Inferred state no longer misleads model**: Prompt summary changed from "Objects in memory" to "Historically loaded objects (may still be in memory — verify before reloading)" for inferred state. Added resume rules: after restart/reconnect, inspect first, then reload only missing objects. Removed over-strong claim that kernel memory survives model switches unconditionally.
- **`buildWorkbenchLaunchPrompt`**: Kernel state injection now uses pre-rendered summary string with mtime caching. Prompt cache key changed from `runs=N` to `mtime=timestamp` for better accuracy.

## 0.8.75 - 2026-06-28

### Added

- **Workbench kernel state auto-injection**: New `lib/workbench-kernel-state.ts` parses session JSONL to extract imported packages, loaded objects, and recent run history. The summary is automatically injected into the model prompt before each turn, so the model knows what's in warm kernel memory and stops re-importing/reloading data.
- **Workbench Tab (right channel)**: New `components/WorkbenchTab.tsx` displays kernel_plot_run code cell history with expand/collapse, stdout/stderr preview, and artifact paths — a notebook-like view in the right panel for workbench sessions.
- **Backend runtime default**: `kernel_plot_run` now defaults to `runtime: "kernel-lite"` for workbench sessions when the model omits the runtime parameter.
- **`GET /api/sessions/[id]/kernel-state`**: New endpoint returns parsed kernel state for the frontend WorkbenchTab.

### Fixed

- **Strengthened workbench guidelines**: `plot-prompt.ts` and `plot-kernel-extension.ts` now include explicit rules against re-importing packages in kernel-lite mode, requiring `if 'adata' not in globals()` guards before reloading data, and prohibiting bash-based Python/R execution.
- **Kernel state summary in prompt**: `rpc-manager.ts` injects `<workbench-kernel-state>` block into every workbench session prompt, listing available packages, in-memory objects, and recent runs.

## 0.8.74 - 2026-06-27

### Fixed

- **Workbench kernel 选择与 warm 模式强化**: 两个修复解决 workbench 模式下「每次都要从头 import 包和 reload data」的问题：
  - launch prompt 新增 `CRITICAL — runtime mode:` 段落，强制要求 model 每次 `kernel_plot_run` 使用 `runtime: "kernel-lite"` 保持数据跨 turn 持久化，并解释 `worker` 会导致状态丢失
  - `kernel_plot_run` / `kernel_plot_render` 执行时自动从 session meta 读取 `initialKernelId` 作为 fallback，即使用户通过 launcher 选中的 kernel，model 忘记传 `kernelId` 也能生效

## 0.8.73 - 2026-06-25

### Fixed

- **文本模型发送图片导致 400 错误**: DeepSeek 等文本模型 API 不支持 `image_url` 消息块，但此前未显式声明模型输入能力时 UI 会默认允许图片。修复包括：
  - `models.json` 中当前 DeepSeek 模型显式声明 `"input": ["text"]`，阻止 UI 端新图片上传
  - Models 设置页取消 `Image input` 时保存为 `"input": ["text"]`，勾选时保存为 `"input": ["text", "image"]`，模型能力由配置通用控制
  - `useAgentSession.ts` 中 `handleSend`/`handleSteer`/`handleFollowUp` 根据模型 `input` 声明过滤图片，仅当模型支持时才附带图片
  - `rpc-manager.ts` 中 `prompt`/`steer`/`follow_up` 服务端增加相同安全过滤

## 0.8.72 - 2026-06-24

### Fixed

- **IM session 面板始终显示"尚未启动"**: `GET /api/im/project` 缺失 `sessionId` 字段，导致 UI 加载不到已创建的 IM session（对比 annodex 的差异）。
- **IM session 快速路径跳过模型配置**: `resolveImSessionForProject()` 中发现已存活的 session 时，跳过 `applyProjectImModel()`，导致用户更改模型配置后不生效。
- **IM session 文件丢失后静默新建 session**: `resolveSessionPath()` 找不到 session 文件时不再静默落到新建分支，而是先清理过期记录再重建。

## 0.8.71 - 2026-06-24

### Added

- **TOTP 双因素认证**: 支持 Authenticator App (Google Authenticator / Authy / 1Password 等) 作为第二因素。登录流程改为两步：密码 → TOTP 验证码。
- **恢复码**: 启用 TOTP 时生成 8 个一次性恢复码 (`XXXX-XXXX-XXXX`)，防止手机丢失锁死，用完即删。
- **受信网络跳过 TOTP**: "Scope" 设置可选择 "Skip on trusted networks"，本机 / LAN CIDR 块内的请求自动跳过 TOTP 验证码。支持自定义 CIDR 增删。
- **Settings → Authenticator 面板**: QR 码扫描、验证码确认、受信网络 CIDR 编辑器、恢复码展示。
- **审计日志扩展**: `totp_setup_started` / `totp_enabled` / `totp_disabled` / `totp_verify_fail` / `recovery_code_used`。

### Changed

- **登录 API (`POST /api/auth/login`)**: 当 TOTP 启用且请求来自非受信 IP 时，返回 `{ step: "totp", tempToken }` 而非直接签发 cookie。TOTP 码或恢复码验证通过后才签发正式 30 天 auth cookie。
- **依赖新增**: `otplib` (TOTP 生成/校验)、`qrcode` (QR 码生成)。

## 0.8.70 - 2026-06-24

### Added

- **SPARK 忽略按钮**: 右侧 Status 面板的 Promotion Candidates 新增 "Ignore" 按钮，可将 SPARK 候选标记为已忽略并移出候选列表（数据保留在 Recent Memory 中）。
- **`POST /api/memory/dismiss`**: 新增 memory dismiss API 端点。

### Changed

- **移除 CONTEXT.md**: 删除 `CONTEXT.md` 相关代码（context-files、rpc-manager、memory-runtime、ProjectContext、ToolsPanel、promote API），保留 `MEMORY.md` 作为唯一的项目级持久化记忆文件。理由：两者功能高度重叠。

### Fixed

- **PDF 下载按钮**: 改为直接使用 API URL (`<a href=...>`) 触发的浏览器原生下载，不再用 `fetch + Blob` 中转，修复大 PDF 下载无响应的问题。
- **Plan/Code 模式切换**: 改为前端、RPC 与 plan-mode extension 共享显式 plan mode 状态，修复新会话开篇使用 Plan 后无法干净退出 Plan 模式的问题。
- **Plan 上下文清理**: 退出 Plan 模式时同步过滤历史 `[PLAN MODE ACTIVE]` 上下文，避免模型继续按只读模式响应。

## 0.8.69 - 2026-06-24

### Fixed

- **Plan/Code 模式切换**: 改为前端、RPC 与 plan-mode extension 共享显式 plan mode 状态，修复新会话开篇使用 Plan 后无法干净退出 Plan 模式的问题。
- **Plan 上下文清理**: 退出 Plan 模式时同步过滤历史 `[PLAN MODE ACTIVE]` 上下文，避免模型继续按只读模式响应。

### Fixed

- **Plan/Code 模式切换**: 改为前端、RPC 与 plan-mode extension 共享显式 plan mode 状态，修复新会话开篇使用 Plan 后无法干净退出 Plan 模式的问题。
- **Plan 上下文清理**: 退出 Plan 模式时同步过滤历史 `[PLAN MODE ACTIVE]` 上下文，避免模型继续按只读模式响应。

## 0.8.68 - 2026-06-24

### Added

- **图片上传与放大**: 粘贴/拖拽图片先保存到项目 `.annovibe-uploads/` 目录，历史图片可通过 `/api/files/` 读取，支持点击放大及灯箱画廊翻页。

## 0.8.67 - 2026-06-23

### Changed

- **Pi runtime 升级**: 将 `@earendil-works/pi-ai` 和 `@earendil-works/pi-coding-agent` 升级到 `0.80.2`。
- **Pi AI compat 入口**: 模型配置测试接口改用 `@earendil-works/pi-ai/compat` 调用 `completeSimple`，兼容 pi-ai 0.80 的 entrypoint 迁移。

## 0.8.66 - 2026-06-23

### Fixed

- **企业微信 IM 不能回复**: 修复 gateway 枚举项目时未返回 `botSecret`，导致无法完成 WeCom WebSocket 认证握手。
- **SSE 早返回场景**: `/api/im/turn` 在配对/未授权/busy/失败等早返回场景统一改为 SSE `done` 事件，避免 gateway 解析不到回复。

### Added

- **IM 会话模型覆盖**: IM 会话支持按项目配置的 `modelProvider`/`modelId` 自动选择模型，而非始终用默认模型。
- **IM 会话恢复**: 已存 IM 会话在 wrapper 不在内存时自动从文件恢复，保留历史上下文。
- **Gateway 推送节流**: gateway 流式 delta 改为 300ms debounce，避免 WeCom 更新过频。
- **Gateway token 同步**: gateway 启动时从服务器同步 token，`/api/im/gateway-token` 限制为 localhost-only。

### Changed

- **Cancel 接口**: `/api/im/cancel` 对齐 `cwd + userId` 参数，目录校验，及 session 恢复重试。

## 0.8.65 - 2026-06-20

### Changed

- **顶部布局精简**: 移除顶部 `Branches` / `System` 按钮；`System` 改为右侧固定 tab，`Branches` 嵌入右侧 `Status` 的 Agent Runtime 卡片。
- **更新提示前置**: 顶部新增 npm 更新提示 pill，发现新版本时显示 `Update <version>`，点击复制更新命令。
- **移动端顶部顺序**: 手机端顶部最左侧优先保留侧栏折叠按钮，Update / Workbench 等快捷按钮排到标题后方。

### Fixed

- **输入历史回顾**: 上下方向键回顾历史时支持结构化 user content 的 text block，带附件/图片消息也能进入输入历史。

## 0.8.64 - 2026-06-20

### Added

- **Workbench Kernel 选择**: Workbench 启动弹窗支持选择项目 R/Python kernel，并在启动前设置项目 kernel；启动 prompt 和 session meta 记录 kernel id/display name。
- **Projects Kernels 设置**: Projects 设置页重构为项目详情视图，新增项目默认 R/Python kernel 下拉配置，并保留 WeCom IM 项目设置。
- **Kernel 工具参数**: `kernel_plot_run` 和 `kernel_plot_render` 新增 `kernelId` 参数，便于 agent 使用指定 Workbench kernel。
- **Safe JSON fallback**: session API 在深层 session tree 导致 `JSON.stringify` 爆栈时回退到迭代式序列化。

### Changed

- **Models 列表过滤**: `/api/models` 只返回 `models.json` 中显式配置 provider 的可用模型。
- **GPT-5 thinking 默认值**: 对名称已编码 thinking level 的 GPT-5 模型，不再额外注入 reasoning/thinkingLevelMap 默认值。
- **Settings 命名**: Workbench Runtime 设置页重命名为 Kernels。

## 0.8.63 - 2026-06-20

### Added

- **Plan 模式 Web 执行闭环**: Plan 按钮状态现在会真实约束后端 prompt 工具集；生成计划后可在 Web UI 中执行、继续规划或修改计划。
- **计划文件写入**: 新增 `POST /api/sessions/[id]/plan`，执行计划前将当前计划保存为项目根目录 `.annovibe-plan.md`。
- **计划执行状态显示**: 执行计划时恢复用户当前工具预设，按工具执行/回合结束推进计划步骤状态，并在计划面板中展示进度。

## 0.8.62 - 2026-06-19

### Changed

- **Plan 按钮下移**: 将对话框顶部的 Plan 按钮移到输入框底部工具栏，与 annodex 保持一致。

## 0.8.61 - 2026-06-19

### Fixed

- **New Project 按钮**: 修复点击无反应（缺少 `ProjectFolderPicker` 渲染）
- **Plan 按钮**: 修复聊天区域不显示（漏了第二个 `chatInputElement` 前的 `planToggleElement`）

## 0.8.60 - 2026-06-19

### Added

- **Plan mode 完善**: 新增 Plan 切换按钮（ChatInput 上方），一键切换只读/完整工具。修复 `/plan` 在 web UI 中不生效的 bug（之前只切本地状态，未通过 RPC 限制工具）。Extension 通过 `syncPlanModeState()` 从 active tools 检测状态。
- **Plan 文件持久化**: Plan 保存到 `.annovibe-plan.md`，执行完成自动删除。会话重启时检测残留 plan 文件并提示恢复。
- 侧边栏 Projects 头部恢复 **New Project** 按钮。

## 0.8.59 - 2026-06-19

### Fixed

- **API route 完整重写**: `app/api/projects/route.ts` 不再代理不存在的 V2 服务器，改为直接使用本地 `lib/projects.ts`。新增 POST/PATCH/DELETE 处理器，修复 v0.8.57 中所有项目管理操作（添加/重命名/移除/Pin切换/排序）均返回 405 的问题。
- **removeProject 真正删除**: 不再调用 `setProjectHidden(cwd, true)` 做软删除（Archive），改为直接从 `annovibe-projects.json` 注册表中删除条目。
- **侧边栏 pinned-only**: `projectGroups` 过滤为仅显示 `pinned === true` 的项目 + 当前激活项目（若未 pin），与 annodex 完全对齐。

### Changed

- `lib/projects.ts`: `removeProject()` 从软删除改为真删除。
- `app/api/projects/route.ts`: 完全重写，移除 V2 代理，使用本地 project 注册表。
- `components/SessionSidebar.tsx`: `projectGroups` memo 按 pinned 过滤。

## 0.8.56 - 2026-06-18
## 0.8.57 - 2026-06-19

### Changed

- **Projects & IM UX 与 annodex 完全对齐**:
  - Projects 面板移除 Archive 功能区，简化为 Remove 按钮（永久移除项目条目和 IM 配置，chat sessions 保留在磁盘）
  - 每行项目内联 WeCom IM 配置（"WeCom IM ▸" 展开按钮），替代独立的 Settings "WeCom IM" Tab
  - SettingsDialog 移除 `wecom-im` 独立 Tab
  - `PATCH /api/projects` 移除 `hidden` 字段处理，Archive/Restore 不再支持
  - `DELETE /api/projects` 已存在，Remove 按钮直接调用
- **侧边栏**：仅显示 pinned + 当前激活项目；刷新按钮仅刷新 pinned 项目 sessions
- Stream 刷新已完成同步


### Changed

- **StreamingStatusBar 简化**: 移除 badge、安慰文字、慢工具警告、重连调试信息，回到旧版一行 pulsing 文字 + 计时风格（"Running bash… 12s"）。
- **侧边栏刷新按需**: 刷新按钮只请求 pinned 项目的 session 数据，未 pin 项目不受影响。`GET /api/sessions` 新增 `?cwd=` 过滤参数。

### Changed

- **Projects 面板重构**: 移除 Archive 功能，简化项目管理。
- **WeCom IM 配置内嵌**: 删除独立的 Settings "WeCom IM" Tab，改为每个项目行内展开（Projects 面板中 "WeCom IM ▸" 按钮），与 annodex 对齐。
- **侧边栏项目列表对齐 annodex**: 仅显示已 pin 的项目 + 当前活跃项目，未 pin 项目通过顶部切换器访问。
- 新增 Remove 按钮（永久删除项目条目和 IM 配置，chat sessions 保留在磁盘）。

### Added

- **IM Gateway lifecycle**: `annovibe` 启动时自动附带启动 `annovibe-im-gateway`，`annovibe stop` 一并停止。gateway 从状态文件读取端口，不再硬编码。
- **ProjectImPanel 升级**: 新增 Gateway 运行状态指示灯（绿/黄/红）、启动命令与 token 显示、重新生成配对码、绑定群聊 ID。
- **IM 流式推送**: Gateway 消费 SSE delta/status 事件，WeCom 用户看到实时打字效果而非静态等待。
- **IM Cancel 命令**: 网关优先拦截"取消/停止/cancel"等命令，直接调用 `/api/im/cancel` 秒级终止任务。
- **IM 回复文本清理**: 剥离 `show-widget` 代码块和多余空行，避免 WeCom 显示混乱。
- `CopyButton` 组件、`lib/im/cancel-commands.ts`、`lib/im/reply-clean.ts`、`lib/im/gateway-status.ts`。

### Fixed

- 修复 Group 消息过滤逻辑：之前无论 `requireMentionInGroup` 配置如何都会静默忽略未 @bot 的群消息。
- TypeScript 类型错误（ChatInput/ChatWindow/goal-mode-extension/plan-mode-extension 等 9 处），阻塞了 v0.8.42 ~ v0.8.52 的 npm 发布。

### Fixed

- Login rate limiting now uses trusted client IPs only when proxy headers are explicitly enabled, and the sliding-window lockout resets cleanly after a threshold breach.
- Workbench launcher no longer clears the active session before launch, so cancelling the modal preserves the current chat/session state.
- Cleaned up remaining lint warnings in image preview and notebook viewer components.

## 0.8.43 - 2026-06-09

### Added

- **Jupyter notebook (.ipynb) viewer**: File tree now renders `.ipynb` files as formatted read-only notebooks with Markdown cells, code cells (with execution count badges), and output cells (text/images/errors). Auto-detects R vs Python from code patterns.

### Removed

- **Analysis Report feature**: Removed the entire analysis-report subsystem (Report Tab, `<analysis-report-guidelines>` system prompt injection, `/api/reports` endpoints, `report-store`, `report-update-parser`). Right panel now defaults to Files tab. This reduces system prompt complexity and potential interference with GPT model tool calling behavior.

### Fixed

- `set_tools` sidecar metadata write no longer blocks tool activation: changed from `await` to fire-and-forget `.catch()` so tool switching succeeds even if sidecar write fails.
- `applyRuntimePrompts` now caches the last applied prompt key (`plotMode + generativeUI`) and skips redundant strip/re-inject cycles. Also removed the unnecessary call from `get_state` (state queries should never rewrite the system prompt). This reduces system prompt churn that could confuse GPT models.

## 0.8.42 - 2026-06-09

### Added

- **Workbench lifecycle management**: Sidecar metadata (`annovibe-session-meta.json`) persists Workbench session identity (sessionKind, lastToolNames, initialSourcePath/initialKernel) across RPC session revivals and forks.
- **Workbench Status Bar**: Dormant Workbench sessions show a banner with "Resume Workbench" (restore tools + reload initial data) or "Dismiss" (treat as normal chat). Active sessions show "Reload Initial Data".
- **Sidebar Workbench identity**: Workbench sessions display a blue chart icon and accent-colored name.
- **Workbench button styling**: Top bar Workbench button turns blue when the active session's tool preset is "workbench". ChatInput tool preset dropdown renders "workbench" label in accent blue when selected.
- **`kernel_plot_render` tool**: New one-shot R/Python plot render tool that returns images inline in chat without saving to disk. Supports explicit `render_plot()` calls and auto-capture for ggplot2 / matplotlib `plt.show()`.
- **Image Preview with Save controls**: Inline images from `kernel_plot_render` show a Save bar on hover with format (PDF/PNG/SVG), DPI, width, height pickers. Saved via `POST /api/plot-kernels/save` with opaque replay token (30min TTL).
- **Workbench Runtime Save defaults**: Settings panel now includes configurable default save format, DPI, width, and height.
- **15s auto-refresh**: Sidebar (project/session list) and chat session messages both auto-refresh every 15 seconds when idle, keeping multi-device views in sync.
- **Workbench launcher file browser**: "Browse" button in Sources section opens an inline file tree, defaulting to the project directory, with highlighted relevant file types (.rds/.qs for R, .h5ad for Python).

### Changed

- Removed manual "Refresh projects" button from sidebar header (auto-refresh replaces it).

### Fixed

- `GET /api/sessions/[id]` no longer fails with HTTP 500 when `listAllSessions()` times out on large session directories; falls back gracefully to `getSessionMeta()` only.
- File upload via drag-and-drop now works reliably: added `force-dynamic` to `/api/files/[...path]` route to prevent Next.js static optimization from breaking `request.formData()` parsing.

## 0.8.41 - 2026-06-08

### Fixed

- Fixed mobile Safari crash when opening markdown files in file viewer. EventSource error handlers now call `close()` to prevent Safari's infinite retry loop.
- Restored Steer and Follow-up buttons on mobile during streaming (icon-only).
- Restored Workbench button on mobile topbar (compact "WB" label).
- Passed `cwd` to `MarkdownRenderer` so `~/path` references in markdown files resolve correctly.

### Added

- Added refresh button next to "New Project" in sidebar to refresh projects and sessions.

## 0.8.40 - 2026-06-08

### Changed

- Replaced `react-syntax-highlighter` with the existing shiki-based highlighter in file code viewer, removing a redundant 8.9 MB dependency.
- Converted CodeMirror language packs (11 packages) to dynamic imports, reducing initial bundle size and improving editor load time.
- Deleted `lib/code-theme.ts` (no longer referenced after the syntax-highlighter removal).

## 0.8.39 - 2026-06-07

### Changed

- Memory tools (retain/recall/reflect) enabled by default.

## 0.8.38 - 2026-06-07

### Changed

- Reworked the mobile chat input menus into bottom sheets with backdrop dismissal so `/>_`, model, thinking, tools, memory, and overflow controls open reliably on phones.
- Expanded mobile model-name visibility and improved the New Chat empty state with a compact current-project card showing the active project name and path.

## 0.8.37 - 2026-06-07

### Changed

- Improved mobile chat ergonomics by hiding the crowded topbar chat-node controls on phones and tightening the input toolbar spacing, button sizing, and sticky composer gutters.
- Refined the mobile composer layout so the message box uses full width cleanly while keeping the toolbar controls compact and easier to tap.

## 0.8.36 - 2026-06-07

### Added

- Added project memory promotion API support so memory candidates can be promoted into durable memory or context records from the status panel.

### Changed

- Expanded the runtime status endpoint to include per-project memory status when a cwd is provided.
- Extended the file API with raw serving support for static text, image, audio, and document assets to improve direct preview and embedding flows.
- Improved chat input controls with a dedicated memory-tool selector and more robust dropdown interaction handling for slash commands, reasoning level, and tool presets.

### Fixed

- Fixed input-toolbar dropdowns that could fail to open reliably for the slash-command, `>_`, and `auto/full` controls.
- Updated TypeScript dev include paths to match the current Next.js dev type output layout.

## 0.8.35 - 2026-06-07

### Added

- Added real project-scoped `retain`, `recall`, and `reflect` memory tools in the Pi runtime, backed by a lightweight per-project memory store under `~/.pi/agent/memory/`.
- Added a new `>_` memory-tool selector between slash commands and model selection so `retain` / `recall` / `reflect` can be toggled directly from the chat input.

### Changed

- Renamed the right-side `Tools` tab and panel heading to `Status` to match its actual runtime/process monitoring role.
- Aligned tool-state loading so existing sessions refresh both preset state and memory-tool state more reliably when the page reconnects to a live runtime.

## 0.8.34 - 2026-06-07

### Added

- Added a top-bar `Workbench` launcher that opens a dedicated analysis-session modal with kernel, source, and notes inputs.
- Added Workbench child-session startup on `/api/agent/new`, including optional parent-session linking and initial session naming.
- Added a Workbench design note in `docs/workbench-design.md` to document the session and runtime strategy.

### Changed

- Replaced the old public Plot-mode product surface with `Workbench` across the launcher, tool preset, runtime settings, and runtime tool labels.
- Aligned runtime controls to `Workbench Runtime` while reusing the existing warm R/Python kernel lifecycle and memory-release behavior.
- Updated the Workbench system prompt block so warm-runtime guidance uses the new Workbench framing without changing underlying tool ids or API routes.

## 0.8.33 - 2026-06-06

### Added

- Made assistant Markdown images, user-uploaded chat images, and tool/result image previews clickable, with chat-relative paths resolving against the active session cwd.
- Added project archive and restore actions in `Settings -> Projects`, including protection against archiving the current project.
- Added a slash-command button between attachments and model selection with `/compact`, `/init`, and `/memory` shortcuts.

### Changed

- Refined archived-project settings UX so archive state, counts, and actions read more clearly during project management.
- Moved manual context compaction into the new slash-command menu and removed the separate compact button from the right toolbar.

## 0.8.32 - 2026-06-06

### Changed

- Stabilized project ordering so the sidebar and Settings project list no longer reshuffle by recent activity.
- Added persistent project pinning and manual drag reordering across both the left sidebar and `Settings -> Projects`.
- Aligned project management UI state and API responses so rename, remove, pin, and reorder operations refresh both views consistently.

## 0.8.31 - 2026-06-06

### Added

- Expanded compound component coverage across message, process, file, and document UI surfaces, including shared disclosure, canvas, outline, toolbar, and code/file shells.
- Added generative UI smoke fixtures and assertions that verify shared compounds render and expand independently.
- Added npm package release guardrails with `pack:check`, stricter publish-content validation, and a source-minimized release policy.

### Changed

- Moved build-only frontend packages to `devDependencies` so published runtime installs stay smaller and cleaner.
- Documented release/package validation steps in the README and release guardrails notes.

### Fixed

- Stabilized `MessageView` timestamps and smoke fixtures to avoid SSR/client hydration mismatches.
- Replaced the root layout inline script with `next/script` to remove script-render warnings during hydration.
- Made Shiki smoke validation wait for real async highlighting completion instead of relying on fixed timing.

## 0.8.30 - 2026-06-05

### Added

- Added a CodePilot-style Process Panel in the center chat that folds assistant thinking and tool exploration into one compact timeline.
- Added status-aware tool rows with inline SVG icons, running/success/error/unknown states, long-name truncation, detail expansion, and grouped context-gathering tools.
- Added shared tool result preview rendering so tool details can reuse text, image, and local-path preview behavior.
- Added npm package release guardrails with `pack:check`, stricter publish-content validation, and a source-minimized release policy.

### Changed

- Moved build-only frontend packages to `devDependencies` so published runtime installs stay smaller and cleaner.

### Fixed

- Passed paired tool results into streaming assistant messages so completed tools no longer remain displayed as running during live updates.

## 0.8.29 - 2026-06-05

### Changed

- Reworked the left sidebar into a CodePilot-style expanded project list with compact project headers and chat rows.
- Kept the Projects header fixed above the scrollable list and reset default project expansion so only the first project opens by default.
- Updated the project path picker so New Project and first New Chat can use either folder browsing or direct manual path entry.

### Fixed

- Added independent vertical scrolling to the right-panel Files tab so large project file lists stay usable.

## 0.8.28 - 2026-06-05

### Changed

- Reworked the left sidebar Channel/Project area into expanded project groups with each project's chat history listed directly under the project.
- Expand only the first project by default while preserving manual project collapse state.

### Fixed

- Surface image-input support in the model list and mark image-capable models in the chat input selector.
- Warn and block sending pasted/attached images when the selected model explicitly does not support image input, preventing silent `image omitted` responses.

## 0.8.27 - 2026-06-05

### Changed

- Reworked the left sidebar Project area into a compact pi-web-style project dropdown with chat history listed directly below it.
- Kept AnnoVibe's registered project source in the dropdown so manually added projects remain available before they have chat history.

## 0.8.26 - 2026-06-05

### Added

- Added floating PDF/image preview windows with drag, resize, maximize, restore, and multi-window support.
- Added a right-panel Files tab for project file browsing and moved file exploration out of the left sidebar.
- Added a right-panel Tools tab for managing embedded `h5adexp` / `stexp` explorer processes with PID, memory, uptime, logs, open, and stop controls.
- Added Agent Runtime diagnostics for concurrent chats, including model phase, waiting-for-model timing, active tools, recent events, and abort controls.

### Changed

- Reworked embedded `h5adexp` / `stexp` windows so close and minimize hide the window without stopping the backend process; users can explicitly stop processes from the window or Tools tab.
- Reworked the left Project section into an expanded project list for faster project switching.
- Replaced new-session temporary keys with UUIDs to avoid rare concurrent creation collisions.

## 0.8.25 - 2026-06-04

### Changed

- Stop embedded `h5adexp` instances when the explorer modal is closed with the top-right close button or backdrop click, preventing hidden server processes from lingering after the UI is dismissed.

## 0.8.24 - 2026-06-04

### Fixed

- Wait for embedded `h5adexp` `/api/health` readiness before returning a started app, preventing iframe proxy requests from racing a not-yet-listening localhost port.
- Return a controlled 503 with retry headers when an external app proxy target is temporarily unavailable instead of surfacing a Next.js `fetch failed` exception.

## 0.8.23 - 2026-06-04

### Changed

- Routed embedded `h5adexp` sessions through the AnnoVibe same-origin app proxy so LAN and external users can explore server-hosted H5AD files without direct access to dynamic localhost ports.
- Rewrote proxied `h5adexp` asset, worker, manifest, service worker, and API paths under `/api/apps/<id>` for remote browser compatibility.

### Fixed

- Forwarded additional HTTP methods through external app proxies for annotation workflows.
- Updated the `h5adexp` install hint to use the current npm package name.

## 0.8.22 - 2026-06-03

### Added

- Added external app support for embedded `h5adexp` and `stexp` explorers, including per-file app instances, proxy routes, startup logs, and modal rendering.
- Added hover `@explore` action for `.h5ad` files alongside `@mention`.
- Added `agent` tool preset for `pi-subagents` delegation, plus readiness detection and install guidance when `pi-subagents` is not configured.
- Added richer subagent run display with status, summaries, model/run metadata, token/tool counts, and artifact/session paths.

### Changed

- Made the Project section collapsible and refresh project conversations when its header is clicked.
- Moved the version/update notice from the top of the chat into the new-chat input corner badge.
- Rebuilt SOUL/HARNESS/MEMORY context injection into the final system prompt so global and project instructions are applied consistently.

### Fixed

- Prevented duplicated optimistic user messages when the same user input is replayed through session events.
- Improved session switching and SSE replay so active responses can continue after changing sessions or refreshing.
- Guarded `subagent` tool activation on the server when `pi-subagents` is unavailable.

## 0.8.21

### Improvements
- Added a sidebar Project refresh button to reload project conversation history on demand.
- Replaced the browser tab favicon with an AnnoVibe `V` icon and allowed icon assets through password auth.

### Fixes
- Fixed page-refresh restore logic so idle, alive agent wrappers no longer appear as a false `Waiting for model...` run with a Stop button.

## 0.8.20

### Improvements
- Strengthened global `soul.md` injection with explicit persona, voice, tone, and working-style guidance while keeping a single global soul file.
- Added Report preview galleries for consecutive Markdown images with captions, making analysis reports render representative figures in responsive grids.
- Improved automatic analysis report generation with representative image embedding and clearer output file type notes.
- Removed the Report `sections` tab so the report panel focuses on preview, change history, and source.

## 0.8.19

### Fixes
- Replay the first turn's agent events when a new session connects to SSE after a fast model response, preventing blank replies from quick GPT-5.5 responses.
- Preserve the configured port and hostname across `annovibe restart` instead of falling back to the default port.

## 0.8.18

### Improvements
- Show Installing instead of a second Cancel action on skill search results while a skill install is running.
- Auto-select OpenAI Responses API overrides for GPT-5 series models added manually or imported from model discovery.
- Added a clearer model test hint when a Responses API model is misconfigured as OpenAI Chat Completions.

## 0.8.17

### Improvements
- Added streaming progress updates and cancel support for skill installs.
- Made `npx skills` invocation non-interactive and increased the install timeout for slow GitHub clones.
- Improved skill install error cleanup so spinner control codes and npm first-run warnings do not obscure the real failure.
- Fixed the npm publish workflow package name after the AnnoVibe rename.

## 0.8.16

### Improvements
- Auto-detect image-capable models during Models discovery and import them with `input: ["text", "image"]`.
- Show an `image` capability marker in the Models discovery list for imported vision models.

## 0.8.15

### Fixes
- Fixed Plot tool preset activation so new sessions actually allow `kernel_plot_*` tools.
- Kept Plot mode synced on existing sessions after idle wrapper recreation or later prompts.
- Prevented Plot mode from being implicitly enabled when restoring ordinary sessions.

## 0.8.14

### Improvements
- Added idle-aware auto-restart for managed AnnoVibe servers after package updates.
- Improved bioinformatics analysis reporting so completed analysis runs create topic-scoped Report updates, including large PDF/result directories.
- Prefer generated UI widgets over Mermaid for diagrams unless raw Mermaid/source output is explicitly requested.

### Fixes
- Fixed PDF.js compatibility in browsers missing `Uint8Array.prototype.toHex`.
- Prevented Mermaid syntax errors from flooding or crashing the chat UI.
- Added clearer sidebar API error messages and ignored local `.pi/` workspace data.

## 0.8.12

### Changes
- Renamed the product surface from Pidex to AnnoVibe / annovibe.
- Added AnnoVibe version checking with npm update command hints.
- Added plot kernel status APIs, memory display, release action, and idle timeout settings.
- Kept legacy pidex settings, auth cookies, and CLI state files compatible during migration.

## 0.7.9

### Improvements
- **Global file editor in right panel** — soul.md and harness.md now open in right panel with CodeMirror, instead of inline sidebar textarea.

## 0.7.8

### Fixes
- **stderr null reference** on daemon detach.

## 0.7.7

- Updated README with all features and CLI commands.

## 0.7.6

### Fixes
- **Login redirect** — auth env was exposed to `next.config.ts` so Edge Runtime middleware can read it.
- **Password management** — `annovibe passwd` (change), `annovibe passwd --reset` (remove). Password stored at `~/.pi/agent/web-auth.json`.

## 0.7.5

### New Features
- **CLI commands** — `annovibe --version`, `annovibe --help`, `annovibe update` (self-update from npm).
- **Version check** — auto-checks npm for newer version on startup.

## 0.7.4

### Changes
- **Removed @lobehub/icons** — replaced 25 provider icons with inline SVGs. Eliminates @lobehub/ui → antd → @emoji-mart heavy dependency chain. No more peer dependency warnings on install.

### Improvements
- **Daemon mode** — annovibe auto-detaches after startup, returns terminal prompt while server runs in background.

## 0.7.2

### Fixes
- **Login redirect broken** — `router.push()` not sending `SameSite=Lax` cookie, causing endless login loop. Fixed with `window.location.href` hard navigation.
- **npm-publish workflow** — explicit `.npmrc` auth token, handle already-published packages, fix `useSearchParams` Suspense wrapper, split `auth-token.ts` from bcryptjs for Edge Runtime compat.

## 0.7.1

### New Features
- **Streaming widgets** — `show-widget` fence support. LLM outputs charts/plots/SVG inline during streaming, rendered in sandboxed iframe with postMessage protocol.
- **Visualization harness** — global `harness.md` behavioral constraints. Default template covers when to visualize, chart type guidelines, and matplotlib/R script→base64 PNG embedding.
- **Global harness editor** — inline editing in sidebar Context panel (same UX as soul.md).

### Changes
- harness.md moved from per-project (`{cwd}/`) to global (`~/.pi/agent/`) alongside soul.md
- SoulEditor renamed to GlobalEditor (shared by soul.md + harness.md)

## 0.7.0

### New Features
- **Password authentication** — optional password protection (like Jupyter). Set on first start via CLI prompt or `ANNOVIBE_PASSWORD` env var. bcrypt-hashed, HMAC-signed session cookies.
- **Subagent panel** — track subagent runs (active/completed/failed) in a slide-out panel in the chat area.
- **Resizable panels** — drag sidebar and right panel dividers to resize. Widths persist via localStorage.
- **Document viewers** — PDF, DOCX, XLSX, PPTX preview in sidebar file explorer and drag-drop attachments in chat.
- **Text file editing** — CodeMirror 6 editor with syntax highlighting for 10+ languages. Ctrl+S to save.
- **Project Context** — sidebar section for soul.md (global, Spock personality), memory.md (project-level, self-updating), and AGENTS.md.

### Improvements
- Renamed from `@agegr/pi-web` to `@seqyuan/annovibe`
- SSE reconnection now works during tool execution (not just text streaming)
- File explorer auto-refreshes on custom path changes
- Custom messages (`subagent-notify`) now rendered in chat
- soul.md / memory.md auto-injected into system prompt at session creation

### Fixes
- `xdg-open` crash on systems without xdg-utils installed
- Session switching no longer loses in-progress agent responses
