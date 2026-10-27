# 任务 G：会话规模（分页 / 加载更多 / 冷启动预算）

> 状态：**已完成**（待发版）。仅作回溯参考，不要再执行。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（「Session browsing」「Session list live refresh」「File access boundary」视需要）
2. `docs/roadmap-0.9.md` §2.G
3. `app/api/sessions/route.ts`、`lib/session-reader.ts`（`listSessionsForCwd` / `listSessionsFast` /
   `SESSION_LIST_HEAD_BYTES` / `SESSION_LIST_TAIL_BYTES`）、`lib/session-projection-cache.ts`
4. `components/SessionSidebar.tsx`（1576 行，项目分组与「加载」状态）
5. `scripts/ui-fixture.sh`、`scripts/ui-smoke.mjs`

## 背景（证据）

真实数据：622 个会话 / 71 个项目目录 / 单文件最大 51 MB。当前 `/api/sessions?cwd=` 返回该目录**全部**会话摘要，
侧栏一次性渲染。数据翻倍后会出现可感知卡顿。

## 目标

1. `scripts/ui-fixture.sh --many N`：生成 N 个最小合法会话（header + `model_change` + 1 条 user 消息），
   分散到 5 个项目目录。
2. `scripts/bench-sessions.mjs`：调用 `/api/sessions?cwd=…`（冷/热各 5 次）输出 p50/p95；冷启动前删除投影缓存目录。
3. 服务端分页：`GET /api/sessions?cwd=&limit=&offset=`，默认 `limit=200`，返回 `hasMore` 与 `total`；
   **不带 `limit` 的旧调用保持返回完整列表**（兼容）。
4. 侧栏：每项目默认 50 条 + 底部「Load more」（按 50 递增），保留现有 `chatCount` 显示。
5. 写 `docs/session-scale.md`：夹具规模、冷/热 p50/p95、后续可选优化（虚拟列表）的触发条件。

## 步骤

1. 先做基准（步骤 1–2），把**改动前**的数字记进 `docs/session-scale.md`。
2. 服务端分页（单独提交）：`listSessionsForCwd` 接受 `{limit, offset}`，路由透传并返回 `hasMore/total`；
   注意项目索引缓存（`lib/session-list-cache.ts`）的 key 要包含分页参数。
3. 客户端「Load more」（单独提交）：`SessionSidebar` 为每个 cwd 维护 `visibleCount`，请求 `limit=visibleCount`；
   切换项目时重置。不要影响 `session-index/events` 失效逻辑。
4. 复测，与基线对比；若 p95 仍 > 500ms，再讨论虚拟列表（**先测再优化**，不要直接引入依赖）。
5. 扩展冒烟：`--many 300` 夹具下，断言侧栏渲染 ≤ 50 行/项目 + 点「Load more」后增多且无请求循环。

## 验收

- 1000 会话夹具：冷启动 `/api/sessions` p95 ≤ 800ms、热态 ≤ 200ms（记录机器信息）。
- 旧调用（无 `limit`）行为不变；`hasMore/total` 正确。
- 冒烟全绿（新增「Load more」检查）；无请求循环（沿用现有守卫）。
- `tsc` / lint / `npm test` 全绿。

## 提交与发布

- 三次提交：`chore(dev): session fixture + benchmark`、`feat(sessions): paginate the session list`、
  `feat(sidebar): load more sessions`。
- 发版按 `AGENTS.md`；**push 前贴出基准对比与冒烟结果**。

## 不要做

- 不要在无基准数据时引入虚拟列表库或重写侧栏。
- 不要修改会话文件格式；不要动真实 `~/.pi/agent`（用夹具目录）。
- 不要让分页破坏 `session-index/events` 的失效/重拉逻辑。
