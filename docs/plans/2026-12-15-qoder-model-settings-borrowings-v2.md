# Qoder 模型设置 UI 借鉴方案 v2

- 日期：2026-12-15
- **取代 `2026-12-15-qoder-model-settings-borrowings.md`（v1 不再作为实现依据）**。审核同日、对照源码逐条核实。
- 来源规格书：`docs/reviews/qoder-model-settings-ui-spec.md`（Qoder CN 0.6.2，asar 提取 + 实测）
- 基线：AGENTS.md 记 `0.8.229`（`npm test` 1599 / `test:api` 141 / `smoke:ui` 108），
  `package.json` 已在 `0.8.230`（`4b7c8a4`）；**工作树另有一批未提交的模型面板改动**
  （`components/ModelWizard.tsx`、`lib/model-wizard.ts`、`lib/model-presets.ts` 等为 `??`/`M`，
  `git status` 可见）——P2 就建立在它们之上，见 §7。
- 状态：**P1/P2/P3 已实施并随 v0.8.231 发布**；**P4a + P4b 已实施并随 v0.8.232 发布**
  （2026-12-17，tag `28746f8`）。
  P4a/P4b 已在 `docs/tech-debt.md` §64/§65 立档
- **复审修正（2026-12-15 第二轮，已折入正文）**：A. `loadError` 不得一律 `config-invalid`
  （瞬态 `Availability refresh:` 错误复用 `models-config-diagnostic` 判据，见 P1）；
  B. 向导第三步**重入只重测 pending/fail**，pass 按 id 保留，避免重复计费（见 P2）；
  C. banner 抑制条件是 `merged === latest && dropped 为空`，dropped 报告永不被吞（见 P3）。
- 证据口径：本文所有「现状」均于 2026-12-15 对照源码核实，标注文件与行号；
  规格书自身有 14 项未核实（其 §9），**只借鉴行为设计，不搬运其常量与目录快照**。

---

## 0. v1 → v2 改了什么（审核结论）

| v1 | v2 为什么改 |
| --- | --- |
| P2 现状「批量导入 N 个模型只能逐个点」；方案要「不自动触发、添加始终可用、加逐行徽章」 | **与当前 `ModelWizard` 相反**：`components/ModelWizard.tsx:66` 第三步标题就是「校验并添加」，`:202-205` 进入即自动跑 `runTests`，`:424-447` 已有逐行徽章与「跳过校验直接添加」出口，`:217` 校验**默认阻塞**添加。v2 撤回 v1 的两条「刻意差异」，只保留四条真实缺口：并发上限 / 取消 / 结果步移除失败行 / Discover 校验 |
| P3 只对 `config` 做三向合并 | 漏了编辑器随 PUT 提交的**四张意图旁表**（`headerRemovals` / `apiKeyFrom` / `modelIdFrom` / `apiKeyRemoved`），而 `headerRemovals` 是服务端 PUT「省略 = 沿用磁盘原值」语义下**唯一**的删除通道——三方合并保留「draft 删了键」却丢掉墓碑，下次保存 header 会原样复活。v2 把旁表并入合并输入/输出（重建 + `dropped` 报告） |
| P3 兜底「退回整份重载 + 永不静默吞草稿」 | 自相矛盾：整份重载就是吞草稿。v2 改为 fetch / merge 失败即**保留草稿、只报错**，丢弃必须是用户显式点击 |
| P3 规则表缺格 | 补：draft 删 / latest 改（**修改胜**，复活并进 `replaced` 报告）；`models[]` 按 id 的合并粒度；header / apiKey 的**值层** latest 恒为脱敏空串，不存在值冲突、冲突只在键存在性上；409 后同步 `apiKeyConfigured` / `headersConfiguredProvider` / `configError` / `configNotice` |
| P3 验收「fixture 外部改文件 → 保存 → 409」 | 改用既有 `MODELS_CONFIG_API` route mock（`scripts/ui-smoke.mjs:1768,1860+`），不污染 fixture（tech-debt §16 的「不 PUT 真盘」惯例） |
| P1 未区分 `loadError`、未写 429+配额、未交代 `publicModelTestError` 去留、「400 + responses 事件特征」无样本 | `Invalid models.json schema: …apiKey…` 会被 `invalid.*key` 误判成 `auth` → 单独 `config-invalid`；`lib/provider-error.ts:167` 的 `PRE_STATUS_KINDS` 注释明写「配额耗尽也回 429」→ 加 pre-status `quota`；删 `publicModelTestError` 及其测试（`lib/api-error-message.test.mjs:54-68`）在同一提交完成迁移；去掉无样本判据；复用 `statusFromProviderError()`（`lib/provider-error-message.ts:21`）；加 `server-error`（5xx）避免 `unknown` 吞掉常见失败 |
| P2 验收「fixture 假 provider 已有」 | `scripts/ui-fixture.sh:74-94` 的 baseUrl 是 `https://example.invalid/v1`（RFC 2606 不可路由），只能出**失败**徽章；要断言通过 / 混合徽章得在 smoke 里起本地 stub。向导目前**零** smoke 覆盖（HANDOFF 2026-12-06 批次注明） |
| §5「滑块会绕过 MIN_CONTEXT_BUDGET」 | 标尺用错：滑块对应 `ModelEntry.contextWindow`（`components/ModelsConfig.tsx:852` 已可任意填），与会话级 `contextBudget` 是两条线。v2 改用「目录常量 vs 任意数值」的理由 |
| 基线只写 `0.8.229` | 漏记工作树有未提交的模型面板批次（向导是 `??` 文件）；P2「独立提交、独立可发布」的前提不成立，见 §7 |

---

## 1. 裁决总表

| # | 规格书条目 | 裁决 | 落点 |
| --- | --- | --- | --- |
| P1 | S5 校验失败错误码 → 可行动文案 | **借鉴（缺陷级）** | `/api/models-config/test` 失败分类 |
| P2 | S5 批量逐模型校验 + 失败行可移除 | **借鉴（功能，重写为四条真实缺口）** | ModelWizard / Discover 结果页 |
| P3 | S8 保存冲突后「有效修改保留」 | **借鉴（UX，补齐意图旁表）** | ModelsConfig 的 409 恢复路径 |
| P4a | S3 显式「无需鉴权」复选框 | 候选债务 | 本地免鉴权端点场景 |
| P4b | S1/S8 模型可见性开关 | 候选债务 | `enabledModels` 的可视化写入口 |
| — | S9 详情浮层内思考强度即时保存 | **不借鉴（违反 invariant）** | 见 §5 |
| — | S8 上下文窗口滑块（200K/400K/1M） | **不借鉴（目录常量）** | 见 §5 |
| — | 计价倍率 / 负载点 / 错峰活动 / 团队目录 / 移动联名 | 不适用（BYOK，无 Credits） | — |
| — | 留空沿用 Key、脏关闭确认、思考三态提示、目录失败不缓存 | 已覆盖 | 见 §6 |

---

## P1. Test 失败分类：从「Model test failed」到可行动文案

### 现状（核实于 2026-12-15）

- `lib/api-error-message.ts:64-67`：`publicModelTestError()` 只有两个出口——
  `Stream ended without finish_reason` → Responses API 错配长文案；**其余一律**
  `MODEL_TEST_FAILED = "Model test failed"`。401（key 错）、404（Model ID 错）、
  连接拒绝（baseUrl 错）、429（限流）在 UI 上是同一句话。
- `app/api/models-config/test/route.ts`：`status` 已由 `completeSimple` 的 `onResponse` 采集
  （pi-ai 的 openai-completions / openai-responses / anthropic 在 **error 响应**上也会回调
  `onResponse`，见其 `onErrorResponse`），但只随 `stopReason: error` 与 `catch` 两条分支回传；
  `loadError`、`No API key found for "…"`、`Model not found: provider/model` 三条分支没有 `status`。
  失败响应 `{ ok:false, error, status?, latencyMs? }`。
- `components/ModelsConfig.tsx:637-648` `testSummary` 渲染 `Failed · {latency}ms · HTTP {status} · {message}`。
- 对照：**运行时**错误已有完整分类（`lib/provider-error.ts`：closed template + actionHint +
  detail 折叠，retryable 仅是渲染提示、重试策略归 SDK）；同一个文件 `:167` 的 `PRE_STATUS_KINDS`
  注释写明一条实测坑：**配额耗尽的账户也回 429**，只看状态会把「永远不会成功」说成「自动重试」。
- 已有测试钉住旧出口：`lib/api-error-message.test.mjs:54-68`。
- `lib/provider-error-message.ts:21` 的 `statusFromProviderError()` 是 dependency-free 的
  `${status}: ${body}` 解析（pi 的错误串格式），可直接复用。

### 方案

1. 新建纯模块 `lib/model-test-error.ts`（只依赖 `./provider-error-message.ts`，两者都
   dependency-free，`npm test --experimental-strip-types` 可直接加载）：
   `classifyModelTestError(raw: string, status?: number): { code: ModelTestErrorCode; message: string; actionHint?: string }`。
   闭集（11 个；每条都给「判据」与「下一步」）：

   | code | 判据 | 文案要点 |
   | --- | --- | --- |
   | `config-invalid` | **只由 `loadError` 分支调用**（models.json 本身加载/校验失败），不进 probe 分类器 | 当前 models.json 格式或字段不合法，先修正配置文件再重试 |
   | `no-credentials` | 路由既有的 `No API key found` / `No API key for provider` | 填写 Key 或配置 headers |
   | `quota` | **pre-status**：`insufficient_quota` / `quota exceeded` / `exceeded your current quota` / `billing` / `credit balance`（判据照抄 `lib/provider-error.ts` 的 `quota` 规则） | 账户余额或套餐不足，不是限流——去检查计费 |
   | `protocol-mismatch` | **pre-status**：既有 `Stream ended without finish_reason`（唯一有实测样本的判据；v1 的「400 + responses 事件特征」没有样本，**先不做**） | 沿用现有长文案（已可行动） |
   | `auth` | 401 / 403；`invalid.*key` / `unauthorized` / `forbidden` | Key 无效或过期，检查后重试 |
   | `model-not-found` | 404；`model.*not.*(found\|exist)` | 确认 Model ID **与 baseUrl 路径**（少 `/v1` 也回 404）一致 |
   | `endpoint-unreachable` | 无状态；`fetch failed` / `ECONNREFUSED` / `ENOTFOUND` / `EAI_AGAIN` / `socket hang up` / `certificate` | 检查 baseUrl、代理与证书 |
   | `rate-limited` | 429（在 `quota` 之后） | 稍后重试 |
   | `server-error` | 500 / 502 / 503 / 504 / 520 / 522 / 524 / 529 | 端点暂时不可用，稍后重试（保留 HTTP status） |
   | `timeout` | 408；`/\babort(ed)?\b/` / `Test timed out` | 20s 超时，检查网络或端点负载 |
   | `unknown` | 其余 | 通用失败；`status` 仍随响应回传，**原文永不回传** |

   判定顺序（与 `provider-error.ts` 同构，写进模块头注释并被测试钉住）：
   `pre-status`（quota / protocol-mismatch）→ `status` 映射 → 消息模式兜底 → `unknown`。
2. 路由接入（`app/api/models-config/test/route.ts`）：
   - `stopReason: error/aborted` 与 `catch` 两条分支 → `classifyModelTestError(raw, status)`；
     响应**追加** `code` / `actionHint`（additive，老客户端不受影响），`error` 换成分类后的闭合模板。
   - `loadError` 分支**不**把 models.json 的 schema 错误喂给 probe 分类器（pi 的
     `Invalid models.json schema: …apiKey…` 会被 `invalid.*key` 误判成 `auth`），但也**不一律**
     `config-invalid`：`getError()` 可能带瞬态 `Availability refresh:` 尾巴（网络），先复用
     `lib/models-config-diagnostic.ts` 的 `AVAILABILITY_MARKER` 判据切分——file-level /
     provider-composition → `config-invalid`；纯瞬态 → `endpoint-unreachable`。
     把网络瞬态说成「配置文件不合法」会把用户引向错误动作（复审修正 A）。
   - `No API key found for "…"` → `no-credentials`；`Model not found: provider/model` →
     `model-not-found`（文本换成闭合模板，不再拼 provider/model，避免出现一半黑一半白的文案）。
   - 请求形状 400（`providerName is required` 等）保持原样，那是调用方 bug 不是探测结果。
   - 原始错误串**不下发**——沿用现行保密裁定（undici 非法 header 异常会把 header 值拼进 message，
     见 test 路由 catch 注释）；调试走既有 `ANNOVIBE_VERBOSE_ERRORS=1` 的 `detail` 通道，不另开旁路。
3. 旧符号处理（**同一提交**）：删除 `lib/api-error-message.ts` 的 `MODEL_TEST_FAILED` /
   `publicModelTestError` / `MODEL_TEST_RESPONSES_API_MISMATCH`（长文案移入
   `lib/model-test-error.ts` 的 `protocol-mismatch` 模板）；更新 `lib/api-error-message.test.mjs:54-68`
   （「泄密串 → 固定句」的断言迁到新测试文件，改为「`message`/`actionHint` 绝不含原文」）。
4. `ModelDetail`：`testState` 增加 `code?` / `actionHint?`；失败摘要显示 `message · actionHint`
   （有 actionHint 时），`status` / `latency` 照旧，`title` 保留完整串。
5. **边界**：不动 `lib/provider-error.ts` 的运行时表——两张表服务不同 surface
   （test 是一次性探测，无重试语义），共享的只有「闭模板 + 行动提示」的哲学与 `statusFromProviderError()`
   这个解析 helper；**不**复用 `classifyProviderError()` 本体（它的 `unknown` 保留清洗过的原文，
   与 test 路径「绝不下发原文」的裁定相反）。

### 验收

- `lib/model-test-error.test.mjs`：
  - 每个 code ≥1 例 status 判据 + ≥1 例 message 兜底（**真实捕获格式**：`${status}: ${body}`、
    `Connection error.: fetch failed: connect ECONNREFUSED …` 之类，不手编）；
  - `429 + insufficient_quota` → `quota` 而非 `rate-limited`（pre-status 顺序）；
  - `Invalid models.json schema: …apiKey…` 喂给 probe 分类器 → **不是** `auth`；
  - `loadError` 纯 `Availability refresh: …` → `endpoint-unreachable` 而非 `config-invalid`；
  - `Stream ended without finish_reason` 在 400 / 无状态两种入参下都 → `protocol-mismatch`；
  - 「绝不回传原文」守卫：raw 里埋金丝雀串，`message` + `actionHint` 都不含它。
- **接线证明**（项目惯例：单测只证明纯函数，探针证明路由真的调了它）：
  `scripts/api-smoke.mjs` 新增 2 条（已有 `http.createServer` 临时端口手法，`:73,409`）：起本地假端点，
  (a) 返回 401 + 金丝雀串 → 断言 `code === "auth"` 且响应不含金丝雀；
  (b) 返回 429 + `insufficient_quota` body → 断言 `code === "quota"`（钉住 pre-status 判据的接线）。
  负控：删掉路由里的分类调用（回退成固定句）→ 恰好这两条变红、单测全绿。
- 门禁：tsc / lint / `npm test` / `test:api` 全绿；改了 `ModelsConfig.tsx` →
  生产构建 `smoke:ui`（本包不新增 UI 断言，计数不变）；计数变化同步
  `AGENTS.md` / `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` 同一提交。

规模预估：纯模块 ~180 行 + 测试 ~200 行 + 路由 ~25 行 + 摘要 ~15 行 + 探针 ~60 行。

---

## P2. 批量逐模型校验（Wizard / Discover）：四条真实缺口

### 现状（核实于 2026-12-15，对照工作树的未提交向导）

- `components/ModelWizard.tsx`（**未提交**）三步：`STEP_TITLES = ["添加模型","配置模型能力","校验并添加"]`
  （`:66`）。进入第三步 `enterStep3` **自动**调用 `void runTests(drafts)`（`:202-205`）。
- `runTests`（`:175-198`）：`Promise.all` **全并发**（G1）；无 `AbortController`，关窗 / 返回上一步后
  在飞请求继续跑、继续计费（G2）。每模型一次真实 completion（16 tokens）。
- 闸门与徽章**已存在**：`canAdd = mergePreview.added > 0 && (allPassed || skipValidation) && !anyTesting`
  （`:217`）；逐行状态徽章（`:424-446`）；「跳过校验直接添加」复选框（`:447`）；「重新校验」（`:467`）。
- 失败行移除：只有配置步（step 1）折叠区里的「移除该模型」（`:411`），**结果步没有**（G3）——
  剔除失败行必须退回上一步。
- `DiscoverModelsDialog`（`components/ModelsConfig.tsx:1422+`）：只有发现 + 勾选导入，
  **没有任何测试**（G4）；`importSelected` 只按 id 与已有 models 合并。
- 凭据回填：test 路由按 `providerName` 读磁盘补空值，**请求体非空值优先**
  （`withStoredSecrets` / `mergedHeaders`）——向导把刚输入的 apiKey 随请求体带上即可测
  **尚未落盘的新 provider**，明文不落盘、不进响应（现状核实，成立）。
- 注意：`ModelWizard.tsx` / `lib/model-wizard.ts` / `lib/model-wizard.test.mjs` 均为工作树未提交文件
  （`git status`），且向导目前**零** `smoke:ui` 覆盖（`docs/NEXT-SESSION-HANDOFF.md` 2026-12-06 批次注明）。

### 方案（只做四条缺口；**撤回 v1 的两条行为变更**）

1. 新建纯模块 `lib/model-batch-test.ts`（零 value import；事件序列同 `agent-event-model` 手法）：
   状态 `{ [id]: pending | testing | pass | fail(code) | aborted }`；
   `createBatchQueue({ concurrency: 2, run(id, signal) => Promise<Verdict> })` →
   `{ start(ids), retestFailed(), abort(), subscribe(cb) }`。
   并发上限 **2**（对端点限流的保守值）；幂等重跑只重测 `fail`/`pending`；取消后丢弃在飞结果、
   不再启动新 id。
2. `ModelWizard` 接入：
   - `runTests` 改走队列；组件持有 `AbortController`，`onClose`、返回上一步、重新校验、unmount 时 abort。
   - **保留**「进入第三步自动跑」——一次点击「校验并添加」本来就是用户动作，且已有
     「跳过校验直接添加」出口；不改成 v1 写的「点『校验全部』才跑」（多一次点击，与已落地设计冲突）。
   - **重入语义（复审修正 B）**：退回上一步再前进时只重测 `pending`/`fail`，`pass` 按 id 保留
     （现状 `enterStep3` 无条件全量重置 = 改一个能力字段就重新计费 N 次）；「重新校验」按钮
     才全量重测。连接字段（baseUrl/api/apiKey）变更的失效路径已由 `enterStep2` 重建 drafts
     并重置 tests 覆盖，不需额外处理。
   - **保留**现有闸门（`allPassed || skipValidation`）——**不**改成「添加始终可用」；
     放开闸门是产品决定，不随本包夹带（要放开请单独评审）。
   - 结果步每行加「移除」按钮（复用配置步的移除 reducer，从 `drafts` 剔除并清理 `tests`，
     `mergePreview` 是 `useMemo` on `drafts` 会自动重算）；失败行与通过行都可移除，失败行是主用途。
   - 行徽章复用 P1：`失败 · <classify 的 message>`，`title` 带 `actionHint`。
3. `DiscoverModelsDialog` 复用：抽出行徽章为共用组件；结果列表加「校验所选（可选）」按钮，
   走同一 `lib/model-batch-test.ts`；不跑校验时的导入行为**不变**（不阻塞、不自动触发）。
   目标 provider 名沿用既有 `targetProviderName` 认亲逻辑（`:1497-1499`）。
4. 关闭 / 取消 → abort 全部在飞请求；结果只存内存，不落盘。
5. 不新增服务端路由：N 次客户端编排调用既有 `/api/models-config/test`。
   不做服务端批量端点（避免临时 models.json 多模型化带来的凭据合并复杂度，先证明需求）。

### 验收

- `lib/model-batch-test.test.mjs`：最大同时在飞 == 2；取消后无新启动且结果被丢弃；
  失败重跑只重测 fail；**重入保留 pass**（start 携带既有 verdicts 时 pass 不重测）；
  全通过；混合结果；空列表；重复 `start()` 幂等。
- `smoke:ui` 新增 2 条（**前提修正**：fixture 的 `https://example.invalid/v1` 是 RFC 2606
  不可路由地址，只能出**失败**徽章；要断言通过 / 混合徽章，在 `ui-smoke.mjs` 内起一个本地 stub
  `http.createServer` 返回合法 OpenAI chat completion 响应，test 路由不限制 loopback，可行）：
  (a) 向导第三步逐行徽章渲染（失败徽章 + stub 的通过徽章）；
  (b) 结果步移除失败行后，「添加」经 `onImport` 注入的 `models[]` 不含该 id。
  这是向导的**第一批**浏览器断言。
- 负控：把 `concurrency` 改回无上限 → 「最大同时在飞 == 2」变红；去掉结果步的「移除」按钮 →
  smoke (b) 变红。
- 门禁同 P1；P2 的失败文案依赖 P1 的 `code` 表，**P1 先落地**。

规模预估：纯模块 ~170 行 + 测试 ~200 行 + 向导/Discover UI ~220 行 + smoke stub+断言 ~80 行。

---

## P3. 保存冲突（409）后的草稿保留恢复

### 现状（核实于 2026-12-15）

- `components/ModelsConfig.tsx:2105-2112`：PUT 返回 409 时 `setSaveError(...)` +
  `applyLoadedConfig(await fetchModelsConfig())`——**整份重载为磁盘最新，用户本次全部编辑丢失**。
  `applyLoadedConfig`（`:1783-1806`）同时**清空**四张意图旁表与 `freshProviderNames`。
- 服务端 revision fence 本身是刻意设计（`lib/models-config-write.ts:178` → `409 MODELS_CONFIG_CONFLICT`），**不动**。
- 编辑器随 PUT 提交的**意图旁表**（`components/ModelsConfig.tsx:1700-1750`，纯逻辑在
  `lib/models-config-credential-draft.ts`）：
  - `headerRemovals`（墓碑）——服务端 PUT「省略 = 沿用磁盘原值」，墓碑是**唯一**删除通道；
  - `apiKeyRemoved`（删内联 key 的墓碑，同上）；
  - `apiKeyFrom`（provider 改名 → 按旧名回取磁盘凭据，否则改名即丢 key）；
  - `modelIdFrom`（改 model id → 按旧 id 回取 model 级 headers，丢了不可恢复）；
  - `freshProviderNames`（纯 UI 提示）。
- `latest` 来自 `GET`，agent 的 `apiKey` 与 header **值**全部脱敏为 `""`（键保留）——
  所以值层不存在「latest 改了值」的冲突，冲突只在**键的存在性**与结构上。

### 方案

1. 新建纯模块 `lib/models-config-conflict-merge.ts`：
   `mergeConfigAfterConflict({ base, draft, latest, intents }) → { merged, kept, replaced, dropped, intents }`
   （`kept` / `replaced` / `dropped` 都是 `Change[]`，供 banner 展示）。
   三方合并，粒度与规则是**闭集**：

   **粒度**：`providers` 按名 → provider 字段逐项；`models[]` **按 id**（entry 级）；
   `modelOverrides` / `headers` 按键。

   **config 规则**：
   - draft 未改（== base）→ 取 latest（无条件；含 latest 新增的 provider/model）。
   - draft 改了、latest 该字段仍 == base → **保留 draft**。
   - draft 与 latest 都改了同一字段 → latest 胜，进 `replaced`。
   - latest 删除（结构删除）→ latest 胜，draft 对该条目的编辑进 `replaced`（**不复活**已删条目）。
   - draft 删除、latest 未改 → **保留删除**。
   - draft 删除、latest 改了同一条目 → **修改胜**（不丢另一标签页的修改；条目复活，删除进 `replaced`）。
   - 凭据字段特殊：`apiKey` / header 值 latest 恒为 `""`；draft 非空明文才算编辑，
     空值不是「改成了空」；合并结果绝不把 latest 的脱敏 `""` 当冲突方。
     header 的**键存在性**按上面规则合并（draft 删键 + latest 未改 → 保留删除）。
   - `models[]` 顺序：latest 的存活条目保持原序，draft 新增的按 draft 顺序追加。

   **意图旁表规则**（各一条，产出重建后的 `intents` 与 `dropped`）：
   - `headerRemovals`：保留条目需「provider/model 仍在 `merged`」且「该 header 键仍在 `latest`
     （值键存在）」；latest 已删掉该键 → 目标已达成，drop（不算冲突）。
     保留的墓碑随下一次保存提交，**删除才真的生效**。
   - `apiKeyRemoved`：保留条件 = provider 在 `merged` 且 `latest.apiKeyConfigured[provider] === true`
     （否则目标已达成）。
   - `apiKeyFrom`：保留条件 = 旧名仍在 `latest`、新名不在 `latest`、新名在 `merged`；
     否则 drop 并进 `dropped`（改名后凭据回取不到，banner 要提示）。
   - `modelIdFrom`：保留条件 = provider 在 `merged`、新 id 在 `merged.models`、旧 id 仍在
     `latest` 该 provider 的 `models[]`；否则 drop 并进 `dropped`。
   - `freshProviderNames`：不合并，按 `merged` 与 `latest` 重算（`merged` 有、`latest` 没有）。
2. 409 分支改为（`components/ModelsConfig.tsx:2105-2112`）：
   `fetchModelsConfig()` → merge（`base` = `baselineConfigRef.current`，`draft` = `config`，
   `latest` = GET 结果，`intents` = 四张状态）→ 写回：
   - `config = merged`（含用户输入的明文 apiKey / header 值；保存后由既有 `blankSecretsForBaseline` 清）；
   - `baselineConfigRef` / `savedSnapshotRef` = latest；`revision` = latest.revision；
   - 派生状态同步自 latest：`apiKeyConfigured`、`headersConfiguredProvider`、`configError`、`configNotice`；
   - 重建四张旁表 + `freshProviderNames`。
   banner：`磁盘配置已更新：保留 N 处改动，M 处被新配置替换`（M>0 时展开逐条；
   `dropped` 非空另起一行说明「改名 / 删除有 K 项无法保留」）。banner 抑制条件是
   **`merged === latest && dropped 为空`**（复审修正 C：改名/删除意图被 drop 与 config
   是否相等无关，「凭据回取不到了」必须始终告知）。dirty 状态自然成立（merged ≠ latest 时），
   用户确认后再保存。
3. 失败兜底（**不再静默丢草稿**）：`fetchModelsConfig()` 失败或 merge 抛错 → **保留编辑器现状
   （草稿还在）**，只设 `saveError`；用户可再次点击保存重试。若确要丢弃，必须是用户显式点击
   「重新载入（放弃本次改动）」按钮（复用 `handleReload` 并带上 confirm），绝不自动执行。
4. 服务端零改动（fence 不碰；合并结果经既有 PUT 落盘，凭据按既有 merge 语义处理）。

### 验收

- `lib/models-config-conflict-merge.test.mjs`：上表**每条规则** ≥1 例，另加：
  - 端到端序列「两个标签页各改一个 provider，后保存者保留自己的改动」；
  - 「同一 provider 下两条 model 各改一条」——钉住 `models[]` 的 id 粒度；
  - latest 删条目 vs draft 改条目（不复活）；draft 删条目 vs latest 改条目（修改胜 + report）；
  - 凭据空值不算编辑；header 值层 latest 恒 `""` 不制造冲突；
  - 四张旁表的保留 / drop 各 ≥1 例，且重建后的 `headerRemovals` 指向仍存在的键
    （证明「保留的删除」下次保存真的生效）；
  - 合并结果里 draft 没动的 header 键不得被删、没动的 provider 不得消失；
  - `merged === latest` 但 `dropped` 非空 → banner 仍出现（复审修正 C 的负控点）。
- 服务端零改动：`lib/models-config-write.test.mjs` 原样全绿。
- **接线证明**（`smoke:ui` 1 条，用既有 `MODELS_CONFIG_API` route mock，`scripts/ui-smoke.mjs:1768,1860+`）：
  GET 返回配置 A → 改一个字段点保存 → PUT 被 mock 成 `409 MODELS_CONFIG_CONFLICT` →
  随后 GET 返回 latest B（另一 provider 改了）→ 断言 banner 文案出现、编辑器仍含本次改动、
  且再次保存时 PUT 请求头带上了**新** revision。不写真盘（tech-debt §16 惯例）。
  负控：把 409 分支改回 `applyLoadedConfig(latest)` → 恰好这条变红。
- 门禁同 P1。

规模预估：纯模块 ~260 行 + 测试 ~300 行 + 组件分支 ~80 行 + smoke ~60 行。

---

## P4. 候选债务（已起草为 `docs/tech-debt.md` §64/§65，待触发）

### P4a. 显式「无需鉴权」—（已实施，2026-12-15；详见 `docs/tech-debt.md` §64）

- **现状**：apiKey 支持 ENV_VAR / !shell-command / 字面量；test 路由对无 key 无
  headers 的配置直接回 `No API key found`。本地免鉴权端点（ollama / vllm 类）
  没有一等表达方式。
- **触发条件**：用户实际提出免鉴权本地端点需求（先核实 pi 侧是否接受占位 key——
  若 pi 本身要求非空 apiKey，此事在 SDK 层，不在 UI 层）。
- **验收草案**：显式勾选后 test/save 走通且 models.json 落盘形状经 pi 加载验证。
- **出处**：规格书 S3 字段 4；本次评审。
- 注意：**不借鉴**「改连接强制重填 Key」——我们按 provider 名沿用凭据对中继切换
  是期望行为（`models-config-secrets` 语义），强制重填是倒退。
- **实施结果（2026-12-15）**：核实结论是 pi 没有免鉴权模式（`getClientApiKey` 要求非空 key
  或 authorization header；`authHeader` 只管 Bearer 形状）→ 复选框写占位 key
  `NO_AUTH_PLACEHOLDER_KEY = "unused"`（`resolveWizardApiKey`，向导步骤①）；契约测试
  `lib/no-auth-key-contract.test.mjs` 2 例 + 单测 1 例 + smoke 2 条（负控已做）。
  契约测试第二例（无 key → `getAuth()` undefined）是未来 pi 若支持真免鉴权的报警器。

### P4b. 模型可见性开关（enabledModels 的可视化） —（已实施，2026-12-15；详见 `docs/tech-debt.md` §65）

- **现状**：`enabledModels` 是 glob/fuzzy 文本（`lib/model-scope.ts`），普通用户
  不可发现；不匹配 pattern 回退全量并返回 `modelScopeWarnings`。
- **触发条件**：用户反馈「隐藏某些模型」需求 ≥1 次真实出现。
- **设计难点（做之前必须回答）**：开关列表 ↔ glob 的双向映射；「至少保留一个可见
  可用模型」约束（Qoder S8 有此约束，值得照搬）；写入目标是 settings.json 而非
  models.json，需要自己的原子写与失效路径（`invalidateModelsCache()`）。
- **验收草案**：开关写盘后 `/api/models` 列表一致；全关被阻止；glob 手改后开关态
  正确反映。
- **出处**：规格书 S1/S8；本次评审。
- **实施结果（2026-12-15）**：`lib/model-visibility.ts`（物化为显式列表 + 保留 pin；全关拒）；
  `GET/PUT /api/models/visibility` + `lib/models-load.ts` 抽离；`ModelVisibilityDialog` 从
  模型菜单「模型可见性…」打开；15au ×6 + smoke ×2 + 两个负控（删 invalidate / 断接线）。
  设计难点的裁定：**物化并告知**（不保留 glob）；项目级 enabledModels 覆盖时 409。

---

## 5. 明确不借鉴（防回潮清单）

| 条目 | 理由 |
| --- | --- |
| S9 模型详情浮层内「思考强度即时保存」 | 违反「Thinking has ONE entry point（context ring）」裁定（`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §7；`ComposerModelMenu.tsx` 头注释明文禁止）。两个入口 = 两个状态面，0.8.204 刚清理过。若日后做 hover 详情卡，只放描述/limits，强度链接到 ring panel。 |
| S9 触发器上的强度后缀 + 即时保存 | 同上，thinking 状态面唯一。 |
| S8 上下文窗口滑块（200K/400K/1M 刻度、排除 128000） | 那是 Qoder 的**目录常量**。我们这边的 `ModelEntry.contextWindow` 已经可填任意数值（`components/ModelsConfig.tsx:852`，向导/编辑器都有），默认值来自目录（`catalog-model-fallback`）；抄刻度只会收窄可填值，是倒退。**注意**：这与会话级 context budget（`lib/context-budget.ts`，只缩不涨、`MIN_CONTEXT_BUDGET = 32768`）是两条线，别拿它当论据（v1 的错）。 |
| 倍率 / 负载点 / 错峰倒计时 / 免费徽章 / 团队目录更新（S7）/ 移动联名 | annovibe 是 BYOK：无 Credits、无排队、无团队目录。整块不适用。 |
| S9 模型更新提醒圆点 | 依赖团队目录 revision 概念，我们没有对应物；models.json 被外部修改已有 revision fence 兜底。 |
| ⌘/ 切换模型快捷键 | 低价值；斜杠菜单刻意「按钮打开、打字不打开」，新增全局快捷键需单独评审键位冲突，不随本方案带入。 |
| 四语言 i18n 体系 | 超出本方案范围。 |

## 6. 已覆盖（无需动作，防重复建设）

- 留空沿用 Key + 不回显 + 保存后清明文：`lib/models-config-credential-draft.ts` /
  `lib/models-config-secrets.ts`，`components/ModelsConfig.tsx:302-326` 已有明示文案。
- 脏关闭确认：ModelsConfig 脏判定 + confirm（含「手改 provider 立刻 dirty」的修复注释）。
- 思考「不支持 / 未知 / 已知」三态灰字：`lib/thinking-hints.ts`（ring panel 单入口）。
- 目录失败不缓存 + 显式 retry：`lib/models-cache.ts`（`modelError` 不进缓存）。
- 错误闭合模板 + 原始细节折叠：`lib/api-error.ts` / `provider-error.ts` /
  `model-selection-error.ts`（P1 是把同一哲学补到 test 路径，不是新哲学）。
- 「选默认 = 存 null / 省略」语义：models.json 省略字段即 pi 默认；wizard 反向刻意
  显式写值（摘要不许说谎），两者不矛盾，勿「统一」。
- 向导的逐行校验徽章 / 「跳过校验直接添加」/ 自动触发（`components/ModelWizard.tsx`）：
  **已存在**，P2 只补并发上限、取消、结果步移除、Discover 校验，不改它们的语义。

## 7. 实施顺序与门禁

1. **P1 → P2 → P3**，各自独立提交、独立可发布（P2 的失败徽章依赖 P1 的 `code` 表）。
   **前提**：P2 建立在工作树未提交的模型面板批次上（`ModelWizard.tsx` 等），先让该批次
   提交落地（或明确 P2 与它在同一分支上分层），否则「独立可发布」不成立。
2. 基线漂移：AGENTS.md 记 `0.8.229 / 1599`，`package.json` 已 `0.8.230`；工作树另有未提交批次。
   每包落地时计数以当时实测为准，并在**同一提交**更新
   `AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md`。
3. 每包落地：`node_modules/.bin/tsc --noEmit` / `npm run lint` / `npm test` /
   涉及路由则 `npm run test:api`；触碰 `ModelsConfig.tsx` / `ModelWizard.tsx` 一律跑生产构建
   `npm run smoke:ui`（`expectedChecks` 同步改，108 → 108+新增）。
4. 新增断言做**负控**（退回修复恰好新增断言变红）——本版每条负控已在各包「验收」里写具体：
   - P1：路由不调用分类器 → 两条 api 探针红、单测全绿；
   - P2：并发上限改回 `Promise.all` → 并发断言红；去掉结果步「移除」→ smoke 红；
   - P3：409 分支改回 `applyLoadedConfig(latest)` → smoke 红。
5. 发版走 `annovibe-release` 流程（patch bump + CHANGELOG + annotated tag），不夹带。
