# pi SDK 1.7.0 升级说明

三个包 `@earendil-works/pi-ai` / `pi-agent-core` / `pi-coding-agent` 从 `1.4.0` 精确升到
`1.7.0`（同一 monorepo 的同一次发布，必须同版）。`next` 保持 `16.4.6`，Node 下界不变
（三个包的 `engines` 仍是 `>=22.19.0`）。

## 代码变更

只有一处硬断点：**pi-ai 1.5 起主入口不再 re-export TypeBox**。

- `lib/memory-extension.ts` / `lib/plot-kernel-extension.ts` / `lib/automation-tool-extension.ts`
  的 `import { Type } from "@earendil-works/pi-ai"` 改成 `from "typebox"`。
- `typebox@1.3.27` 提为**直接 runtime 依赖**，钉的是 `pi-coding-agent` 自己依赖的那一版
  （两版会在树里装出两份 TypeBox，schema 的品牌不互认）。
- 同一 commit 把它加进 `scripts/check-npm-pack.mjs` 的 `ALLOWED_RUNTIME_DEPENDENCIES`。

SDK 文档里「扩展继续从 `@earendil-works/pi-ai` 导入 `Type`」那句话**对本仓库不成立**：
那条映射发生在 pi 自己的扩展加载器里，而这三个文件是 Next/webpack 编译的普通模块。
`tsc --noEmit` 在升级后只报这 3 个错，别无其他。

`Type.Refine()` / `Type.BigInt()` / `Format.Set()` 这些 1.5 起对工具参数不再生效的 TypeBox
特性，本仓库一处也没用（已 grep 确认），所以 pi-schema 换成校验器这件事对我们是透明的。

其余兼容面**零改动**：session 仍是 version 3；`createAgentSession*` / `prompt` / `fork` /
`executeBash` / `ModelRuntime` / `SettingsManager` / `ProjectTrustStore` / `exportFromFile` /
扩展事件签名都没变。`BashToolOptions.spawnHook` 与 `replaceable: true` 也都还在
（第 1 批 R2 的两个注入点因此继续成立，`test:api` 15ae 实测两半都绿）。

## 审计例外删除

`pi-coding-agent@1.7.0` 把 `minimatch` 钉到 `11.0.3`，`GHSA-G3HV-75WG-M249` 随之消失。
`scripts/audit-prod.mjs` 里那条**带复审期限的显式例外**按约定在同一个 commit 删除，
白名单现在是空的，`npm audit --omit=dev` **0 vulnerabilities**。
`lib/sdk-pin.test.mjs` 有一条断言钉住它不许续期。

全量 `npm audit --include=dev`：**17 项 = 0C/2H/7M/8L**（升级前 19 项）。剩余 high 是
`linkify-it` 与经它的 `ansi-to-react`，处置不变。

## 新增守卫

`lib/sdk-pin.test.mjs`（5 例）：三个包精确且同版 / `typebox` 与 SDK 同版 /
没有源码再从 pi-ai 导入 `Type` / `typebox` 在打包白名单里 / 审计例外不许回来。

**阴性对照**：把 `pi-ai` 改成 `^1.7.0`、把一个 `Type` 导入改回 pi-ai、把 minimatch 例外
加回去 —— 5 条里精确地红了 3 条（第 1、3、5），恢复后全绿。

## 离线门禁（克隆 `/tmp/annovibe-verify-08222`，生产构建）

| 门禁 | 结果 |
|---|---|
| `tsc --noEmit` | 0 |
| `npm run lint` | 0 warning |
| `npm test` | **1439 / 1439**（0 skip） |
| `npm run test:api` | **124 / 124** |
| `npm run smoke:ui` | **88 / 88** |
| `npm run smoke:pack` | **4 / 4** |
| `node scripts/check-npm-pack.mjs` | OK（928 files / 8506 KiB packed） |
| `node scripts/audit-prod.mjs` | 通过，**0 条白名单** |

`npm test` 另在装了 `pi-subagents@0.90.0` 的临时 agent dir 里整跑过一遍：
`lib/subagent-ceiling-contract.test.mjs` **不 skip 且全绿** —— 那是唯一能发现上游
`resolvePiLaunchToolPlan()` 改名的断言。`pi-subagents@0.90.0` 的 peer 是
`@earendil-works/pi-ai >=1.2.0`，1.7.0 满足；它 peer 的 `typebox` 现在由我们直接提供。

## 真实模型回归（2026-12-01，临时 agent dir + 符号链接凭据，端口 31300）

用户明确许可后，`/tmp/pi17-live` 里符号链接 `~/.pi/agent/auth.json` 与 `models.json`，
`settings.json` 用**拷贝**（避免写穿到真实文件）。回归结束后核对：三个真实文件的 mtime
与权限**逐字未变**。`pi-subagents@0.90.0` 装进临时 dir 自己的 `npm/`，不碰真实包目录。

两个 provider 覆盖了两种 API：`deepseek`（`openai-completions`，**非 openai.com 的
baseUrl** —— 正是 1.6「`developer` role 只发 api.openai.com」「不再发 `tools: []`」的影响面）
与 `kiro`（`anthropic-messages`，第三方网关）。

| # | 断言 | 结果 |
|---|---|---|
| L1 | 新会话创建（deepseek / 自定义 baseUrl） | PASS |
| L2 | 真实流式回复，线上仍是 delta-only（无 cumulative `message` / `partial`） | PASS（4 个 delta） |
| L3 | `prompt_done` + `agent_settled` 都到达 | PASS |
| L4 | 真实 bash 工具调用成功 | PASS |
| L5 | 工具参数通过 pi-schema 校验，无 `isError` 结果 | PASS |
| L6 | shell 模式（`!`）仍可用 | PASS |
| L7 | fork 出新会话 | PASS |
| L8 | anthropic-messages 第三方网关 | **provider 侧 404**，见下 |
| L9 | pi-subagents 起子 agent 并拿到回复 | PASS（`delegate` → `OK`，run completed） |
| L10 | 手动压缩**成功路径** | PASS（8998 → 3327 tokens，真实摘要） |
| L11 | 手动压缩**失败路径**分类 | PASS（409 `COMPACTION_ERROR`／「太短」） |

**L8 不是升级回归**：网关对 `claude-sonnet-5-5` 返回
`404 model_not_found: Model ... is not configured for any group available to this request`。
错误本身被我们的管线正确接住（`stopReason: "error"` + `errorMessage` 落到 transcript），
所以这条验证的是**错误路径**而不是成功路径。成功路径待该 key 的分组恢复后补。

**压缩阈值**：默认 `keepRecentTokens: 20000`，四轮约 1700 字的中文对话（≈9k tokens）
够不到，第一次压缩返回「太短」。把**临时拷贝**的 settings 改成 `keepRecentTokens: 500`
后走通成功路径。真实 settings 未改。

### 回归中发现的一个既有缺口（不是本次引入；已单独修复）

非法 `models.json`（例如 `"contextWindow": "32000"` 写成字符串）会让 `/api/models` 返回
**空目录且不带任何错误**：`models: {}`、`modelList: []`、`defaultModel: null`、
无 `modelError`；`/api/debug-models` 的 `errors` 也是 `[]`。同一个文件改成数字后立刻正常。
用户看到的是「一个模型都没有」，没有任何解释。

1.7 的 changelog 明确说 this 类问题以前只表现为 `Model not found` / `No API key found`，
而 1.7 起 `createAgentSessionServices()` 会把它作为 warning 放进 `diagnostics` ——
也就是说**这不是回归，是 1.7 刚给了修它的材料**。我们自己的
`lib/models-config-validate.ts` 其实认得这个错，但它只在 **PUT** 路径上跑，
读路径（`GET /api/models-config` / `/api/models`）不经过它。记在 `docs/tech-debt.md` §50。

**后续（同一轮，独立提交）**：真正的根因不是「校验没跑」，而是 **pi 在这种文件上不抛错** ——
`ModelConfig.load()` 整份作废、`getAvailable()` 正常返回空列表。修法是读 pi 自己的结论：
`/api/models` 现在把 `modelRuntime.getError()` 交给 `lib/models-config-diagnostic.ts` 分类，
列表为空时按总失败下发（不带 `modelList`）。没有复用 `validateModelsConfigFields()`，因为那份规则
故意与 SDK schema 不等价。§50 已标为已修复，残留（编辑器 GET 仍无 `configError`）记在那里。

## 风险与回退

- 回退就是三个包改回 `1.4.0` + 三处 `Type` 导入改回 pi-ai + 移除 `typebox` 依赖
  + 恢复审计例外（**不建议**：那条例外的复审条件已经用掉了）。
- 未覆盖：`kiro` 的成功路径（provider 侧 404）、真实工具结果图片走 SSE 预算
  （由 `test:api` 15af 的合成探针覆盖）、1.7 新增的 `Usage.cost.totalFromProvider`
  与 `pi.exec` 的 `maxBuffer`（本仓库尚未使用）。