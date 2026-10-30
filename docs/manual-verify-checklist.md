# 发版前手动验证 Checklist(0.8.126 候选)

> 目标:在真实浏览器里确认本次会话架构修复生效,再决定发版。
> 前置:已通过 `tsc --noEmit`、定向 lint、单测 15/15(这些我已跑过,无需重复)。

---

## A. 「吐一半」修复(P0-1 流停滞自愈 + 守卫放宽 + P0-2 顺序)

**场景 A1:正常长回复**
1. 打开一个会话,发一条会触发长回复/多工具轮换的消息(如「重构 XX 模块」或涉及多次 bash 的任务)。
2. **期望**:回复从头流到尾完整落定;过程中切走 tab 再切回来,内容仍完整;底部状态条在工具执行时显示「Running xxx…」,结束后正常出文字。
3. **通过条件**:不再出现「流到一半停住、要刷新才出全」的现象。

**场景 A2:中途刷新恢复**
1. 发一条消息,在流式输出进行到一半时刷新页面。
2. **期望**:刷新后已持久化的消息完整显示;会话状态正确(仍在跑就继续流,已结束就停 idle);**不需要二次刷新**才能看到完整内容。
3. **通过条件**:刷新一次即可看到完整消息。

**场景 A3:后台长时间停留**
1. 发消息后把 tab 切到后台 1–3 分钟再回来。
2. **期望**:恢复前台时自动 reconcile,消息完整,不出现半截。

---

## B. 折叠消息展开(P0-3)

1. 打开一个**有过压缩历史**的会话(手动压缩过或自动压缩过)。
2. **期望**:
   - 压缩摘要那条 user 消息下方有「Show N compacted messages」按钮(N=被折叠条数)。
   - 点击后展开显示原文,每条带 User / Assistant 标签,可滚动,可「Hide」收起。
3. 同时验证:**大会话首屏不卡**——首屏只加载尾部消息,点击展开才拉取被折叠历史。
4. 若无压缩历史的会话:**不出现**该按钮(回归:普通会话界面无变化)。

---

## C. 压缩反馈 + 错误分类(P1-3)

1. 在**较长会话**里触发压缩(输入栏 `/compact` 或压缩按钮)。
2. **期望**:压缩成功后斜杠菜单里显示绿色提示 `Compacted ~N → ~M tokens (−K)`。
3. 在**极短会话**(几条消息)里触发压缩。
4. **期望**:显示清晰的中文/友好错误(「Conversation is too short to compact」),而不是一坨原始报错。
5. 回归:压缩过程中按钮进入「停止压缩」状态,可中止。

---

## D. 冷启动 / 列表性能(P1-1 投影缓存)

1. 打开侧边栏刷新会话列表,观察加载速度。
2. 检查 `~/.pi/agent/session-projections/index.json` 已生成,且包含会话条目。
3. **期望**:第二次及以后的列表刷新明显更快(命中投影缓存);重启 dev server 后首次列表加载也比之前快。
4. 回归:删除一个会话后,列表正确移除它(投影条目同步清理)。

---

## E. 既有「periodic-fork guard」功能(随本次发版,需确认)

> 0.8.146 的 fork guard 改动；发版前按下面逐项确认。

1. 在一个上下文较大的会话(>180k tokens 输入)里,**期望**出现 fork 建议 banner(「上下文已使用 N tokens,建议 fork 新会话」)。
2. 点击「Fork 新会话」,**期望**先弹出确认框,确认后创建带 handoff 摘要的子会话,新会话上下文很小。
3. 自动 fork **默认关闭**:设置页 → Sessions → 打开 “Auto-fork long sessions” 后,超过 autoTokens(默认 400k)且空闲时才会自动 fork 一次。
4. 设置页 Sessions 页有两个开关（Fork suggestion / Auto-fork）和三个阈值,保存后当前会话立即生效；旧配置（无 `forkSettingsVersion`）即使写着 `forkEnabled: true` 也显示为关闭。

---

## F. 不回归项(快速过一遍)

- 新建会话 → 发消息 → 正常流式 + 落盘。
- 多开两个会话 tab,分别发消息,**两边都能同时流式输出**。
- 分支导航(BranchNavigator / Continue)、fork 按钮、模型/工具切换仍正常。
- 删除会话、重命名会话正常。

---

## 通过标准

- A–D 全部通过 → 可以进入发版流程(patch 0.8.126)。
- E 若有问题 → 先单独确认 fork-guard 是否要随本次发布,或拆分提交。
- 任一 P0 项不过 → 先修,不发版。

---

## E. API 凭据矩阵(0.8.138 安全批次)

> **已自动化：`npm run test:api`**（`scripts/api-smoke.mjs`，26 项；需要先 `npm run build`）。
> CI 的 `build-and-smoke` job 会跑同一份构建产物。本矩阵保留为人工复核清单（清单第 17/18 行的 gateway
> 进程行为仍需手工执行）。

> 临时实例:`PI_CODING_AGENT_DIR=/tmp/annovibe-verify`,监听 `0.0.0.0`,
> 写入 `web-auth.json`(bcrypt)使 `authEnabled=true`,`im/gateway.json` 写入
> `{"token":"test-token"}`。
> 用 **LAN IP**(不是 127.0.0.1)访问,模拟远程客户端。

| # | 请求 | 期望 |
|---|---|---|
| 1 | 无 cookie → `GET /api/sessions` | 401 |
| 2 | `Host: localhost` → `GET /api/im/gateway-token` | 401(该端点已删除) |
| 3 | `Host: localhost` → `POST /api/im/turn`(无 Bearer) | 401 |
| 4 | `X-Forwarded-For: 127.0.0.1` → `POST /api/im/turn` | 401 |
| 5 | `Host: localhost` → `PATCH /api/im/project` | 401 |
| 6 | `Host: localhost` → `POST /api/memory/promote` | 401 |
| 7 | 正确 Bearer → `POST /api/im/turn` | 200(`IM not enabled` 即可,证明已过鉴权) |
| 8 | 错误 Bearer → `GET /api/im/projects` | 401(路由内验签) |
| 9 | `x-annovibe-internal-token` → `GET /api/internal/runtime` | 200 |
| 10 | 无凭据 → `GET /api/internal/runtime` | 401 |
| 11 | 登录后 `PATCH /api/skills` 指向 allowed roots 外的文件 | 403 |
| 12 | 登录后 `PATCH /api/skills` 指向 loader 返回的 `SKILL.md` | 200,文件只改 frontmatter |
| 13 | 无 cookie → `GET /api/debug-models` | 401 |
| 14 | `Host: evil.example` → 任意 API | 403 |
| 15 | 跨站 `Origin` + `Sec-Fetch-Site: cross-site` → 任意 API | 403 |
| 16 | 删除 `web-auth.json`(无密码模式)→ `GET /api/sessions` | 200 |
| 17 | 删除 `im/gateway.json` 后启动 `node bin/annovibe-im-gateway.js` | 自生成 token,日志无 401、无 sync 请求 |
| 18 | 同一 agent dir 启第二个 gateway | 退出并提示 `another gateway is already running` |
| 19 | 反代拓扑（`ANNOVIBE_TRUST_PROXY_HEADERS=1` + 代理发 `X-Forwarded-Host: <域名>` 与 `X-Forwarded-Proto: https`），浏览器带 `Origin: https://<域名>` → `GET /api/models` | 200；不设该变量时同一请求 403 |
| 20 | 同上但未把域名放进 `ANNOVIBE_ALLOWED_HOSTS`，`Host: <域名>` → 任意 API | 403（Host 允许列表只看 `Host`） |

附加检查:`stat -c %a ~/.pi/agent/web-auth.json` = `600`;TOTP 设置页在
`requireMode=untrusted` 且未设 `ANNOVIBE_TRUST_PROXY_HEADERS` 时显示警告;同一变量也决定
`X-Forwarded-Host`/`X-Forwarded-Proto` 是否参与同源校验(第 19 行)。
