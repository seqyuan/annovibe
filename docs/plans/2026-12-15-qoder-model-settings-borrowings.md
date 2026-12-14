# Qoder 模型设置 UI 借鉴方案

> **已被 v2 取代，不要照着本文件施工**：`2026-12-15-qoder-model-settings-borrowings-v2.md`（2026-12-15 审核）。
> v1 的硬伤：P2 的现状/方案与当前 `ModelWizard` 相反（它已自动批量校验、已有徽章与闸门）；
> P3 漏了编辑器的四张意图旁表（`headerRemovals` 是 PUT 语义下唯一删除通道）；P1 未区分 `loadError` 与 429+配额。
> 逐条证据见 v2 §0。

- 日期：2026-12-15
- 来源规格书：`docs/reviews/qoder-model-settings-ui-spec.md`（Qoder CN 0.6.2，asar 提取 + 实测）
- 基线：AnnoVibe `0.8.229`（pi SDK 1.8.0，`npm test` 1599 / `test:api` 141 / `smoke:ui` 108）
- 状态：**方案，未实施**。P1–P3 为建议工作包（按优先级排序）；P4 为候选债务，批准后再进
  `docs/tech-debt.md`；其余明确不借鉴。
- 证据口径：本文所有「现状」均于 2026-12-15 对照源码核实，标注文件与行号；
  规格书自身有 14 项未核实（其 §9），**只借鉴行为设计，不搬运其常量与目录快照**。

---

## 0. 裁决总表

| # | 规格书条目 | 裁决 | 落点 |
| --- | --- | --- | --- |
| P1 | S5 校验失败错误码 → 可行动文案 | **借鉴（缺陷级）** | `/api/models-config/test` 失败分类 |
| P2 | S5 批量逐模型校验 + 失败行可移除 | **借鉴（功能）** | ModelWizard / Discover 结果页 |
| P3 | S8 保存冲突后「有效修改保留」 | **借鉴（UX）** | ModelsConfig 的 409 恢复路径 |
| P4a | S3 显式「无需鉴权」复选框 | 候选债务 | 本地免鉴权端点场景 |
| P4b | S1/S8 模型可见性开关 | 候选债务 | `enabledModels` 的可视化写入口 |
| — | S9 详情浮层内思考强度即时保存 | **不借鉴（违反 invariant）** | 见 §5 |
| — | S8 上下文窗口滑块（200K/400K/1M） | **不借鉴（语义不同）** | 见 §5 |
| — | 计价倍率 / 负载点 / 错峰活动 / 团队目录 / 移动联名 | 不适用（BYOK，无 Credits） | — |
| — | 留空沿用 Key、脏关闭确认、思考三态提示、目录失败不缓存 | 已覆盖 | 见 §6 |

---

## P1. Test 失败分类：从「Model test failed」到可行动文案

### 现状（核实于 2026-12-15）

- `lib/api-error-message.ts:64-67`：`publicModelTestError()` 只有两个出口——
  `Stream ended without finish_reason` → Responses API 错配长文案；**其余一律**
  `MODEL_TEST_FAILED = "Model test failed"`。401（key 错）、404（Model ID 错）、
  连接拒绝（baseUrl 错）、429（限流）在 UI 上是同一句话。
- `app/api/models-config/test/route.ts`：失败时回 `{ ok:false, error, status?, latencyMs? }`；
  `status` 已经采集（`onResponse`），但客户端摘要只是 `Failed · HTTP xxx · Model test failed`
  （`components/ModelsConfig.tsx` `testSummary`）。
- 对照：**运行时**错误已有完整分类（`lib/provider-error.ts`：closed template + actionHint +
  detail 折叠，retryable 仅是渲染提示、重试策略归 SDK）。test 路径没有享受到同一哲学。
- 规格书 S5 的映射表（authentication_failed / model_not_found / endpoint_unreachable /
  protocol_mismatch / rate_limited / …）每条都告诉用户下一步做什么，这正是缺口。

### 方案

1. 新建纯模块 `lib/model-test-error.ts`（依赖-free，`npm test` 直接加载）：
   `classifyModelTestError(raw: string, status?: number): { code, message, actionHint }`。
   闭集（初版 8 个，够用即止）：

   | code | 判据（status 优先，message 模式兜底） | 文案要点 |
   | --- | --- | --- |
   | `auth` | 401/403；`invalid.*key` / `unauthorized` | Key 无效或过期，检查后重试 |
   | `model-not-found` | 404；`model.*not.*(found\|exist)` | 确认 Model ID 与端点一致 |
   | `endpoint-unreachable` | fetch failed / ECONNREFUSED / ENOTFOUND / certificate | 检查 baseUrl、代理与证书 |
   | `protocol-mismatch` | 既有 `Stream ended without finish_reason`；400 + responses 事件特征 | 沿用现有长文案（已可行动） |
   | `rate-limited` | 429 | 稍后重试 |
   | `timeout` | abort / `Test timed out` | 20s 超时，检查网络或端点负载 |
   | `no-credentials` | 路由既有的 `No API key found` / `No API key for provider` | 填写 Key 或配置 headers |
   | `unknown` | 其余 | 通用失败 + 保留 HTTP status |

2. 路由接入：`error` 仍是闭合模板（换成分类后的 `message`），响应**追加** `code` /
   `actionHint` 字段（additive，老客户端不受影响）。原始错误串**不下发**——沿用现行
   保密裁定（undici 非法 header 异常会把 header 值拼进 message，见 test 路由 catch 注释）；
   调试走既有 `ANNOVIBE_VERBOSE_ERRORS=1` 的 `detail` 通道，不另开旁路。
3. `ModelDetail` 的失败摘要显示 `message · actionHint`，`status/latency` 照旧。
4. **边界**：不动 `lib/provider-error.ts` 的运行时表——两张表服务不同 surface
   （test 是一次性探测，无重试语义），共享的只是「闭模板 + 行动提示」的哲学；
   若日后判据重叠再提取公共 helpers，不在本包内预抽象。

### 验收

- `lib/model-test-error.test.mjs`：每个 code 至少 1 例 status 判据 + 1 例 message 兜底 +
  unknown 兜底 + 「绝不回传原文」守卫。
- **接线证明**（项目惯例：单测只证明纯函数，探针证明路由真的调了它）：
  `scripts/api-smoke.mjs` 新增 1 条——smoke 内起一个本地假端点返回 401，
  断言 test 响应 `code === "auth"` 且 `error` 不含假端点回显的原文。
  负控：删掉路由里的分类调用，恰好这条变红、单测全绿。
- 门禁：tsc / lint / `npm test` / `test:api` 全绿；改了 `ModelsConfig.tsx` →
  按 AGENTS 规则跑 `smoke:ui`（生产构建）。计数变化同步
  `AGENTS.md` / `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` 同一提交。

规模预估：纯模块 ~120 行 + 测试 ~150 行 + 路由/摘要各 ~15 行改动 + 探针 ~40 行。

---

## P2. 批量逐模型校验（Wizard / Discover），失败不阻塞其余导入

### 现状

- Test 是**单模型手动**按钮（`components/ModelsConfig.tsx:654` `handleTest`）。
  批量导入 N 个模型只能逐个点。
- `ModelWizard` 三步（连接 → 模型 → 能力摘要），`handleAdd` 直接 `onImport` 注入编辑器，
  经既有 Save 管线落盘（`lib/model-wizard.ts` 头注释：**入口漏斗，不是第二条写路径**）。
- test 路由的凭据回填按 `providerName` 读磁盘，但**请求体非空值优先**
  （`withStoredSecrets` / `mergedHeaders`）——所以**尚未落盘的新 provider** 也能测：
  向导把用户刚输入的 apiKey 随请求体带上即可，明文不落盘、不进响应。

### 与 Qoder 的两个刻意差异

1. **校验是建议性的，不阻塞保存。** Qoder 是 validate-and-save（失败即不能存）；
   我们的 test 是一次真实 completion（16 token），有成本、有延迟，且端点可能
   只开放列表权限不开放 chat。把 N 次探测做成保存的前置门槛，会把「导入元数据」
   和「端点可用性」耦死。按钮文案明确为「校验连接（可选）」。
2. **不自动触发。** 进入摘要步不自动跑（N 个模型 = N 次计费调用）；用户点
   「校验全部」才跑。这是对 Qoder 行为的修正，不是遗漏。

### 方案

1. 新建纯模块 `lib/model-batch-test.ts`：队列状态机
   `{ id → pending | testing | pass | fail(code) | skipped }`，并发上限 **2**、
   可取消（AbortController 由组件持有）、幂等重跑只重测 fail/pending。
   零 value import，`npm test` 覆盖事件序列（与 `agent-event-model` 同款手法）。
2. `ModelWizard` 摘要步（step 2）加「校验全部」按钮 + 逐行状态徽章
   （复用 P1 的 code → 文案）；失败行可**取消勾选**（从本次导入剔除），
   通过行不受影响；「添加」按钮始终可用（差异 1）。
3. `DiscoverModelsDialog` 结果列表复用同一状态机与行徽章（同一组件抽出，
   不复制两份逻辑）。
4. 对话框关闭 / 取消 → abort 全部在飞请求；结果只存内存，不落盘。
5. 不新增服务端路由：N 次客户端编排调用既有 `/api/models-config/test`。
   并发 2 是对端点限流的保守值；不做服务端批量端点（避免临时 models.json
   多模型化带来的凭据合并复杂度，先证明需求）。

### 验收

- `lib/model-batch-test.test.mjs`：并发上限、取消、失败重跑、全部通过、混合结果。
- `smoke:ui` 新增 2 条（fixture 假 provider 已有）：向导批量校验后逐行徽章渲染；
  剔除失败行后「添加」注入的 models[] 不含该 id。
- 门禁同 P1；两包若同一提交落地，计数合并更新。

规模预估：纯模块 ~150 行 + 测试 ~180 行 + 向导/discover UI ~200 行。

---

## P3. 保存冲突（409）后的草稿保留恢复

### 现状（核实于 2026-12-15）

`components/ModelsConfig.tsx:2105-2112`：PUT 返回 409 时
`setSaveError(...)` + `applyLoadedConfig(await fetchModelsConfig())`——
**整份重载为磁盘最新，用户本次全部编辑丢失**，只能看着新配置从头改。
服务端 revision fence 本身是刻意设计（`lib/models-config-write.ts` 同步管线，
两个并发 PUT 第二个必须 409），**不动**。

Qoder S8 的可借鉴点：冲突后「仍有效的修改保留，不再支持的恢复默认」，
并明确告诉用户哪些被重置了。

### 方案

1. 新建纯模块 `lib/models-config-conflict-merge.ts`：
   `mergeConfigAfterConflict(base, draft, latest) → { merged, kept: Change[], replaced: Change[] }`
   三方逐字段合并，规则闭集：
   - draft 未改（== base）→ 取 latest（无条件）。
   - draft 改了、latest 该字段仍 == base → **保留 draft**。
   - draft 与 latest 都改了同一字段 → latest 胜，进 `replaced` 报告。
   - 结构性删除（latest 删了 provider/model）→ latest 胜，draft 对它的编辑进
     `replaced`（不复活已删条目）。
   - **凭据字段特殊**：apiKey/headers 是 write-only（空 = 沿用），draft 的空值不是
     「改成了空」；只有 draft 非空明文才算编辑。合并结果绝不把 latest 的脱敏 `""`
     当冲突方。
2. 409 分支改为：fetch 最新 → merge → `baseline = latest`、`config = merged`、
   `revision = latest`；banner 显示「磁盘配置已更新：保留 N 处改动，M 处被新配置替换」
   （M > 0 时可展开逐条列表）。dirty 状态自然成立（merged ≠ latest 时），用户确认后再次保存。
3. 失败兜底：merge 抛错或 fetch 失败 → 退回现行为（整份重载 + 现有文案），永不静默吞草稿。

### 验收

- `lib/models-config-conflict-merge.test.mjs`：上表每条规则 ≥1 例 +
  「两个标签页各改一个 provider，后保存者的改动保留」端到端序列 +
  凭据空值不算编辑 + 不复活已删 provider。
- 服务端零改动（fence 测试 `lib/models-config-write.test.mjs` 原样全绿）。
- `smoke:ui` 或 `test:api` 择一证明接线（客户端行为，倾向 smoke：fixture 外部改文件 →
  保存 → 断言 banner 与保留字段）；做负控。
- 门禁同 P1。

规模预估：纯模块 ~180 行 + 测试 ~220 行 + 组件分支 ~60 行。

---

## P4. 候选债务（批准后再进 `docs/tech-debt.md`，此处仅立档）

### P4a. 显式「无需鉴权」

- **现状**：apiKey 支持 ENV_VAR / !shell-command / 字面量；test 路由对无 key 无
  headers 的配置直接回 `No API key found`。本地免鉴权端点（ollama / vllm 类）
  没有一等表达方式。
- **触发条件**：用户实际提出免鉴权本地端点需求（先核实 pi 侧是否接受占位 key——
  若 pi 本身要求非空 apiKey，此事在 SDK 层，不在 UI 层）。
- **验收草案**：显式勾选后 test/save 走通且 models.json 落盘形状经 pi 加载验证。
- **出处**：规格书 S3 字段 4；本次评审。
- 注意：**不借鉴**「改连接强制重填 Key」——我们按 provider 名沿用凭据对中继切换
  是期望行为（`models-config-secrets` 语义），强制重填是倒退。

### P4b. 模型可见性开关（enabledModels 的可视化）

- **现状**：`enabledModels` 是 glob/fuzzy 文本（`lib/model-scope.ts`），普通用户
  不可发现；不匹配 pattern 回退全量并返回 `modelScopeWarnings`。
- **触发条件**：用户反馈「隐藏某些模型」需求 ≥1 次真实出现。
- **设计难点（做之前必须回答）**：开关列表 ↔ glob 的双向映射；「至少保留一个可见
  可用模型」约束（Qoder S8 有此约束，值得照搬）；写入目标是 settings.json 而非
  models.json，需要自己的原子写与失效路径（`invalidateModelsCache()`）。
- **验收草案**：开关写盘后 `/api/models` 列表一致；全关被阻止；glob 手改后开关态
  正确反映。
- **出处**：规格书 S1/S8；本次评审。

---

## 5. 明确不借鉴（防回潮清单）

| 条目 | 理由 |
| --- | --- |
| S9 模型详情浮层内「思考强度即时保存」 | 违反「Thinking has ONE entry point（context ring）」裁定（`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §7；`ComposerModelMenu.tsx` 头注释明文禁止）。两个入口 = 两个状态面，0.8.204 刚清理过。若日后做 hover 详情卡，只放描述/limits，强度链接到 ring panel。 |
| S8 上下文窗口滑块（200K/400K/1M 刻度、排除 128000） | 那是 Qoder 目录常量。我们的 context budget 是**会话级、只缩不涨、floor 32768 实测得出**（`lib/context-budget.ts`，AGENTS「Session context budget」节）；照抄刻度会造出绕过 `MIN_CONTEXT_BUDGET` 的窗口覆盖路径。 |
| S9 触发器上的强度后缀 + 即时保存 | 同上，thinking 状态面唯一。 |
| 倍率 / 负载点 / 错峰倒计时 / 免费徽章 / 团队目录更新（S7）/ 移动联名 | annovibe 是 BYOK：无 Credits、无排队、无团队目录。整块不适用。 |
| S9 模型更新提醒圆点 | 依赖团队目录 revision 概念，我们没有对应物；models.json 被外部修改已有 revision fence 兜底。 |
| ⌘/ 切换模型快捷键 | 低价值；斜杠菜单刻意「按钮打开、打字不打开」，新增全局快捷键需单独评审键位冲突，不随本方案带入。 |
| 四语言 i18n 体系 | 超出本方案范围。 |

## 6. 已覆盖（无需动作，防重复建设）

- 留空沿用 Key + 不回显 + 保存后清明文：`lib/models-config-credential-draft.ts` /
  `models-config-secrets.ts`，`ModelsConfig.tsx:302-326` 已有明示文案。
- 脏关闭确认：ModelsConfig 脏判定 + confirm（含「手改 provider 立刻 dirty」的修复注释）。
- 思考「不支持 / 未知 / 已知」三态灰字：`lib/thinking-hints.ts`（ring panel 单入口）。
- 目录失败不缓存 + 显式 retry：`lib/models-cache.ts`（`modelError` 不进缓存）。
- 错误闭合模板 + 原始细节折叠：`lib/api-error.ts` / `provider-error.ts` /
  `model-selection-error.ts`（P1 是把同一哲学补到 test 路径，不是新哲学）。
- 「选默认 = 存 null / 省略」语义：models.json 省略字段即 pi 默认；wizard 反向刻意
  显式写值（摘要不许说谎），两者不矛盾，勿「统一」。

## 7. 实施顺序与门禁

1. **P1 → P2 → P3**，各自独立提交、独立可发布（P2 的失败徽章依赖 P1 的 code 表）。
2. 每包落地：`tsc --noEmit` / `npm run lint` / `npm test` / 涉及路由则 `test:api`；
   触碰 `ModelsConfig.tsx` / `ChatInput` 一律跑生产构建 `smoke:ui`。
3. 新增断言做**负控**（退回修复恰好新增断言变红）——项目惯例，三包各至少一处。
4. 计数变化在同一提交更新 `AGENTS.md`、`docs/prompts/00-context-primer.md`、
   `docs/NEXT-SESSION-HANDOFF.md`。
5. 发版走 `annovibe-release` 流程（patch bump + CHANGELOG + annotated tag），不夹带。
