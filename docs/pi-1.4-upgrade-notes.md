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

## 待人工验证（需要真实模型，未在升级中执行）

1. 发送一条会触发**流式文本 + 工具调用**的 prompt：确认 delta 流、`toolcall_*` 事件、工具执行进度都正常。
2. 中途 **abort**，再发一条：确认 `abort` → `agent_end` → 可继续输入。
3. **steer / follow-up** 各一次：确认排队计数 `pendingMessageCount` 与 `clear_queue` 正常。
4. 长会话 **compact** 一次：确认 `compaction_start/end` 与上下文重建。
5. **fork** 一条用户消息，再切回原会话：确认 `entryIds` 映射与 wrapper 销毁逻辑没有被 1.4 的 session 事件顺序影响。
6. 扩展面板（plot kernel / memory / goal）各调用一次工具，确认 `defineTool` 注册与结果渲染正常。
7. 子代理（`pi-subagents` 可用时）跑一次。

## 风险与回退

- 分支未合并；`main` 仍是 0.84.2。
- 回退：`git checkout main`，重新 `npm install --include=dev`。
- 升级后包体积变化：pi 1.4 新增 `pi-tui` / `pi-mcp` / `pi-codemode` 等依赖，发布前需确认
  `npm run pack:check` 的运行时依赖白名单仍然成立（pi 的三个包都在白名单内，其余为它们的传递依赖）。
