# 任务 D：扩展与子代理的真实模型验证

> 状态：**已完成**（2026-10-27，deepseek-flash，用户已授权）。goal 验证后按用户决定移除；
> `kernel_plot_render`/save 因 kernel-lite-core 0.2.1 无 render API 一并移除；`kernel_plot_run` 保留。
> 见 `docs/extension-verification.md`。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（「Extension UI bridge」「Model runtime (pi 1.4)」「Hook callbacks must be identity-stable」）
2. `docs/roadmap-0.9.md` §2.D
3. `docs/pi-1.4-upgrade-notes.md`（末尾「未覆盖」段）
4. `lib/plot-kernel-extension.ts`、`lib/memory-extension.ts`、`lib/goal-mode-extension.ts`、`lib/subagents.ts`
5. `components/PlotKernelsConfig.tsx`、`components/ToolsPanel.tsx`（Memory）、`components/SubagentPanel.tsx`

## 前置：需要用户明确许可

本任务**会调用真实模型**（少量费用）并**读取用户的凭据**。开工前必须先得到用户一句明确许可；
未获许可时：只做静态检查与「环境缺失」记录，不要调用模型。

许可后的环境（**符号链接，不复制、不写真实目录**）：

```bash
mkdir -p /tmp/ext-verify/cwd
ln -s ~/.pi/agent/auth.json  /tmp/ext-verify/auth.json
ln -s ~/.pi/agent/models.json /tmp/ext-verify/models.json
npm run build
PI_CODING_AGENT_DIR=/tmp/ext-verify node_modules/.bin/next start -p 31300 -H 0.0.0.0 &
```

用最便宜的模型（如 `deepseek-flash`），每个用例**一句话 prompt**，控制成本。

## 目标

把 5 条路径各自跑通并记录证据；发现 bug 就修 + 加回归用例。

| # | 路径 | 工具名 | 期望 |
|---|---|---|---|
| 1 | plot kernel | `kernel_plot_run`（另有 `render` / `inspect` / `stop` / `artifacts`） | `tool_execution_*` 正常；结果含 `details.schema==="kernel-plot.render.v1"` 时图片**不被** defer；`POST /api/plot-kernels/save` 用 replay token 落盘 |
| 2 | memory | `retain` / `recall` | `~/.pi/agent/memory`（临时目录下）落盘；`/api/memory/promote` 可用；`ToolsPanel` Memory 能列出 |
| 3 | goal | `goal` | `session-meta` 的 `goal` 字段写入；UI 徽标显示；`/api/sessions/<id>` 返回 `sessionMeta.goal` |
| 4 | subagents | `subagent`（`pi-subagents` 包） | `/api/subagents/status` 状态流转 running → completed；`SubagentPanel` 无报错 |
| 5 | 事件面 | — | 全程无 `pageerror`、无未处理 rejection；会话文件出现对应条目 |

## 步骤

1. 先确认每个工具在 `get_tools` 里（`POST /api/agent/<id> {type:"get_tools"}`）→ 不存在就记录「环境未启用」，不硬造。
2. 用 Playwright（`/home/seqyuan/.pi/agent/skills/webapp-testing`）或 curl + SSE 跑用例；
   每个用例记录：prompt、关键事件类型、渲染结果、耗时、失败日志。
3. 用例 1 额外验证保存链路：拿到事件的 replay token → `POST /api/plot-kernels/save {replayToken, format:"png"}` → 断言文件存在。
4. 用例 4 若 `pi-subagents` 未安装（`/api/subagents/status` 返回未就绪）→ 记录为「环境缺失」。
5. 写 `docs/extension-verification.md`：用例表 + 结论 + 发现的问题（含修复提交号）。
6. 修 bug 时遵循「先写会失败的用例（若可行）→ 修 → 复跑」。

## 验证

```bash
node_modules/.bin/tsc --noEmit && npm run lint && npm test
npm run smoke:ui          # 33/33（若改了前端）
```

清理：`kill` 掉 31300 端口进程，`rm -rf /tmp/ext-verify`（含符号链接与会话文件）。

## 提交与发布

- 有修复才提交（`fix(extensions): …`），并附 `docs/extension-verification.md`。
- 纯验证无改动 → 只提交文档；发版按 `AGENTS.md`，**push 前确认**。

## 不要做

- 不要把 `auth.json` 复制到 `/tmp`（只符号链接），不要修改真实 `~/.pi/agent` 的任何文件。
- 不要为了「跑通」而把用例改成不触发工具（例如允许模型只回文本）——那不是验证。
- 不要在未获许可时调用真实模型。
