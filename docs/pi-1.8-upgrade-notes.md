# pi SDK 1.8.0 升级说明

三个包 `@earendil-works/pi-ai` / `pi-agent-core` / `pi-coding-agent` 从 `1.7.0` 精确升到
`1.8.0`（同一 monorepo 的同一次发布，必须同版）。`next` 保持 `16.4.6`，Node 下界不变
（`engines.node` 仍是 `>=22.19.0`）。

**触发原因是安全门禁，不是新特性**：`node scripts/audit-prod.mjs` 在 2026-12-04 变红，
`GHSA-M6QR-M48X-3XHH`（cross-spawn 反斜杠参数注入，high）落在 `1.7.0` 精确钉死的
`cross-spawn@7.0.6` 上。1.8.0 钉 `cross-spawn@7.1.2`，两条 cross-spawn advisory
（`GHSA-GHV9-86VM-4V8M` / `GHSA-M6QR-M48X-3XHH`）一起消失。

## 代码变更：零

`tsc --noEmit` 升级后首跑 **0 错**，一行源码都没改。兼容面逐项核对过：

| 面 | 1.7.0 | 1.8.0 | 结论 |
|---|---|---|---|
| `cross-spawn` | 7.0.6（精确钉）| 7.1.2（精确钉）| 两条 advisory 关闭 |
| `typebox` | 1.3.27 | **1.3.27** | 我们的直接依赖**不用动**，`lib/sdk-pin.test.mjs` 的等式仍成立 |
| `undici` | 8.12.4 | 8.12.4 | 不动（1.7 那次删掉的降级 override 没有回来）|
| `minimatch` | 11.0.3 | 11.0.9 | 我们的 `overrides: 11.0.10` 仍在 SDK 钉版**之上**，保留（同 major patch）|
| `pi-mcp` | 1.7.0 | 1.8.0 | 一并跟上，它也是 cross-spawn 的另一个消费者 |
| `engines.node` | >=22.19.0 | >=22.19.0 | 不变 |

session 仍是 version 3；`createAgentSession*` / `prompt` / `fork` / `executeBash` /
`ModelRuntime` / `SettingsManager` / `ProjectTrustStore` / `exportFromFile` / 扩展事件签名
都没变。`findCutPoint` / `DEFAULT_COMPACTION_SETTINGS` 仍从主入口导出（`lib/rpc-manager.ts`
的 `compact` 前置检查依赖它们，`tsc` 与活体压缩都验证过）。

## 审计例外：删除，白名单归零

`scripts/audit-prod.mjs` 里 cross-spawn 那条**带复审触发的显式例外**按约定在同一个 commit
删除 —— 它的复审条件就是这次升级。现在 `ALLOWED_ADVISORIES` 是**空表**，
`node scripts/audit-prod.mjs` → `no un-allowlisted advisories (0 allowlisted)`。

**为什么不是 override**：`overrides` 只对本仓库根生效。用户 `npm i -g @seqyuan/annovibe`
时，树里 `@earendil-works/pi-coding-agent` 精确钉的仍是旧 cross-spawn —— 加 override 只能把
我们的门禁刷绿，发布的树依旧带 advisory。那正是 AGENTS「台账写绿、实测红」那类自欺，
所以唯一的修法是让**依赖图本身**换掉钉版。

## 新增守卫

`lib/sdk-pin.test.mjs`（+1 例，共 8 例）：

- 新增「装上的是 7.1.0 之后的 cross-spawn」——**读磁盘上的 `node_modules/cross-spawn/package.json`，
  不读 SDK 的声明**。同一个陷阱已经吃过一次：SDK 的 `package.json` 写的是它的选择，不是解析结果。
- 原来只钉 minimatch 那条例外的断言，扩成三个 id 一起钉：
  `GHSA-G3HV-75WG-M249`（minimatch，1.7 时代删的）、`GHSA-GHV9-86VM-4V8M`、`GHSA-M6QR-M48X-3XHH`。

**阴性对照**：把 `GHSA-M6QR-M48X-3XHH` 加回 `ALLOWED_ADVISORIES` → 恰好那一条变红；恢复即回绿。

## 离线门禁（克隆 `/tmp/annovibe-verify-08229`，生产构建）

| 门禁 | 结果 |
|---|---|
| `tsc --noEmit` | 0 |
| `npm run lint` | 0 warning |
| `npm test` | **1536 / 1536**（0 skip）|
| `npm run test:api` | **137 / 137** |
| `npm run smoke:ui` | **104 / 104** |
| `npm run smoke:pack` | **4 / 4** |
| `node scripts/check-npm-pack.mjs` | OK（926 files / 8531 KiB packed）|
| `node scripts/audit-prod.mjs` | 通过，**0 条白名单** |

`npm test` 里 `lib/subagent-ceiling-contract.test.mjs`（对**装上的** `pi-subagents@0.90.0`
调 `resolvePiLaunchToolPlan()`，2 例）**不 skip 且全绿** —— 那是唯一能发现上游重命名的断言，
它解析的是 agent dir 里真实安装的包，不读 SDK 的声明。

`smoke:ui` 第一次跑出现 3 条红（`sidebar shows fixture project` / `project dropdown lists
cwd-b` / `session row selects it` / trust banner），**不是升级回归**：那是复用了一份被上一次
跑污染的 fixture（trust 已被点过、项目注册表只写了一半）。按 AGENTS 的规矩重跑
`ui-fixture.sh` 从干净目录再来一次 → 104/104。fixture 脚本不会自己 `mkdir -p "$ROOT"`，
目录必须先存在，否则 `models.json` 那步会失败而其余步骤照样"成功"。

## 真实模型回归（2026-12-04，临时 agent dir + 符号链接凭据，端口 31310）

`~/.pi/agent/{auth,models}.json` **符号链接**进 `/tmp/pi18-live`，`settings.json` 用**拷贝**
（`compaction.keepRecentTokens: 400`，并从拷贝里删掉 `packages`，避免把用户的包列表拉进来），
`npm/` 也符号链接（只读）。回归结束核对：三个真实文件的 size / mode / mtime **逐字未变**。

| # | 断言 | 结果 |
|---|---|---|
| L1 | 新会话（`deepseek`，非 openai.com 的 baseUrl）| PASS |
| L2 | 真实流式回复、线上仍是 delta-only（`partial` / cumulative `message` 均 0）| PASS（116 个 delta）|
| L3 | `prompt_done` + `agent_settled` + `message_end` 都到达 | PASS |
| L4 | 真实 bash 工具调用拿到 `pi18-live-ok` | PASS |
| L5 | 工具结果无 `isError` | PASS |
| L6 | shell 模式（`!`）跑通并回报 `bash_done` | PASS |
| L7 | fork 出新会话且新 id 可读回 | PASS |
| L10 | 手动压缩**成功路径**（真实摘要）| PASS（5309 → 2789 tokens）|
| L11 | 手动压缩**失败路径**分类 | PASS（409 `COMPACTION_ERROR`）|
| L8 | `anthropic-messages` 第三方网关（`kiro`）| **provider 侧 404**，见下 |
| L9 | `subagent_capabilities` 快照 | PASS（installed 0.90.0 / `configured: false`）|

**L8 与 1.7 那次同一个结论**：网关对 `claude-sonnet-5-5` 返回
`404 model_not_found ... not configured for any group available to this request`，
错误被我们的管线正确接住（`stopReason: "error"` + `errorMessage` 落到 transcript）。
它验证的是**错误路径**，成功路径仍待该 key 的分组恢复。

**L9 的活体子 agent 没跑**：临时 agent dir 里 pi-subagents 是 `installed: true /
configured: false`，扩展没装配。子 agent 的契约由离线门禁里的
`subagent-ceiling-contract.test.mjs`（对 0.90.0 实测）覆盖，这一条只证明能力快照仍如实回答。

### 探针自己踩的三个坑（留档，下次别再当回归）

1. **`prompt_done` 在 `agent_settled` 之后**。实测顺序
   `… turn_end → agent_settled → prompt_done → agent_end`；第一版探针以 `agent_settled` 为终止帧，
   于是"没看到 prompt_done"。终止帧要用 `agent_end`。
2. **`entryIds` 不在 `GET /api/sessions/[id]` 的顶层**，在 `context.entryIds`。第一版拿不到 →
   `fork` 传 `undefined` → 500 `Internal server error`（看起来像回归，其实是我传错了参数）。
3. **压缩的"太短"是我们自己的前置检查**：`findCutPoint(..., keepRecentTokens)` 之后
   `historyEnd <= boundaryStart` 就报 `too-short`。所以**单轮对话永远压缩不了**，而且
   前一个 prompt 还没跑完就发下一个会被 409 挡掉 —— 第一版探针因此只攒了一轮。

## 风险与回退

- 回退就是三个包改回 `1.7.0` 并恢复审计例外（**不建议**：那条例外的复审条件已经用掉了，
  而它是这两条 Windows advisory 的唯一防线）。
- 未覆盖：`kiro` 的成功路径（provider 侧 404）；真实工具结果图片走 SSE 预算
  （由 `test:api` 15af 的合成探针覆盖）；Windows 上的 cross-spawn 行为
  （部署与 CI 都是 Linux，7.1.2 修的正是 Windows 的 .bat/.cmd 转义路径）。
