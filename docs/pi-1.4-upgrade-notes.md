# pi SDK 1.4.0 升级说明（分支 `feat/pi-1.4-upgrade`）

> 目的：`npm audit` 里 4 个 high 全部来自 pi SDK 的传递依赖
> （`undici`、`zod`、`brace-expansion`、`source-map-js`），修复版本要 SDK 1.4.0。
> 本分支完成编译与无模型路径的运行时验证；**需要一次真实模型对话后再合并**。

## 代码变更

| 位置 | 变更 | 原因 |
|---|---|---|
| `lib/pi-types.ts` | `preflightResult` 由 `(success: boolean)` 改为 `(disposition)`；`steer`/`followUp` 返回 `"handled" \| "queued"`；新增 `systemPrompt` / `thinkingLevel` 只读 getter | 1.4 的 `PromptDisposition` / `QueuedInputDisposition` |
| `lib/system-prompt-extension.ts`（新） | `before_agent_start` 返回 `{ systemPrompt }` 实现整段替换；prompt 通过挂在 session 上的 box 传递 | 1.4 中 `agent.state.systemPrompt` 变成只读 getter，旧的 `_baseSystemPrompt` 写入会抛 `Cannot set property systemPrompt` |
| `lib/rpc-manager.ts` | 删除对 `agent.state.systemPrompt` 的写入；`applyThinkingLevel` 只调用 `setThinkingLevel`；`get_state` 用 `getSessionSystemPrompt` | 同上 |
| `lib/rpc-manager.ts` | `PlainTextTheme` 补 `muted` 等 fallback 目标；主题改为懒加载 + stub 兜底 | 1.4 的 `Theme()` 校验 token fallback，缺少 `muted` 直接抛错并让所有路由 500 |
| `lib/rpc-manager.ts` | `piSystemPrompt` 改用 `session.systemPrompt` 公共 getter | 不再依赖 `agent.state` 内部结构 |

## 已完成的验证（临时 agent dir，端口 30147）

- `tsc` / `lint` / `npm test` 150 通过
- `POST /api/agent/new`（`createAgentSessionServices` + `createAgentSessionFromServices` + `bindExtensions`）→ 200
- `GET /api/sessions/<id>`、`POST /api/agent/<id>` `get_state` / `get_tools` / `set_thinking_level` / `set_model` / `bash` → 全部 200
- `executeBash` 返回真实输出（`hello-from-1.4`）
- SSE `events?replay=1` 正常；`/api/models`、`/api/skills`、`/api/plugins` 正常
- 组合后的 system prompt 已生效（6651 字符，含 tool 段与 widget capability）
- 服务端日志无 `⨯`、无扩展绑定错误

## 真实模型回归（2026-10-25，deepseek-flash，临时 agent dir + 符号链接凭据）

| 场景 | 结果 |
|---|---|
| 流式文本（`text_start`/`text_delta`/`text_end`） | ✅ delta 正确、`message_end`/`agent_settled`/`prompt_done` 齐全 |
| 工具调用（`toolcall_*` 流 + `tool_execution_start/end`） | ✅ 读到文件内容并正确作答 |
| 会话中途 `set_tools` 打开工具 | ✅（修复后，见下） |
| 工具保持关闭 | ✅ prompt 无工具段，模型不再假装能读文件 |
| 中途 `abort` | ✅ 179 个 delta 后干净回到 idle，队列为空 |
| `steer`（流式中） | ✅ 被采纳并在本轮末尾生效，队列清空 |
| `follow_up`（流式中） | ✅ 同一轮内追加，队列清空 |
| `compact`（短会话） | ✅ `409 {"error":"Conversation is too short to compact","code":"COMPACTION_ERROR"}` |
| `fork` | ✅ 返回新 sessionId |

### 长会话压缩（成功路径，2026-10-25）

用真实长会话（复制一份 379 KB / 82 条消息的会话到临时 agent dir）执行 `compact`：

- 结果 `{"tokensBefore":99178,"tokensAfter":19169,"reducedBy":80009}`，耗时 28s
- 事件 `compaction_start` → `compaction_end`；会话文件追加 `compaction` 条目
  （summary 4462 字符，`firstKeptEntryId` / `tokensBefore` 已写入）
- 重新读取会话：`messages` 41 条、`entryIds` 41 条（对齐），首条为压缩摘要，
  `context.compactions = [{entryId, shadowedCount:42}]`
- `GET /api/sessions/<id>/shadowed` 返回 1 组、42 条被折叠消息
- `get_state.isCompacting` 回到 false

未覆盖（2026-10-25 记录）：plot/memory 扩展工具的真实模型调用、子代理。
2026-10-27 已用 deepseek-flash 补测：plot `kernel_plot_run`、memory、subagent 通过；goal 验证后
按用户决定移除。`kernel_plot_render`/save 依赖的 `@seqyuan/kernel-lite-core@0.2.1` 没有 render API，
已随工具一起移除。详见 `docs/extension-verification.md`。

### 回归中发现并修复的两个既有 bug

1. **`set_tools` 后 system prompt 的工具段是启动快照**（0.84.2 上同样复现，非升级引入）。
   模型会输出 DeepSeek 原生 `DSML` 工具调用文本而不是真正调用工具。
   修复：prompt 改为每轮在 `before_agent_start` 里用 pi 当轮渲染结果组合
   （`lib/system-prompt-extension.ts` 的 `compose`），并在 handler 里按 pi 约定先对齐
   `event.systemPromptOptions.selectedTools`；会话创建时不再传窄工具白名单
   （否则 pi 不会为后续激活的工具生成 prompt 片段），改为创建后用 `setActiveToolsByName` 收窄。
2. **`compact` 的领域错误被错误脱敏**（0.8.139 引入）：路由把 `CompactionError` 当 500 通用错误，
   用户看不到「会话太短」。修复：`isCompactionError()` + `expose: true`，返回 409 + code。

## 风险与回退

- 分支未合并；`main` 仍是 0.84.2。
- 回退：`git checkout main`，重新 `npm install --include=dev`。
- 升级后包体积变化：pi 1.4 新增 `pi-tui` / `pi-mcp` / `pi-codemode` 等依赖，发布前需确认
  `npm run pack:check` 的运行时依赖白名单仍然成立（pi 的三个包都在白名单内，其余为它们的传递依赖）。
