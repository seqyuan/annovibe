# AnnoVibe 工作交接

> 已发布 **v0.8.232**（2026-12-17，tag `28746f8`）：Qoder 模型设置借鉴收尾 P4a + P4b。
> npm-publish.yml 由 tag 触发， gated on 同 commit 的 release-preflight 绿。以下为该批设计/门禁记录。
>
> **P4b：模型可见性开关（tech-debt §65）**
> - `lib/model-visibility.ts`（纯逻辑 11 例）：`enabledModels` 无排除语法 → 切换物化显式 `provider/id`
>   列表（保留 `:level` pin）；全关拒绝（`last-visible`）。
> - `GET/PUT /api/models/visibility`（session 类 + api-auth 断言）：GET 新鲜读（不走 60s 缓存）；
>   PUT = SettingsManager.setEnabledModels + flush + drainErrors → `invalidateModelsCache()`；
>   项目级 `.pi/settings.json` 的 enabledModels 覆盖时 409 `MODEL_VISIBILITY_PROJECT_OVERRIDE`。
> - `loadModels` 从 `app/api/models/route.ts` 抽到 `lib/models-load.ts`（同一份清单不漂移），
>   新增 `includeVisibility` 选项（`/api/models` 响应形状不变）。
> - 新 UI `components/ModelVisibilityDialog.tsx`：模型菜单底部「模型可见性…」打开；开关即存；
>   显示当前规则 / 物化说明 / 告警；最后一个可见项的勾选禁用。
> - 门禁（克隆实测）：tsc/lint 绿；`npm test` **1675**（+11 model-visibility +1 api-auth）；
>   `test:api` **149**（+15au ×6）；`smoke:ui` **115/115** / **118/118**（+2 visibility dialog）。
> - 负控：删 `invalidateModelsCache()` → 恰好 15au PUT-hides 那条红（预热缓存后）；断 AppShell 的
>   `onOpenModelVisibility` 接线 → 冒烟在对话框等待处失败。
> - tech-debt §64 / §65 均已实现；P4 完成。
>
> **P4a 免鉴权占位 key（tech-debt §64）**
>
> - 向导步骤①新增复选框「无需鉴权（本地端点，如 ollama / vllm）」：勾选后 key 框禁用清空，
>   测试/导入均写 `NO_AUTH_PLACEHOLDER_KEY = "unused"`（`resolveWizardApiKey`，`lib/model-wizard.ts`）。
>   **核实结论**：pi 没有免鉴权模式（`getClientApiKey` 无 key 或无 authorization header 就抛；
>   `authHeader` 只管 Bearer 形状）——占位 key 是包装，本地端点忽略它。`SecretTextInput` 补
>   `disabled`。契约测试 `lib/no-auth-key-contract.test.mjs` 用装好的 SDK 验证占位/无 key 两例。
> - 门禁（克隆 `/tmp/annovibe-verify-08229` 实测）：tsc/lint 绿；`npm test` **1663/1663**
>   （1660 + model-wizard 1 + no-auth-contract 2）；`test:api` 143/143；`smoke:ui` **113/113** /
>   **116/116**（+2 免鉴权：勾选禁用/提示 + 导入写 `unused`）。负控：复选框 onChange 置空 → 恰好这两条红。
> - tech-debt §64 已标已实现。P4b（§65 `enabledModels` 可见性开关）待做。

> 已发布 **v0.8.231**（2026-12-15，tag `79ecdf5`）：模型面板增强一批 + Qoder 借鉴 P1+P2+P3。
> npm-publish.yml 由 tag 触发， gated on 同 commit 的 release-preflight 绿。以下为该批设计/门禁记录。
>
> **P1：test 失败分类**
> - `/api/models-config/test` 失败从一句 "Model test failed" 变为闭集分类
>   （`lib/model-test-error.ts`，11 code + actionHint，原文永不回传）；loadError 单独分类
>   （schema 错误不喂 probe 分类器；纯瞬态 availability → endpoint-unreachable，复用
>   models-config-diagnostic 的 marker 切分）。`publicModelTestError` 已删（同提交迁移测试）；
>   ModelDetail 失败摘要带行动提示。
>
> **P2：向导 / Discover 批量校验四缺口**
> - 新增 `lib/model-batch-test.ts`（零 import 队列状态机）：并发上限 2 / abort 丢弃迟到结果 /
>   只重测 fail / **keepPass 重入保留 pass（复审修正 B，不重复计费）** / remove / reset。
> - `ModelWizard` 的 `Promise.all` 全并发改走队列；关窗/返回/卸载中止在飞；结果步逐行加「移除」
>   （失败行剔除后导入不含该 id）；徽章复用 P1 的 code 文案。**保留**自动触发与闸门语义。
> - `DiscoverModelsDialog` 加「校验所选（可选）」+ 行徽章，共用同一队列；**不阻塞导入**。
>
> **P3：409 草稿保留合并**
> - 新增 `lib/models-config-conflict-merge.ts`（零 value import 三方合并）：providers 按名 / 字段逐项 /
>   models[] 按 id / headers·modelOverrides 按键；draft 未改→latest、latest 未改→保留 draft、都改→latest 胜；
>   结构删除（latest 删不复活 / draft 删+latest 改则修改胜）；凭据空值不算编辑。
>   **四张意图旁表**（headerRemovals/apiKeyRemoved/apiKeyFrom/modelIdFrom）一并重建，dropped 报告永不被吞（复审修正 C）。
> - `ModelsConfig` 409 分支不再整份重载丢草稿：合并后 config=merged / baseline=latest / revision=latest，
>   冲突横幅（保留 N / 替换 M / 无法保留 K）；fetch/merge 失败保留草稿只报错。服务端 fence 零改动。
> - 依据：`docs/plans/2026-12-15-qoder-model-settings-borrowings-v2.md`（P1/P2/P3 均完成；P4a/P4b 候选债务待批）。
>
> - 门禁（2026-12-15 克隆 `/tmp/annovibe-verify-08229` 实测）：tsc/lint 绿；
>   `npm test` **1660/1660**（1635 + conflict-merge 25）；`test:api` **143/143**；
>   `smoke:ui` **111/111** / **114/114**（+1 409 合并：route mock 出冲突横幅 + 保留草稿 + 新 revision）。
>   **三个负控已做**：P1 路由退回固定句 → 15at 两条红；P2 并发退回无上限 → 并发断言红、
>   移除失效 → 导入无法完成；P3 409 退回整份重载 → 恰好该条红（banner=false kept=false）、其余 110 绿。
> - 前置：模型面板批次已提交（`72a7535`），P1 在 `995c17e`、P2 在 `252b134`；规格书与借鉴方案 v1/v2 在 `e26d1eb`。
>   另：清理了一个 12月2日遗留的孤儿冒烟服务器（占用 31234，cwd 已删）——冒烟前若遇
>   EADDRINUSE 先查旧进程归属再杀。

> 模型面板一批（2026-12-06 记，已于 2026-12-15 提交 `72a7535`，尚未发版）
>
> - 模型设置 UI：ModelDetail 的 Cost 四格编辑器**已移除**（`ModelEntry.cost` 类型保留，磁盘已有价格
>   GET→PUT 原样透传）；DeepSeek thinking compat 开关降级进 Advanced 折叠区（pi 1.8 `detectCompat()`
>   按 provider/baseUrl 自动识别官方 deepseek.com / moonshot / z.ai，开关只服务中转端点）。
> - Add provider picker：OAuth 订阅行**整体移除**（已登录凭据仍在左树可见/可登出）；API-key 列表
>   默认只摆精选（anthropic/openai/google/deepseek/moonshotai(+cn)/zai，`lib/provider-picker.ts`），
>   搜索在全量里匹配 + 「显示全部」开关。能力判定仍在 API 层，未硬编码。
> - **添加模型向导**（`components/ModelWizard.tsx`，替换原「OpenAI / Anthropic compatible」手动卡）：
>   三步漏斗（预设端点/批量 id → 能力配置 → 逐模型校验），**不是第二条写路径** —— 产出经
>   `importDiscoveredProvider` 注入编辑器，由现有 Save 管线落盘。预设表 `lib/model-presets.ts`
>   （官方端点照抄目录 baseUrl 形状、中转预设显式 compat）；纯逻辑 `lib/model-wizard.ts`
>   （窗口/输出永远显式写值、同 id 跳过、baseUrl 认亲、摘要只描述将落盘的值）。
>   百炼卡改为向导预设快捷方式；Discover 卡保留。ThinkingLevelMapEditor 抽出共用。
> - 新路由 `GET /api/models-config/catalog-defaults?ids=`（session 类，fail-closed 默认 +
>   api-auth 强断言 + 15as 探针）：向导预填用，按 id 返回归属解析后的目录元数据（含 limits，
>   新建模型无用户旧值可覆盖）；`/api/models` 修复路径仍只补 reasoning/map。
> - `/api/models` 新增按 model id 的目录兑底回填（`lib/catalog-model-fallback.ts`）：中转 provider 挂
>   已知模型时补 reasoning / thinkingLevelMap（**不补**窗口/输出上限）；冲突时只信归属 provider，
>   无归属则跳过。compat 兑底路径同步接入。
> - 探测导入预设对齐目录实测（deepseek 1M/384k、新增 kimi/glm 家族、qwen 1M/64k）；kimi K2.6+ 视觉推断。
> - 门禁：`tsc` / lint（0 warning）/ `npm test` **1599/1599**（1577 + model-presets 8 + model-wizard 9
>   + catalog-model-fallback 4 + api-auth 1）。`test:api` 新增 15as 两条（expectedChecks 139→141，
>   ci-gates 等值闸门已同步）；**2026-12-15 已在克隆实测**：1599/141/108/111 全绿
>   （本树有在服务实例，构建与浏览器验证在克隆里做）；向导的浏览器覆盖仍待补
>   （借鉴方案 P2 的第一批 smoke 断言）。

> 当前基线（2026-12-04）
>
> - AnnoVibe `0.8.229`（**安装可诊断 + 安全升级**：安装被截断时启动前点名缺失文件（`EDQUOT` 那种「看起来装好了」的树）；pi SDK `1.7.0` → `1.8.0`，cross-spawn 7.0.6 → 7.1.2，审计白名单**归零**，源码零改动。0.8.228（**审查修一轮**：发布审计门禁恢复绿（ws / minimatch override / 删掉降级的 undici override）、`~/.pi/agent` 不再是可读工作区、`get_tools` 迟到响应按会话归属丢弃、投影索引有界清扫、IM 配置原子写、外部应用子进程退出兜底；0.8.227 为 session 加载 / 改名 / 图片三件套）
> - pi SDK `1.8.0`（真实模型回归 16/16 通过，见 `docs/pi-1.8-upgrade-notes.md`；1.7 的说明留档）；`next` `16.4.6`；React 19
> - **CI runner 钉在 `ubuntu-24.04`，且 Chromium 不依赖 apt**（2026-11-11 连续三次
>   `Temporary failure resolving azure.archive.ubuntu.com`：`ubuntu-latest` 已滚到 `ubuntu-26.04`
>   预览镜像，钉回 LTS 也不解决 ⇒ 问题在 apt 的 archive 主机名。现在 `npx playwright install chromium`
>   先跑，失败才退回 `--with-deps`；另加一步 `Verify Chromium launches`，否则"装上了但缺库"
>   要到十几分钟后的冒烟里才以某个 check 失败的形式露头）
> - 门禁：`tsc` / lint（0 warning）/ `npm test` **1560** / `node scripts/audit-prod.mjs`（通过，
>   **0 allowlisted / 0 blocking**）；`npm audit --omit=dev` **0 vulnerabilities**（2026-12-04 实测，
>   cross-spawn 随 pi SDK 1.8.0 钉到 7.1.2，那条带复审触发的例外已删，§51 关闭）。
>   全量 `npm audit --include=dev` 为 **11 项**（0C/3H/8L，同日实测；high 是 `ansi-to-react` /
>   `linkify-it` / `dompurify` —— 后两个是打包进 `.next` 的 devDependency，§4 的已知盲区）。
>
>   **2026-12-02 教训（留档）**：手写台账里写过「audit 通过」，实测却红了 4 条（`ws` 8.22.0 +
>   三条 minimatch），而文档没人复跑。已修（§53）：`ws` → `^8.23.1`；`minimatch` 用同 major 的
>   `overrides: 11.0.10`；删掉变成**降级**的 `undici: 8.12.3` override。教训不变：
>   台账里的「门禁绿」不是证据，跑一遍才算 —— 2026-12-04 这次也是因为跑了一遍才发现
>   cross-spawn 又出一条新 advisory。
> - `npm test` **1560**、`npm run test:api` **139/139**、浏览器冒烟 **108/108**（`--many 300` 时 **111/111**）。
>   压缩 P1+P2 一批（2026-12-05）：`npm test` +24（compact-held-send 6 / session-usage 6 / compaction-outcome 6 /
>   agent-event-model 重试 6）；`test:api` +2（15aq 独立手动压缩拒绝带 reason、15ar sessionUsage 窗口无关）；
>   冒烟 +4（/smoke/session-stream 持有发送 ×2、重试横幅 ×2）。此前基线 **1536 / 137 / 104（107）**。
>   冒烟 +15 是上下文圆环断言（环触发器 / SVG / hover 预览 / click 固定抗移出 / **宽限期内回移触发钮预览不关** /
>   向上弹出 / 面板含推理强度与压缩 / **推理强度可用性提示渲染** / 空闲可压缩 / off 档可选 / Esc 关闭 / 移动端环
>   / **面板跟随触发钮：输入框增高、视口缩放**）；
>   `npm test` 的 +15 是 `lib/context-ring.test.mjs` 8 例（6 几何/语义 + 2 条源码守卫）
>   + `lib/prompt-sections.test.mjs` 9 例 + `lib/context-breakdown.test.mjs` 新增 6 例（合计 1449 → 1472）。
>   `test:api` +2 是 15ah/15ai（分段实测的接线与精确记账），再 +4 是 15aj–15am（会话预算真的改了
>   运行时窗口 / 只缩不涨 / 422）；冒烟再 +2 是面板跟随触发钮。`npm test` 再 +13 是 `lib/context-budget.test.mjs`，再 +2 是 `lib/session-tail.test.mjs`（让路 + 双胞胎），再 +7 是 `lib/image-limits.test.mjs`。
>   三项均为 2026-12-01 在克隆（`/tmp/annovibe-verify-08224`）里的**实测值**（next 16.4.6 构建；
>   test:api 的 14b/14c 是 0.8.222 新增断言，15ac 两条是准入窗口栅栏，15af 两条是 SSE 图片预算，15ag 三条是非法 models.json 的读路径解释）。
>   新增的两条冒烟断言与两条单测守卫做过**负控**：退回修复后恰好它们变红（冒烟 99/101）。
>   1449 的构成：
>   （1380 + widget 策略 8 例 + prompt 准入 6 例 + 子进程 env 12 例 + Node 版本闸门 5 例 + CLI stop 策略 7 例 + 门禁自身护栏 8 例
>   + SSE 图片预算 7 例 + 冒烟探针凭证分类 1 例 + SDK 钉版守卫 5 例 + models.json 读路径诊断 10 例；
>   冒烟 +2 是 widget 桥断言）。
>   本机有在服务的实例，构建与浏览器验证都在克隆里做（见 `docs/tech-debt.md` §22）。
>   断言数以脚本实际输出为准；增删断言时同一 commit 改本文与 `docs/prompts/00-context-primer.md`

## 本轮（0.8.207）：工作台与自动化的**契约重写** + 工作包 A

两份 v1 设计稿（`2026-11-10-workbench-automation-plan.md` / `-workbench-status-design.md`）
经代码级审核后有 **6 处硬错误 + 7 处契约冲突 + 9 处设计缺口**（签各写错、并发门会自锁、
「0 请求」不可达、侧栏拿不到宣称「已有」的三个数据源）。已产出 v2 三份，**v1 不要再照着实现**：

- `docs/plans/2026-11-10-workbench-automation-plan-v2.md`（审核结论 + A/B/C/D 执行卡 + 门禁总数）
- `docs/plans/2026-11-10-workbench-status-design-v2.md`（状态条契约：删 `contextPercent`、改「1 次探针后 0 轮询」）
- `docs/plans/2026-11-10-automation-design-v2.md`（`state` 状态机 + 封闭集 errorCode + `instrumentation.ts` 启动）

已落地：**A 斜杠菜单打字过滤**（`lib/slash-menu-filter.ts` + ChatInput + 1 条 smoke，0.8.207）；
**B 工作台状态条**（`lib/workbench-status.ts` 纯函数 10 条 + `GET /api/workbench/status` +
`hooks/useWorkbenchStatus.ts` 节奏控制器 + `components/WorkbenchStatusStrip.tsx` + 2 条 smoke；
侧栏零新请求：runtime 用已有的 `runningSessionIds`，**没有**提升 `useAgentSession` 的快照，
`contextPercent` 已从设计里删掉，0.8.208）；
**D 技能徽章**（`lib/composer-skills.ts` 6 条 + composer 芯片 + 发送展开 + 恢复逆运算，0.8.209）。
D 的审核子 agent 抓到 4 个阻塞项，其中最重的一条是**多个芯片只有第一个生效**——
SDK 的 `_expandSkillCommand()` 只按第一个空格切技能名，其余进 `args`，所以 UI 现在就只允许一枚、
第二次选择是替换。另一条是新增 fixture 技能会让 A 包那条"取最长命令做查询"的 smoke 断言必失败，
已改成排除 `/skill:` 行。
**C0 五项实测全部完成**（结论在 `docs/plans/2026-11-10-automation-design-v2.md` §12.0）：
`startRpcSession()` 在请求外可用（38ms，会话进侧栏）、settle 主信号是 `prompt_done` 而不是 `agent_settled`、
**abort 之后不发任何事件**、`next build` 不执行 `register()`、保存设置不碰 `automations.json`。
顺带发现 `/api/smoke/prompt-admission` 自 pi 1.4 起永久挂起（tech-debt §27）。

**C1 + C2 已落地（0.8.210，纯地基）**：`automation-schedule`（9 条 + 1 条第二天回归）/
`automation-store`（7 条）/ `session-create.ts`（route 与 runner 共用）/ `run-settle.ts`（6 条）/
`waitForRunSettled()` / `getRunningRpcSessionIds({ exclude })`。
审核时抓到两个真缺陷：`planCatchUp` 用「创建时间」算滞后会让**任何活过 24h 的任务永久 skipped**；
`waitForRunSettled` 超时可能 abort 掉接管之后的**别人的** run。两处都已修并各留一条断言/注释。

**C3 已落地（0.8.211）**：`lib/automation-runner.ts`（tick / 单实例锁 / 自愈三步 / 审计行）+
`instrumentation.ts`（`register()` 启动，`NEXT_RUNTIME` 与 `NEXT_PHASE` 双守卫，动态 import）。
**真机验证**（克隆里 build + 起服务，非单测）：`cwd_missing` 快速结算 → 审计行无 prompt 无路径；
运行中 `kill -9` → 重启 → `interrupted` + `fails:1` + **退避 30s 保留**，到期自动重试并**复用同一会话**；
build 期不起 runner、`instrumentation.js` 编进 `.next/server/`。
审核抓到两个真缺陷：自愈的 16 分钟窗口会让「崩溃后快速重启」的任务**永久卡在 running**；
`reconcileSchedules` 会把恢复刚算出的退避值覆盖成网格槽（退避表因此每次重启都作废）。两处都已修并各留断言。

**C4 已落地（0.8.212）**：`GET /api/automations`、`PATCH`/`DELETE /api/automations/[id]`、
`POST /api/automations/[id]/run`，四条 `api-auth` 分类断言（含 `/[id]/run/extra` 防前缀放宽）、
四条 `api-smoke` 黑盒断言（15w–15z）。**首期没有创建路由**（plan-v2 F12）——任务靠手写 JSON 或 CLI 建。
`tools: "full"` 的语义修好了（tech-debt §28 关闭）：`resolveTaskToolNames()` 是唯一判定，
runner 拿到 wrapper 后**无论新建还是复用**都 `set_tools`，不再依赖"继承上一次的 loadout"。
真机验证：`POST /run` → 200，紧接着再 POST → 409 `ALREADY_RUNNING`，任务进入 `running` 并建出会话。

**C5 已落地（0.8.213）**：`GET /api/workbench/status` 的 `automation` 不再是常量 `null` ——
`summarizeAutomationForStatus()`（纯函数，7 个字段，**不含** name/prompt/cwd/sessionId）投影
total / active / nextRunAt / lastStatus / lastErrorCode / **overdue（服务端算）** / lockHolder。
状态条自动化行点亮：`failed|timeout|interrupted` 与 overdue → `warn`，`lockHolder: "other"` → `muted`，
健康时显示「下一个 HH:MM」。ui-smoke +1（**必须排在「折叠零轮询」之后**，因为那条的前提是
`automation === null`；夹具用 `state: "paused"` 避免 runner 真跑，`finally` 里删文件 + reload）。
真机验证：种子一个 5 小时前的 active 任务 → 端点 `overdue: true`、`lockHolder: "self"`、body 无泄漏，
16 秒内 runner 把它 claim 起来（投影与 tick 一致）。

**C1–C5 全部完成；`docs/tech-debt.md` §27 也已关闭（0.8.214）**：`/api/smoke/prompt-admission`
自 pi 1.4 起永久挂起（假会话不调 `preflightResult()`），已修 + 加 5 s 自限 + 接进 `test:api`（`15aa`，8ms）。
它"静默坏了半年"的两层原因都补上了：不在 `test:api` 里，且那个服务器没开 `ANNOVIBE_ENABLE_SMOKE`。

**模型可调用的创建工具已落地（0.8.215）**：`automation_create`（契约：
`docs/plans/2026-11-11-automation-create-tool.md`）。三条裁决都实现了 —— 字段白名单（没有 `tools`）、
**创建即 `paused`**（唯一的启用路径是 PATCH 路由或手改文件）、每会话 ≤3 / 全局 ≤20 + 审计不含 prompt。
关键实现事实：① 它的名字**没有**进 `PRESET_*`（精确集合比对会让老会话的 preset 推断退回 default），
走"能力工具"通道；② 门禁在**注册**层（`ANNOVIBE_AUTOMATION_RUNNER=0` 时工具不存在，`15ab` 钉住）；
③ 工具里的 read-modify-write 先把 `await isProjectCwdAllowed()` 做完再读 store ——
中间有 `await` 会静默吞掉 runner 的 claim（双跑）或人手的启用。
实测：runner 开 → `get_tools` 16 个含 `automation_create`（`active: false`，能力工具的激活由客户端合并，
与 memory 工具同口径）；runner 关 → 15 个且不含它。

**任务会话的时钟标记已落地（0.8.216）**：`createdBy: "automation"`（session meta）+ 侧栏图标 + tooltip；
`sessionKind` 仍是 `"chat"`（任务会话本来就是 chat，区别在"谁建的"）。名字前缀 `⏱` 保留给 CLI。
**审核抓到一条只会在 CI 出现的假红**：`ui-fixture.sh` 从**外部**写 `session-meta/`，
而批量 meta 映射有进程内缓存、只有 App 自己的写才失效 ⇒ 列表端点报 `createdBy: null`、
单会话端点却正常（都实测过）。修法是 fixture 末尾一次 `/api/sessions?force=1` 强制重扫。

**§30 已关闭（0.8.217）**：`normalizeTask` 的 `state` 兜底从 `active` 改成 **`paused`**（fail-closed），
并在**真的改写**时打一条 warn（每任务一次）。真机：同一 `nextRunAt` 下三条任务，
「缺 state」「state 写成 `Active`」两条保持 `paused` 且 `lastStatus` 为空，显式 `active` 的那条结算成 `ok`
（顺带跑通了完整成功路径：`recentRuns[0] = {status:"ok", durationMs:22267}`，审计一行无 prompt）。
审核顺带指出还有两处轻微 fail-open（`consecutiveFailures` 兜底 0、`createdBy` 兜底 `hand`），
方向都是"削弱安全网"不是"放开执行面"，记在 §30 里未改。

**§29 已关闭（0.8.218，改文案不改行为）**：`off` 档的说明从「无工具，纯聊天」改成
「无内置工具（记忆与任务提案仍可用）」。**这条条目本身一开始归属就写错了** —— 真正在说谎的是
`components/ChatInput.tsx` 的 `TOOL_PRESET_DESC.off`，不是 `ToolPanel`（后者**没有渲染点**，
主控第一版就改错了地方，审核子 agent 揭出来的，见 §31）。两条断言：一条钉行为
（`getToolNamesForPreset("none") === []` 且 Off 保留能力工具），一条**静态读源码**钉文案
（不许出现「无工具」「纯聊天」），两个方向都做过突变验证。

**§31 已关闭（0.8.219）**：删掉死组件 `components/ToolPanel.tsx`，`ToolEntry` 搬到 `lib/tool-presets.ts`，
`ToolEntryLike` 收成 `Pick<ToolEntry, "name" | "active">`。审核顺手扫出**第二个**死组件
`components/ProjectContext.tsx`（未挂载），记为 §32。

**§32 已关闭（0.8.220）**：删掉 `components/ProjectContext.tsx`（确认**没有**类型消费者，直接删）。
审核 A 补记了一件只有 `git show` 才能反推的事：它原本是侧栏那个可折叠的 **Context** 区块
（SOUL/HARNESS/AGENTS/MEMORY 四件），删掉**没改任何线上行为**（从没挂载），但
**`SOUL.md` / `HARNESS.md` 今天在 UI 里没有入口**（`~/.pi/agent` 不在文件根里，`__soul__` 页签没有生产者）。

**审核 B 做了全仓库扫描（不是逐个 grep，是从入口做可达性）**：396 个在范围文件里
**393 可达 / 3 不可达**，`components/`、`hooks/`、`app/` 其余全部活着；
**文件级死代码已收敛到 `lib/im/` 三个文件（400 行）**，记为 **§33**。
剩下的同类风险降到**符号级**（多余的别名导出、只在定义文件内部用的导出、有 handler 但零调用方的路由），
清单也记在 §33 里 —— 那些要产品决定，不是死代码判定。

**§33 已关闭（0.8.221）**：删掉 `lib/im/{wecom,reply-clean,cancel-commands}.ts`（400 行）。
审核逐项核过：三者零引用（文本级 + 符号级）、剩余 9 个 `lib/im/` 文件无一变孤儿、
`bin/annovibe-im-gateway.js` 对每个被删函数都有等价内联实现（**它是活的，别删**）。
顺带记了 §34（`@types/ws` 因 `wecom.ts` 删除而成了孤儿 devDependency）与一处既有的
`chat_id` 空白处理 drift（gateway 与已删 TS 版不同）。

**下一步**：① §34（删 `@types/ws`，`ws` 运行时依赖不动）；② §25（models.json 跨进程写者互斥，
trigger-based）；③ §26（注释丢失，已接受）。**工作台/定时任务这条线到此收尾。**

## 最近的净收益（0.8.173–0.8.185，细节见 `CHANGELOG.md`，每条都有对应测试）

- **一条坏消息不再白屏整个应用**：流式 content 恒为稠密（`padding` 占位块）+ 每条消息独立错误边界
- **扩展的机器 payload 不再当文案渲染**：`PI_*_JSON:` 分类器（`lib/subagent-widget.ts`）
- **删会话不再撕裂兄弟会话文件**：有界扫描 + 跳过运行中 + 原子写并保留 mode
- **provider 故障说人话**：封闭模板 + 折叠详情，原始载荷只进 `detail`
- **静默失败收口**：`session_detached` 关流、SSE 处理器异常上报、工具进度只发一行、`!cmd` 输出上限
- **会话名字不再丢**：614 个真实会话里 103 个无名 → 有界重读 + 占位符不再当标题（剩 57 个真无 prompt）
- **视觉验证进门禁**：`/smoke` 渲染真实组件（扩展条 / 重试条 / deferred media / trust 横幅）

## 三条必须记住的教训（都是真实事故，不是假设）

1. **测试脚本的目标必须是自己起的进程**。`test:api` 曾不检查端口，`next start` 因端口被占退出后会
   **默默连上别人的实例**并把 fixture 写进它的 agent dir（曾删掉一个托管实例的 `web-auth.json`，
   使其 `/api/sessions` 一度无凭据 200）。现在 `assertPortFree()` 在每次启动前拒绝运行。
2. **`writeFileSync({ mode })` 会被 umask 掩掉**。保住权限位必须 `chmod`；本机 umask `002`、CI `022`，
   所以「本地绿了」不代表权限位对。涉及 mode 的断言必须显式设 umask。
3. **反向对照本身也会错**。把被测变量钉死（例如 `saveBlocked = true`）制造的崩溃与目标无关，那不叫验证；
   断言读整页文本而不是目标元素，也会让旧代码通过。每次改断言都要跑一次反向对照确认它真的会红。

## 下一步从哪开工

**只看 `docs/tech-debt.md`**（每条带现状 / 触发条件 / 验收 / 出处）。

§1/§3/§4/§5 已裁决或已关账；**§20 已关（0.8.189）**；**§21 三处覆盖缺口已关（0.8.193）**；**§22 已关（0.8.192）**。
**截至 0.8.195，唯一未关闭的条目是 §23**（capability ceiling 切 `enforce` 前的 8 项前置）——它不是"可开工的新工作"，而是一个明确的准入清单；新工作来自用户需求，新债从 `docs/tech-debt.md` §24 起。

| 项 | 状态 |
|---|---|
| §1 拆 `ModelsConfig` / `ChatInput` / `useAgentSession` | 裁决：**禁止**为行数拆分，只在功能性改动时顺手搬 |
| §3 ui-smoke 第二步（fork / branch / trust / deferred media） | ✅ 全部完成 |
| §4 bundled devDependencies 审计盲点 | 季度人工复核（上次 2026-10-31，未到期） |
| §5 models.dev 价格目录 | 明确不做（产品决定） |
| §7 / §14 / §16 / §17 / §18 / §19 | ✅ 已关账 |
| §20 子 agent 观察层：三条已知限制 | ✅ 已关闭（0.8.189） |
| §21 子 agent 观察层：三处覆盖缺口 | ✅ 已关闭（0.8.193） |
| §22 P1 控制面的两处「未执行 / 未覆盖」 | ✅ 已关闭（0.8.192） |

`docs/roadmap-0.9.md` 已 **CLOSED**（A–G 全部完成），仅作历史施工图；不要从它开工。

### 当前唯一待产品决定的事

侧栏里有 **57 个完全没有 user 消息的会话**（只切过模型 / subagent 通知 / fork 出来的空壳）。
它们现在显示「未命名会话」。隐藏它们会改变侧栏语义、也可能让 fork 链少节点，所以**没有动**。
要动的话，先在 `docs/tech-debt.md` 立一条（含触发条件与验收），并想清楚 fork 子节点怎么显示。

## 先读（按顺序）

1. `AGENTS.md` —— 架构、陷阱、发版规则
2. `docs/prompts/00-context-primer.md` —— 每个新 session 开场读一次
3. `docs/tech-debt.md` —— 当前债务。**§23 是唯一未关闭的缺陷类条目**（capability ceiling 切 `enforce`
   前的 8 项前置，默认仍是 `dry-run`）；§1/§4/§5 是裁决或例行项、§14 已修复 6/7，它们不算未关闭条目
4. `docs/adr/0001`–`0005` —— 文件/请求边界、项目信任、SSE 与上下文载荷、API 凭据、Host 白名单

## 已完成的大块内容（作为地图，不要再重做）

### Phase 0 — 安全边界

- 文件系统统一白名单：`lib/file-access.ts` + `lib/path-security.ts`（已存在路径走 realpath，新路径查最近存在祖先），
  覆盖 `/api/files`、`/api/file-tree/*`、`/api/file-watch`、`/api/images/upload`
- Host / Origin 两道门：`lib/request-security.ts` + `proxy.ts`（ADR-0005：Origin 永不放宽，Host 白名单
  只在「没有别的门」时强制）
- 项目信任：`lib/project-trust.ts` + `/api/project-trust` + `ProjectTrustBanner`（`bindExtensions()` 在自定义
  prompt 之前执行）
- `models.json` 原子写（`lib/atomic-file.ts`）、API-key 删除时校验 credential type

### Phase 1 — 正确性与性能

- `entryIds` 与 `custom_message` / `branch_summary` / `bashExecution` 对齐（`lib/session-reader.ts`）
- SSE delta-only：`lib/agent-event-wire.ts` + `lib/streaming-message.ts`（+ `padding` 稠密约束）
- 工具执行进度：`tool_execution_update` 只发一行 `progress`
- 模型缓存 / `enabledModels` / capability-driven provider 列表
- thinking / toolResult 图片延迟加载：`lib/context-deferral.ts` + `/api/sessions/[id]/media`
- prompt recovery、per-session draft、queued messages、`clear_queue`、preflight admission

### Phase 2 — 扩展生态

- Extension UI 桥接（dialogs / notify / status / widget / setEditorText / `extension_ui_response`），
  `components/ExtensionUi.tsx`；**机器可读 widget（`PI_*_JSON:`）必须先分类，绝不直接渲染**
- 动态斜杠命令（extension / prompt / skill，dormant 标记）
- 插件管理：`/api/plugins` + `PluginsConfig`

### Phase 3 — UX

- `@` 文件补全（`lib/file-fuzzy.ts` + `/api/file-index`）、本轮写入文件（`lib/turn-written-files.ts`）
- 工作区记忆（`lib/workspace-memory.ts`）、会话导出 HTML、`!` / `!!` shell、浏览器通知
- 文件 tab 滚动/模式保持（`lib/file-viewer-state.ts`）

### 会话规模（0.9 G）

窗口分页（`limit`/`offset` + replace / keep-append）、树投影、流式 markdown 前缀、尾部冷读骨架缓存。
细节见 `AGENTS.md` 的「Large sessions」与 `docs/session-scale.md`。

## 通用约束

- **不要在日常开发时运行 `next build`**（会污染 `.next/`，破坏正在跑的 dev）；发版前才构建。
  验证浏览器门禁时用**隔离副本**（`git worktree` 或 `rsync` 副本 + 独立端口），先确认端口空闲。
- 日常验证只用：`tsc --noEmit`、`npm run lint`、`npm test`。
- 不要自行 bump 版本或发版，除非用户明确要求；发版流程见 `AGENTS.md` 的 Release Rules。
- 新增文件系统 API 必须走 `lib/file-access.ts`，不要写 route-local `startsWith`。
- 新增 SSE 事件必须先经过 `lib/agent-event-wire.ts` 的投影思路，避免把完整快照塞进每个 delta。
- 上下文入口的语义（`custom_message` / `branch_summary` / `bashExecution`）必须与 `entryIds` 对齐。
- 项目级资源（extensions / skills）必须经过 project trust。
- 修改 extension 绑定顺序时，记得重新应用自定义 system prompt。

## 提示词文件

| 文件 | 用途 |
|---|---|
| `docs/prompts/00-context-primer.md` | 新 session 开场读一次（**唯一每次都要读的**） |
| `docs/prompts/03-regression-verification.md` | 大改后的回归验证 |
| `docs/prompts/04-release.md` | 发版流程（按 `AGENTS.md`） |
| `docs/prompts/01`·`02`·`05`–`11` | **已完成/已关闭**，仅作历史，不要照着开工 |

`docs/archive/` 是已完成或已废弃的设计稿，**只作历史参考，不要从中实现**（见 `docs/archive/README.md`）。
