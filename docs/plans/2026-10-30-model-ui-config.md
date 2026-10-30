# 模型 UI 配置改进计划（2026-10-30）

来源：四个产品的只读评审（报告见 §6）。本文只覆盖「用户如何看到 / 选择 / 配置模型」。
执行方式：本文件先落盘，再按 §4 的工作包分批派子 agent 落地，最后派独立子 agent 审核。

---

## 0. 结论摘要

- annovibe 的**服务端模型链路**是四家里最扎实的（catalog 元数据回填、60s 缓存 + in-flight 合并、
  `apiErrorResponse` 脱敏），不要动骨架。
- 欠的是**用户可见层**：无搜索 / 空态 / 错误态；思考等级缺 `max`；`modelScopeWarnings` 算完没人消费；
  切模型失败一律 500 泛化文案；有能力字段却不展示。
- 三家外部产品可借鉴的共性是：**凡是有状态的东西，要么让它可见，要么不要把它画成一个能点的控件。**

---

## 1. 目标与非目标

### 目标（本轮）
1. 思考等级与 pi 对齐（单一来源 + 一致性测试）。
2. 模型数据的失败与告警**可见**（`modelError` / `modelScopeWarnings` → composer banner）。
3. 切模型失败给**可操作的错误**（错误码 + 就地跳转设置）。
4. 模型菜单可用性：搜索、空态、键盘焦点、能力字段展示。
5. models.json 编辑器的数据安全：显式 `false` 不被覆盖、`input` 多模态不被截断、
   重名/删除/未保存有保护、cost 组归一化。
6. 全部改动有对应测试；`tsc --noEmit`、`npm test`、`npm run lint` 通过。

### 非目标（本轮不做，见 §3）
多项目 cwd 解析、`enabledModels` 委托 SDK、models.dev 价格目录、provider 行状态机、
凭据与配置分离、切模型持久 notice、per-session 绑定、Aria 金标测试。

---

## 2. 本轮工作包

### 共享契约（由编排者先落地，worker 只 import，不得改写）

`lib/thinking-levels.ts`（新增）

```ts
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** composer 额外暴露的 "auto"（= 不下发，沿用 pi 默认）。 */
export const COMPOSER_THINKING_LEVELS = ["auto", ...THINKING_LEVELS] as const;
export type ComposerThinkingLevel = (typeof COMPOSER_THINKING_LEVELS)[number];

export const THINKING_LEVEL_DESC: Record<ComposerThinkingLevel, string>;
export function isThinkingLevel(value: string): value is ThinkingLevel;
export function composerLevelsFor(available: readonly string[] | null | undefined): ComposerThinkingLevel[];
```

`lib/thinking-levels.test.mjs`（新增）：断言 `THINKING_LEVELS` 与
`@earendil-works/pi-coding-agent` 的 `THINKING_LEVEL_OPTIONS` **集合完全相等**，
并覆盖 `composerLevelsFor` 的 `auto` 透传与 `max` 过滤。

---

### P1-1 思考等级单一来源（对齐 pi 的 7 档）

**问题**：pi 是 `off/minimal/low/medium/high/xhigh/max`，annovibe 三处常量都缺 `max`，
且 `effortLevels` 过滤逻辑会把 `max` 永久丢掉。

**方案**
- `components/ComposerModelMenu.tsx`：删除本地 `THINKING_LEVELS` / `THINKING_LEVEL_DESC` 定义，
  改为从 `lib/thinking-levels.ts` re-export（保持现有 import 路径可用），
  `effortLevels` 改用 `composerLevelsFor(availableThinkingLevels)`。
- `components/ModelsConfig.tsx:332`：`ThinkingLevelMapEditor` 的档位改为 `THINKING_LEVELS`（含 `max`）。
- `app/api/models/route.ts:27`：`FALLBACK_THINKING_LEVELS` 改为 import `THINKING_LEVELS`。

**验收**
- `grep -rn '"xhigh"\]' components app lib` 不再出现硬编码 6 档数组。
- `npm test` 中 `lib/thinking-levels.test.mjs` 通过。
- 手动：`enabledModels` 里给一个支持 max 的模型 → effort pane 出现 `max`。

---

### P1-2 模型数据的失败与告警可见（借鉴 pi-web）

**问题**：`/api/models` 请求失败被 `.catch(() => {})` 吞掉；`ModelRuntime.create()` 抛错时
静默走 compat 兜底；`modelScopeWarnings` 服务端算完返回，客户端类型和解构里都没有。

**方案**
- `lib/models-cache.ts`
  - `ModelsData` 增加 `modelError?: string`。
  - 新增纯函数 `withModelRuntimeError(data, error?)` 与 `withSafeModelLoadFailure(data)`；
    后者返回固定文案 `MODEL_CATALOG_UNAVAILABLE`（**绝不把原始错误回传**）。
  - 在 `lib/models-cache.test.mjs` 补两条用例（保留模型 + 固定文案、无错误时对象不变）。
- `app/api/models/route.ts`
  - `ModelRuntime.create()` 失败进入 compat 兜底时，用 `withModelRuntimeError` 标记
    `modelError = "模型目录读取失败，已回退到兼容模式，部分模型/思考等级可能不可用"`。
  - 保持 `modelScopeWarnings` / `thinkingLevelPins` 原样返回（已存在）。
- `hooks/useAgentSession.ts`
  - 拉取 `/api/models` 的 `.then` 里解构 `modelError`、`modelScopeWarnings`、`thinkingLevelPins`。
  - 失败时写入 `modelError = "无法加载模型列表，请检查服务端日志"` 并暴露 `reloadModels()`。
  - 新状态通过返回值暴露给 `ChatWindow`。
- `components/ChatInput.tsx`
  - 新增 props：`modelError?: string | null`、`modelScopeWarnings?: string[]`、`onReloadModels?: () => void`。
  - composer 上方渲染两条 banner：错误用 `role="alert"` + 重试按钮，告警用 `role="status"`（琥珀色）。
- `components/ChatWindow.tsx`：透传上述 props。

**验收**
- 断网 / 把 `models.json` 写成非法 JSON 时，composer 出现可见提示且页面不白屏。
- `enabledModels: ["nope-*"]` 时出现 scope 警告 banner。
- 新增测试：`lib/models-cache.test.mjs` 两条；`npm test` 通过。

---

### P1-3 切模型失败可操作（错误码 + 就地跳转）

**问题**：`set_model` 抛 `Model not found: p/m` / 无凭据 → `apiErrorResponse` 洗成
`500 "Internal server error"`，用户不知道下一步。

**方案**
- 新增 `lib/model-selection-error.ts`
  ```ts
  export const MODEL_ERROR_CODES = { notFound: "MODEL_NOT_FOUND", noCredentials: "NO_MODEL_CREDENTIALS" } as const;
  export type ModelErrorCode = ...
  export class ModelSelectionError extends Error { code: ModelErrorCode; status: number }
  export function toModelSelectionError(error: unknown): ModelSelectionError | null; // 识别 pi 的 auth/model 错误
  ```
- `lib/rpc-manager.ts` `applyModelSelection()`：找不到模型抛 `ModelSelectionError(notFound)`；
  `setModel` 抛出的鉴权错误转成 `noCredentials`。
- `app/api/agent/[id]/route.ts`：捕获后 `apiErrorResponse(error, { status: 422, code, expose: true })`。
  错误文案必须是用户能读的（例：`未找到模型 p/m，请到「设置 › 模型」检查配置`）。
- `hooks/useAgentSession.ts` `handleModelChange` 失败：`setModelActionError(message)`（与 `agentError` 分离）。
- `components/ChatInput.tsx`：新增 `modelActionError` + `onOpenModelsSettings`，
  渲染一条错误并带「去配置模型」按钮。
- `components/ChatWindow.tsx`：接 `onOpenModelsSettings`；`components/AppShell.tsx`：
  `<ChatWindow onOpenModelsSettings={() => openSettings("models")} />`。

**验收**
- 把 `models.json` 里的模型删掉后点选它 → composer 显示具体原因 + 跳转按钮。
- `lib/model-selection-error.test.mjs` 覆盖：model-not-found、无凭据、无关错误返回 `null`。

---

### P1-4 模型菜单可用性（搜索 / 空态 / 焦点 / 能力）

**问题**：模型 pane 全量渲染、无搜索、无空态；打开后焦点不进面板导致 ArrowDown 无效；
只有 `input` 一个能力字段。

**方案**
- `components/ComposerModelMenu.tsx`
  - **搜索**：`groups` 展平后总数 > 8 时，在 model pane 顶部渲染 input；
    过滤只匹配 `name` 与 `modelId`（**故意不匹配 provider**，与 pi-web 的测试意图一致）；
    保持原有 provider 分组顺序；无命中时渲染「无匹配模型」；`pane` 或 `open` 变化时清空 query。
  - **空态**：`groups.length === 0 || 全部 options 为空` → 渲染
    「未配置模型」+「打开设置 › 模型」按钮（调用新增的 `onOpenModelsSettings`）。
  - **焦点**：桌面面板打开时（`useEffect` on `open && pane`）把焦点移到
    `panelRef.current.querySelector('button[role="menuitemradio"], button[role="menuitem"]')`；
    trigger 补 `aria-haspopup="menu"` / `aria-expanded` / `aria-controls`；
    搜索框获得焦点时不抢 ArrowDown（输入框内方向键照常）。
  - **能力展示**：模型行第二行改为 `contextWindow`（如 `200k`）+ `reasoning` 徽标 +
    `input`（`text · image`）的组合，缺字段时不占位。
- `app/api/models/route.ts`：`ModelListItem` 增加 `reasoning?: boolean`、`contextWindow?: number`，
  从 registry model 透传（compat 兜底路径同样补）。

**验收**
- 打开菜单后直接按 ↓ 能在选项间移动。
- 100+ 模型时输入 `sonnet` 只剩相关项。
- 一个 provider 都没配时菜单显示引导而不是空白。

---

### P1-5 models.json 编辑器数据安全

**问题**：GPT-5 模型取消 Reasoning 会被自动打回；`input` 勾选框覆盖成 `["text","image"]`
丢掉 pdf/audio；provider 重命名静默覆盖同名；删除无确认；cost 组半填状态直接落盘。

**方案**
- `lib/models-config-model.ts`
  - `withGpt5ResponsesDefaults`：仅当 `reasoning === undefined` 时补默认值，
    显式 `false` 必须保留；`thinkingLevelMap` 同理只在未设置时补。
  - 新增 `withModelIdDefaults(prev, next)`：只有 `id`/`name` 真正变化且目标命中 GPT-5 时才应用默认，
    避免「改个显示名就把用户的选择重写」。
- `components/ModelsConfig.tsx`
  - Reasoning 取消勾选写入显式 `false`（不是 `undefined`）。
  - `input` 改为 4 个复选框（text / image / pdf / audio），始终至少保留 `text`，
    未知值原样保留。
  - provider 重命名：目标名已存在时禁用保存并提示（不静默覆盖）。
  - 删除 provider / model 加 `window.confirm`。
  - Cancel 时若 dirty 则 `window.confirm("放弃未保存的修改？")`。
- 新增 `lib/models-config-sanitize.ts`：把 route 里的 `sanitizeModelsConfig` 移出并增加
  cost 组归一化（部分字段缺省补 0；空组删除；`modelOverrides` 不动）。
  `app/api/models-config/route.ts` 改为 import 它，写盘后仍调用 `invalidateModelsCache()`。
- 测试：`lib/models-config-model.test.mjs` 补 GPT-5 显式 false 用例；
  新增 `lib/models-config-sanitize.test.mjs`（cost 归一化、空 id 过滤、未知键保留）。

**验收**
- 关闭 GPT-5 的 Reasoning 后改名字 → 仍为关闭状态。
- `["text","pdf"]` 保存后仍是两项。
- 重命名成已存在的 provider → 保存被阻止。

---

### P1-6 文档收尾

- `AGENTS.md` File Map：删除「`lib/session-reader.ts` 提供 `getModelNameMap/getModelList/getDefaultModel`」
  的过时描述，指向 `app/api/models/route.ts`。
- `docs/plans/2026-10-30-model-ui-config.md` §7 记录实际落地结果。

---

## 3. 后续阶段（不在本轮）

| 阶段 | 项 | 来源 | 说明 |
|---|---|---|---|
| P2 | `/api/models?cwd=` + 缓存按 cwd 分键 + project-trust / file-access 前置 | pi-web + 自评 | 修 `process.cwd()` 误用；跨服务端与前端，需单独一版 |
| P2 | `enabledModels` 委托 SDK + 裸 id 歧义拒绝 + 启动原子传 `scopedModels` | pi-web | annovibe `lib/model-scope.ts:12-14` 自认 TODO |
| P2 | 「设为新会话默认模型」+ per-model thinking 记忆 | 自评 | pi 的 `setModel(...,{persist:true})` / `setModelThinkingLevel` 现成 |
| P2 | 切模型写一条持久 notice（effort-only 不写） | deepseek | 需要确认 pi 会话事件语义 |
| P3 | `lib/model-catalog.ts`（models.dev 价格共识 + 只填空 + 撤销） | pi-web | 外网依赖，TTL 1h + 失败回退旧快照 |
| P3 | 目录三源 join 的 provider 行状态机（不展示 liveness） | deepseek | 改动 `/api/models` 数据结构 |
| P3 | 凭据与配置分离（key 写-only + 派生引用 + 进程内 secret 缓存） | deepseek / wisp | 安全收益最大，但涉及迁移 |
| P3 | 区域切片 Aria 金标测试 | deepseek | 补组件级回归 |
| P3 | context 用量 breakdown 面板 | wisp | 需要后端分桶 |
| P3 | effort 按模型家族收敛 + 三态 hint | wisp | 静态家族表会腐化，需先定数据来源 |

### 明确不做

- provider id 硬编码特例（deepseek 的 `deepseek-account` 分支）。
- 把模型菜单拆成两个并列下拉，或去掉 `input` 能力字段（annovibe 现有形态更好）。
- per-session 模型「双源真相」（会话记录 + 全局 active 各存一份）。

---

## 4. 执行编排

### Batch A — 模型服务端（worker 1）
**文件所有权**：`app/api/models/route.ts`、`lib/models-cache.ts`、`lib/models-cache.test.mjs`、
`lib/rpc-manager.ts`、`app/api/agent/[id]/route.ts`、新增 `lib/model-selection-error.ts` + 测试。

覆盖：P1-1（服务端档位）、P1-2（服务端部分）、P1-3（服务端部分）、P1-4（`ModelListItem` 能力字段）。

### Batch B — Composer 与客户端接线（worker 2）
**文件所有权**：`components/ComposerModelMenu.tsx`、`components/ChatInput.tsx`、
`components/ChatWindow.tsx`、`components/AppShell.tsx`、`hooks/useAgentSession.ts`。

覆盖：P1-1（客户端档位）、P1-2（banner）、P1-3（错误 banner + 跳转）、P1-4（搜索/空态/焦点/能力展示）。

### Batch C — models.json 编辑器（worker 3）
**文件所有权**：`components/ModelsConfig.tsx`、`lib/models-config-model.ts`、
`lib/models-config-model.test.mjs`、`app/api/models-config/route.ts`、
新增 `lib/models-config-sanitize.ts` + 测试。

覆盖：P1-1（编辑器档位）、P1-5。

三个 batch 文件集合互不重叠，可并行。

### 硬性约束（每个 worker 都必须遵守）
- **不要**改动 `package.json` 版本、**不要**提交 git、**不要**创建 tag。
- **不要**运行 `next build` 或 `npm run dev`（会污染 `.next/` / 占用端口）。
- 不要动 `lib/thinking-levels.ts` 与 `lib/thinking-levels.test.mjs`（编排者已落地，只读引用）。
- 保持现有公开 API 兼容：新增 props 必须可选，删除导出前先确认无引用。
- 中文注释；与文件现有注释风格一致。
- 结束前必须运行并通过：
  ```bash
  node_modules/.bin/tsc --noEmit
  npm test
  npm run lint
  ```

### 审核（worker 4–6，只读）
三个独立 reviewer，互不共享上下文，角度互斥：
1. **正确性/回归**：类型契约、props 传递、SSE/会话生命周期、缓存失效。
2. **安全/边界**：错误信息泄露、路径与凭据边界、`apiErrorResponse` 的 `expose` 使用是否越界。
3. **一致性与可维护性**：重复常量、单一来源、测试是否真的锁住行为、注释与文档是否漂移。

审核输出必须带 `path:line`，并区分「必须修 / 建议改 / 可以忽略」。

---

## 5. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 三个 batch 同时改 `hooks/useAgentSession.ts` 的返回对象 | 已把该文件单独划给 Batch B；A/C 不得修改 |
| `max` 档位在部分模型上不可用 | 仍由 `getSupportedThinkingLevels()` 过滤，UI 只多一个候选 |
| banner 误报（模型目录偶发失败） | 只在 `modelError` 非空时渲染；文案固定，不暴露原始错误 |
| `sanitizeModelsConfig` 归一化写坏了用户 cost | 只补 0 / 删空组，不动 `modelOverrides`；测试覆盖 |
| 搜索框影响键盘操作 | 输入框内方向键不拦截；选中后关闭菜单 |

回滚：本轮全部改动集中在 9 个文件 + 3 个新文件，按 batch 单独 revert 即可，无数据迁移。

---

## 6. 评审来源

- `/tmp/model-ui-review/annovibe.md`
- `/tmp/model-ui-review/pi-web.md`
- `/tmp/model-ui-review/deepseek-harness.md`
- `/tmp/model-ui-review/wisp-science.md`

## 7. 落地结果

执行日期：2026-10-30。三个实现 worker（A/B/C 并行）→ 三个审核 worker（正确性 / 安全 / 一致性）→
两个修复 worker（Fix-1 服务端、Fix-2 客户端）→ 一次修复复核。**改动未提交**，版本仍是 0.8.155。

### 7.1 工作包完成度

| 工作包 | 状态 | 落点 |
|---|---|---|
| P1-1 思考等级单一来源 | ✅ | `lib/thinking-levels.ts`（唯一档位表 + `composerLevelsFor` + `fallbackThinkingLevelsFor`）；`components/ComposerModelMenu.tsx`、`components/ModelsConfig.tsx`、`app/api/models/route.ts`、`lib/model-scope.ts` 全部改为 import；`lib/thinking-levels.test.mjs` 解析 SDK `dist/core/defaults.js` 做双向断言 |
| P1-2 失败与告警可见 | ✅ | `ModelsData.modelError` + `MODEL_CATALOG_UNAVAILABLE` / `MODEL_CATALOG_EMPTY`；`components/ChatInput.tsx` 两条 banner（`role="alert"` + 重试、`role="status"` 琥珀色）；`hooks/useAgentSession.ts` 暴露 `modelError` / `modelScopeWarnings` / `reloadModels` |
| P1-3 切模型失败可操作 | ✅ | `lib/model-selection-error.ts`（422 + `MODEL_NOT_FOUND` / `NO_MODEL_CREDENTIALS` + `expose`）；`modelActionError` 与 `agentError` 分离；「去配置模型」经 `ChatWindow` → `AppShell.openSettings("models")` |
| P1-4 菜单可用性 | ✅ | 搜索（>8 个模型、只匹配 name/id）、空态引导、搜索优先的焦点策略、trigger `aria-haspopup/expanded/controls`、移动端 `role="dialog"`、能力行（`200k` / `1M` / `reasoning` 徽标 / `input`） |
| P1-5 编辑器数据安全 | ✅ | `withGpt5ResponsesDefaults` 尊重显式 `false`/`null`；`withModelIdDefaults` 只在 id 变化或转成 GPT-5 时重算；`reasoningValueFor` 写显式 `false`；`input` 四复选框保留未知模态；provider 重名拒绝；删除/取消确认（凭据文案已改正）；`lib/models-config-sanitize.ts` 抽出并收紧（id 白名单、负价丢弃、cost 组归一化）；`PUT` 非对象 body → 400 |
| P1-6 文档收尾 | ✅ | `AGENTS.md` 的 `session-reader` 行已改正；「Model scope and provider listing」补了缓存/档位/错误码三条不变量 |

### 7.2 与计划的偏差（都是审核后有意为之）

1. `GET /api/models?refresh=1` 是新增的必需参数：没有它，banner 的「重试」会在 60s 缓存内空转。同时
   「带 `modelError` 的快照不进缓存」作为第二层保险。
2. `lib/model-scope.ts` 的第四份硬编码档位表（计划里漏了）改为从 `lib/thinking-levels.ts` 派生。
3. `withModelIdDefaults` 的触发条件定为「id 变化 或 非 GPT-5 → GPT-5」，只改 name 不重算。
4. `sanitizeModelsConfig` 比计划多做一步：没有任何有效数字的 cost 组整组删除（有测试锁住）。
5. `ModelsConfig` 新增可选 `onSaved`：embedded 下保存后刷新模型列表不再依赖「关闭设置」。
6. `modelThinkingLevelPins` 暂不做 UI（服务端仍返回），留到 P2 与「默认模型可见」一起做。

### 7.3 验证

```
node_modules/.bin/tsc --noEmit   # 0
npm test                         # 490 pass / 0 fail（原 476）
npm run lint                     # 0 error / 0 warning
```

新增测试：`lib/thinking-levels.test.mjs`、`lib/model-selection-error.test.mjs`、
`lib/models-cache.test.mjs`、`lib/models-config-sanitize.test.mjs`，并扩充 `lib/models-config-model.test.mjs`。

### 7.4 留给下一轮

- P2/P3 见 §3；其中 cwd 解析（`process.cwd()`）与 `enabledModels` 委托 SDK 仍然是最该做的两项。
- `components/ComposerModelMenu.tsx` 的搜索过滤逻辑仍在组件内（未抽 `lib/` 纯函数，`npm test` 覆盖不到）。
- `formatContextWindow`（菜单，`1M`）与 `TopBarSessionStats.formatTokens`（状态栏，`1.0M`）仍是两套格式，
  已在注释里显式记录取舍。
- 模型条目类型在 `lib/models-cache.ts`、`hooks/useAgentSession.ts`、`components/ChatInput.tsx` 三处重复声明，
  建议后续收敛到 `lib/models-types.ts`。
