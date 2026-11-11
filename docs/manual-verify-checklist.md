# 手动验证 Checklist（**历史快照**：0.8.126 那一批）

> **这是一份历史快照，不是当前待办。** 它记录的是 0.8.126 那批会话架构修复在真实浏览器里的
> 手工验证清单；其中「单测 15/15」之类的基线数字早已过期（当前见 `docs/NEXT-SESSION-HANDOFF.md`）。
> 现在浏览器回归的**长期**入口是 `npm run smoke:ui` 与 `npm run test:api`（当前断言数见 `AGENTS.md`），
> 本文件只在需要复现当年那次判断时才翻。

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

> **已自动化：`npm run test:api`**（`scripts/api-smoke.mjs`，62 项；需要先 `npm run build`）。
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
| 14 | 设密码时 `Host: evil.example` → `GET /api/sessions`（无 cookie） | 401（Host 放行，凭据拦住；ADR-0005） |
| 14b | 无密码模式 `Host: evil.example` → 任意 API | 403（白名单在无密码时仍强制） |
| 15 | 跨站 `Origin` + `Sec-Fetch-Site: cross-site` → 任意 API | 403 |
| 16 | 删除 `web-auth.json`(无密码模式)→ `GET /api/sessions` | 200 |
| 17 | 删除 `im/gateway.json` 后启动 `node bin/annovibe-im-gateway.js` | 自生成 token,日志无 401、无 sync 请求 |
| 18 | 同一 agent dir 启第二个 gateway | 退出并提示 `another gateway is already running` |
| 19 | 反代拓扑（代理发 `X-Forwarded-Host: <域名>` 与 `X-Forwarded-Proto: https`，**不设** `ANNOVIBE_TRUST_PROXY_HEADERS`），浏览器带 `Origin: https://<域名>` → `GET /api/models` | 200（ADR-0005：转发头始终参与同源判断） |
| 20 | 显式 `ANNOVIBE_ALLOWED_HOSTS=<域名>` 启动后，`Host: other.example` → 任意 API | 403（显式配置恢复强制白名单）；`Host: <域名>` 仍 200/401 |

附加检查:`stat -c %a ~/.pi/agent/web-auth.json` = `600`;TOTP 设置页在
`requireMode=untrusted` 且未设 `ANNOVIBE_TRUST_PROXY_HEADERS` 时显示警告;同一变量现在只管
`X-Forwarded-For`（TOTP 受信 IP / 登录限速），不再影响同源校验(第 19 行)。

## G. 模型配置（多项目 / 凭据写-only）

> `?cwd=` 的 HTTP 往返断言已自动化：`npm run test:api`（`scripts/api-smoke.mjs` 的 15q–15t；
> 需要先 `npm run build`）。15q–15s 断言状态码与 `modelList` 类型（400 越界 / 200 允许 / 400 不存在）；
> 15t 在两个都带 `.pi/settings.json` 的 fixture 项目上断言「各自 200 且 `defaultModel`/`modelList`
> 互不污染」（项目级 settings 只有在项目被信任后才生效，脚本里先 `POST /api/project-trust`）。
> 下面这节留给浏览器里的人工复核。前置：`~/.pi/agent/models.json` 里至少有两个 provider，
> 其中一个**只用 `headers`** 认证（例如 `Authorization: Bearer …`，不配 `apiKey`）。

### G1 多项目：默认模型与可见列表互不污染

1. 准备两个不同 cwd 的项目 A / B，分别配置**不同**的默认模型与不同的 `enabledModels`
   （A 只启用 provider-a 的模型，B 只启用 provider-b 的模型）。
2. 各开一个会话，打开 composer 的模型菜单，来回切换两个会话。
3. **期望**：A 的默认模型与可见模型只来自 A 的配置，B 同理；切到项目 B 不会沿用 A（或进程 cwd）的
   默认模型；缓存按 cwd 分键，但同一个 cwd 重复打开命中缓存、列表不抖动。
4. 回归：不带 `?cwd=` 的老调用（`GET /api/models`）行为与升级前一致。

### G2 models.json 损坏：拒绝写盘

1. 把 `~/.pi/agent/models.json` 改成非法 JSON（例如删掉一个 `}`），保留一份 `cp` 备份。
2. **期望**：
   - composer 顶部出现红色 banner（模型目录不可用，带「重试」）；
   - 打开「模型配置」编辑器，顶部出现红色 `configError` 提示；
   - 点保存 → **500 拒绝**，且磁盘上的 `models.json` **内容不变**（`diff` 备份文件确认）。
3. 修回合法 JSON，点 banner 的「重试」→ 列表恢复（`?refresh=1` 会全清缓存）。

### G3 空值保存不抹凭据

1. 打开模型配置编辑器，**不填写任何** `apiKey` / `headers` 输入框。
2. 直接点保存。
3. **期望**：保存成功；对比保存前后的 `~/.pi/agent/models.json`，每个 provider（含 `models[]` /
   `modelOverrides`）的 `apiKey` 与 `headers` 值**完全保持不变**；GET 响应里这些值始终是空串，
   只有 `apiKeyConfigured` / `headersConfigured` / `headersConfiguredProvider` 布尔表可读。

### G4 重命名 provider：key 跟着新名字

1. 在编辑器里把一个已配置 key 的 provider 改名（如 `alpha` → `alpha-2`）并保存。
2. **期望**：`models.json` 里旧名消失、新名拥有原来的 `apiKey`（以及各级 `headers`）；
   模型列表照常可用；再保存一次不会把 key 丢掉。
3. 回归：改名后「测试连接」/「探测模型」仍能通过（服务端按新名字从磁盘回填真实凭据）。

### G5 只用 headers 认证的 provider

1. 在 `models.json` 里给某个 provider 只配 `headers`（不配 `apiKey`），例如
   `"headers": { "Authorization": "Bearer literal-token" }`。
2. 在编辑器里点「探测模型」，再点「测试连接」。
3. **期望**：
   - **「探测模型」成功**（本轮 P2-8 的验收点：discovery 用磁盘上的 provider 级 headers 鉴权）；
   - 「测试连接」也成功（收尾轮已放宽：`auth.auth.apiKey` 为空但 headers 有值时不再提前报
     `No API key found`）。**已知限制**：SDK 的 `ModelRuntime.getAuth()` 对 header-only provider
     返回 `undefined`，若实测仍回 `No API key found for "<provider>"`，记为已知缺口而不是本轮的
     回归 —— 以实际结果为准；
   - 探测出的模型可以加入配置并保存。
4. 取值规则（会踩坑，必须分开验）：
   - `$ENV_VAR` / `!shell-command` 写在 **header 值**里：「测试连接」走 SDK，会解析；
     **「探测模型」不解析**（discovery 只发字面量）→ 探测 401 是预期，不是配置错；
   - 判定条件：把同一个 header 值从 `$TOKEN` 改成一个字面量 token，若「探测模型」从 401 变成功，
     就说明命中的是「不解析」这条口径，而不是网络/地址问题。

### G6 切模型 notice 与 Fork / Continue 目标

1. 在一个已有若干轮历史的会话里切换模型（provider 或 modelId **真的**变化）。
2. **期望**：会话里追加一条 `model-selection` notice（说明「以上回复由 <旧模型> 生成」），
   并且**不会**因此触发新一轮对话。
3. 在同一会话里点 Fork / Continue：目标 entry 正确（notice 之后的消息仍是原消息），
   不出现错位，也不会把 `:extra:` 形式的合成 entry id 发给 SDK。
4. 回归：只改推理强度（effort）不写 notice；notice 写盘失败不影响切模型本身。

### G7 `!shell-command` / `$ENV_VAR` 的执行边界（写进磁盘 vs 请求体）

> `test:api` 的 **21a / 21b** 已把这一条转成断言（负向 + 正向对照），下面是人工复核的肉眼版。

1. **磁盘上是会被执行的**：在 `~/.pi/agent/models.json` 里把某个 provider 的 `apiKey` 或某个 header
   写成 `!cat /tmp/annovibe-sentinel`（或 `$ENV_VAR`），再点「测试连接」/「探测模型」。
   **期望**：服务端会跑该 shell 命令 / 解析该环境变量（命令把结果写到 `/tmp/annovibe-sentinel`
   即证明被执行）；这是**已接受的风险**，只对已认证用户开放（`lib/model-config-value.ts` 只解析磁盘值）。
2. **请求体里不会被执行的**：把同一个 `!cat /tmp/annovibe-sentinel` 放进 `POST /api/models-config`
   的请求体（discovery / test 的 provider 字段），断言哨兵文件**仍不存在**。
   **期望**：`!…` 只是字面量；请求体永远不触发 `execFileSync`。
3. 回归：GET 仍把 `apiKey` / `headers` 值回显为空串（只有 `apiKeyConfigured` / `headersConfigured`
   布尔可读），响应里不出现命令输出或解析后的密钥。
4. 如果哪天需要收缩这个能力：默认关闭 `!cmd` 解析（改环境变量开关），**不要**把它从「磁盘也
   不解析」直接改成「不区分来源就执行」。

## H. PDF 预览与 PDF 附件（自动化之外的人工补充）

> `pdfjs-dist` 是 `devDependency` 但随 `.next` 发布，而且 `npm test` **不加载**它的 worker。
> 两条主路径**已有自动断言**：`scripts/ui-smoke.mjs` 的
> `PDF preview paints the canvas without a pdf error`（`page.render`，并断言没有 fake-worker 回退）
> 与 `PDF attachment extracts text (getTextContent)`（附件文本提取）。
> 本节只覆盖自动化测不到的部分：翻页/缩放、`RenderingCancelledException` 吞噬、畸形文件错误态、目标浏览器基线。
> 升级 `pdfjs-dist`（5.7 → 6.x）时，先让 `smoke:ui` 绿，再人工过这一节。

1. **预览能渲染**：右侧文件树点开一个 `.pdf`（或从文件 tab 打开；`scripts/ui-fixture.sh` 会在
   `cwd-a/smoke.pdf` 生成一份单页样例，自备多页 PDF 时放进同一个项目目录即可）。**期望**第一页真的画出画面
   （不是空白/白色 canvas），工具栏显示 `Page 1 / N`。
2. **翻页与缩放**：多页 PDF 上点 `<` / `>` 翻页，页码跟着变、每页都渲染；点 `+` / `−` 缩放会重渲染
   且不叠影。快速连点翻页时控制台**不该**出现 `PDF render error:`（`RenderingCancelledException`
   应被吞掉）。
3. **附件提取**：在 composer 里附一个 PDF 再发送。**期望**走 `ChatInput` 的 pdfjs 文本提取，
   消息里带上解析出的正文，附件本身仍可见。
4. **畸形文件**：把非 PDF（改扩展名的文本）当 `.pdf` 打开。**期望**顶部是错误态，不白屏、不卡在
   `Loading PDF...`。
5. **浏览器基线**（只有升 6.x 才做）：pdf.js 6 的 `legacy/` 不再 polyfill `Promise.withResolvers`，
   下界是 Chrome/Edge 119+、Firefox 121+、Safari 17.4+；在目标浏览器上重跑 1–2 即可。


## I. 子 agent 控制面（P1，0.8.190）—— 自动化测不到的那一半

> **为什么这一节存在**：`docs/plans/2026-11-05-subagent-three-layer-plan.md` 的 §11 写着
> 「真 RPC 往返不进 CI（需凭据/网络），走 `docs/manual-verify-checklist.md`」，而这一节一直**不存在**
> （审计 R5-N6）。控制面的六条命令在 HTTP 层只有 30e–30j 六条断言，且它们**从未执行过**
> （`docs/tech-debt.md` §22）；`smoke:ui` 的三条只验按钮/文案，用的还是手写夹具。
> 所以「这套东西在真 pi-subagents 上能用」目前**只有这里的步骤能证明**。
>
> 前置：一台**装了** `pi-subagents` 的机器、一个真会话（`pi-subagents` 至少跑过一次子 agent，
> 磁盘上要有 `<sessionsRoot>/<cwd>/<parentBase>/run-<N>/session.jsonl`）、以及一个**没装**
> `pi-subagents` 的对照环境（第二台机器或临时 `PI_CODING_AGENT_DIR`）。
> 打开右侧「子 agent」抽屉才会发请求；抽屉关着时应该**零请求**（Network 面板里不应出现 `subagent_*`）。

**I1. 能力门控：装了才有按钮，没装一个都没有**

1. 装了插件的机器上开一个跑过子 agent 的会话，打开抽屉。
   **期望**：正在跑的行右侧出现两个图标按钮（`打断` = interrupt、`停止` = stop），
   展开行里有引导输入框 + 「发送」。
   **怎么看结果**：Network 里先有一条 `{"type":"subagent_capabilities"}` 的 POST，应答
   `available: true` 且 `actions` 含 `interrupt/stop/steer/status/cost`。
2. 在**没装**插件的环境重复同样的操作。
   **期望**：抽屉里没有任何控制按钮、**也没有成本行**，只有磁盘运行记录列表。
   **失败长什么样**：出现了任何控制按钮（门控漏了）→ `deriveRowActions()` 的能力门控回归；
   出现了 `$` 成本行而按钮为 0（能力缺失但 `cost` 还在 state 里）→ `formatCostLine` 的
   `capabilitiesAllow(..., "cost")` 门控被绕过（0.8.190 就是这个形态，热修后应消失）。

**I2. `stop` 的语义：先 `stopping`，磁盘轮询收敛后才 `stopped`**

1. 对一个**真在跑**的 lane 点「停止」→ 确认弹窗点确定。
   **期望**：行状态立刻变成 `stopping`（琥珀色），**不是** `stopped`；两个按钮变灰不可按。
2. 保持抽屉打开，看 3 s 一次的磁盘轮询（Network 里 `GET /api/sessions/<id>/subagents`）。
   **期望**：子进程真的退出后，行状态变成 `stopped`（或 `complete` / `failed`，取决于退出码），
   按钮按 `deriveRowActions()` 的规则重新出现/消失。
3. 再对一个**不可停**的东西点一次（例如已经 `paused` 的行，或 `complete` / `failed` 的行）：
   按钮不该出现。`paused` **完全不可停**（0.8.192 起它与上游 `terminalState()` 对齐、算终态；
   以前「paused 的 run 根可停」正是 60 s 灰按钮循环的入口，见 `lib/subagent-run-states.ts`）。
   **失败长什么样**：
   - `paused` 的行上出现了「停止」→ H2 回退：`deriveRowActions()` 的 stop 条件又要读
     `state === "paused" && isRoot`，而 paused 的权威快照清不掉 `pending`，点一次就灰 60 s、
     然后按钮回来，可以永远重复。
   - 回执一到就显示 `stopped` → 「受理不是终止」的回归（`applyAccepted` 不该写 `status`）。
   - 一直停在 `stopping` 超过 60 s 且没有「已请求，仍在运行」提示 → 60 s 降级没接上；
     现在它由一个**不依赖 RPC 的定时器**驱动（`expirePending()`），若仍卡住说明那个 effect 没生效。
   - 60 s 之后按钮仍然全灰 → 同一处回归。
   - 行同时显示 `stopped` **和**「已请求，仍在运行」→ 降级后到达的终态没有清 `expired`
     （审计 R6-F3；`applyAuthoritative()` 里 `expired` 必须**无条件**随终态清）。
   - 面板反复自动刷新 Network（>2 次/秒）→ `flushStatus` 的重试纪律回归
     （热修前实测 3.7 请求/秒，见 `lib/subagent-status-poll.ts` 的头注释）。
   - 面板在**一次** 504 之后就再没发过 `subagent_status`（连子 agent 结束也不动）→ 有界复活被删
     （0.8.192 起 `agent_settled` / 重开抽屉 / 距上次失败 ≥30 s 的第一条事件各允许一次探测）。
   - 红框旁边那个「重试」按下去没反应、红框也消不掉 → 通道不可用时**不该**画重试按钮，
     应改成一行「pi-subagents 未安装或不可用」的静态说明（审计 R6-F4）。

**I3. `steer` 真的送到了子 agent**

1. 在一个 `running` 的行上展开，输入一句可识别的短句（例如 `STEER-SENTINEL-1`），
   ⌘/Ctrl+Enter 或点「发送」。
   **期望**：无错误提示；约一个回合后子 agent 的行为/输出里出现这句话。
2. **怎么看结果**（不经 UI，直接看磁盘）：子 agent 的 `session.jsonl` 尾部应出现这条 user 文本：
   ```bash
   ls -t ~/.pi/agent/sessions/<cwd>/<parentBase>/run-*/session.jsonl | head -1 \
     | xargs tail -c 4000 | grep -a "STEER-SENTINEL-1"
   ```
   （`<parentBase>` 是父会话文件名去掉 `.jsonl`；`~/.pi/agent/sessions` 也可能被
   `PI_CODING_AGENT_DIR` 改写。）
   **失败长什么样**：UI 无错但 `grep` 无命中 → 消息进了父会话/被吞；提示
   「子 agent 控制通道不可用（…）」→ 501，bridge 没挂上（检查是否**两个** wrapper 抢了同一条 bus）；
   422 → 参数校验挡了（`mode` 只认 `steer/follow_up/auto`，`message` ≤ 4000 字符）。

**I4. 成本行与 `/subagent-cost` 一致**

1. 展开任一跑过子 agent 的行，读成本行：`parent $X · children $Y · total $Z`
   （末尾 `(下界)` 表示还有未结算的 async 子 agent）。
2. 在同一个会话里执行 `/subagent-cost`（pi 命令，不是 annovibe 的按钮），对比三段数字。
   **期望**：`parent` / `children` / `total` 三个数与命令输出一致（四位小数，按 0.0001 对齐；
   UI 不会 `floor` 金额）。
   **失败长什么样**：数字对不上 → `projectCost()` 投影掉了字段或 `formatCostAmount` 的取整错；
   `total ≠ parent + children` → 上游 `unresolvedAsyncChildren > 0` 时这是**正常的**（下界），
   否则说明账本被截断（`children` 列表有 20 条上限）。

> 这四条都做完，`docs/tech-debt.md` §22 的两条才能关：①30e–30j 未执行、②面板行 `runId` 与
> `asyncSnapshot.runs[].id` 是否同一 id 空间（I2/I4 通过就意味着 overlay 确实落在真实行上）。

## J. 定时任务（0.8.212+，自动化测不到的那一半）

> **为什么这一节存在**：`docs/plans/2026-11-10-automation-design-v2.md` §11 把这条写成了
> 「手动验收（写进 `docs/manual-verify-checklist.md`）」，而自动化能盖住的只有决策层
> （`lib/automation-decisions.test.mjs`）与 HTTP 契约（`test:api` 的 401/200/PATCH 400/run 409）。
> **真跑一个任务、真 kill 进程、真停机三小时、真在无人看管时触发**——这四类只有这里能证明。
>
> 前置：一个已被本应用认识的项目（`POST /api/projects` 注册过，或在这个应用里打开过它；
> 允许根来自「有会话的 cwd + 项目注册表 + `~/pi-cwd-*` + `allowFileRoot()`」，一个从没打开过的
> 目录会得到 `cwd_missing`），以及一份手写的 `~/.pi/agent/automations.json`（`PI_CODING_AGENT_DIR`
> 会改写这个目录）。手写时 `schedule: {"type":"interval","minutes":5}` 是**最小**间隔
> （`MIN_INTERVAL_MINUTES`），`state: "active"`，`nextRunAt` 留 `null` 也行（runner 会用
> `nextSlotAfter()` 补上）。

**J1. `interval: 5` 两次运行，`recentRuns` 两条，`nextRunAt` 不漂移**

1. 写一个 `interval: 5`、`tools: "read-only"`、prompt 为一句固定短句的任务，等 12 分钟。
   **期望**：跑两次；`recentRuns` 恰好两条（`status: "ok"`）；`nextRunAt` 每次都是
   **创建时间 + k × 5 分钟**那一格，不是「上一次 + 5 分钟」。
   **通过条件**：`jq '.tasks[0] | {nextRunAt, recentRuns}' ~/.pi/agent/automations.json`
   两条记录 + 一个落在 5 分钟网格上的未来时间。
   **失败长什么样**：`nextRunAt` 每轮往后挪一点（越跑越晚）→ 槽位从 `now` 推导了，
   违反 §4 第 1 条（15 s 一次的 tick 会把它一点点推后）。
2. 顺手看一眼状态条：`自动化` 行应显示「1 个启用 / 1 个任务」，详情「下一个 HH:MM」。

**J2. `kill -9` 在 running 中途：重启后是 `interrupted`，且不双跑**

1. 任务跑起来之后（`lastStatus: "running"`，`runId` 非空）对服务进程 `kill -9`，再立刻重启。
   **期望**：重启后那条 run 被收成 `lastStatus: "interrupted"` / `lastErrorCode: "interrupted"`，
   `consecutiveFailures` +1，`runId` 清空，`nextRunAt` 被推到**退避之后**（不是原地）。
   **通过条件**：会话文件里只有**一个**该任务的会话；`recentRuns` 不会出现两条同一 slot 的运行。
   **失败长什么样**：永久卡在 `running`（`selectDueTasks` 永远跳过它、也没有错误码）→ 启动自愈用了
   非零的 stale 窗口（`recoverInterrupted(..., 0)` 是启动口径，见 runner 文件头）；重启后 10 秒内
   `lastStatus` 又变回 `running` → 恢复没把 `nextRunAt` 推到退避之后（崩溃循环）。

**J3. 关服务 3 小时：只补一次（`catchUp: true`）**

1. 一个 `interval: 5` 的任务跑过一次后停掉服务，3 小时后再启动。
   **期望**：只补**一次**运行，`recentRuns` 末尾那条带 `catchUp: true`；漏掉的 36 个槽不会被补成
   36 次。停机超过 24 小时则**不补**，由 `skipped` 记录留痕。
   **通过条件**：重启后 5 分钟内恰好多出 1 条 run 记录，`nextRunAt` 指向下一个未来槽。
   **失败长什么样**：一连串补跑（把停机时间当积压队列）→ 漏槽折叠被删；一个跑了一天的任务突然
   再也不跑 → `planCatchUp()` 的滞后判定用了 `createdAt` 当锚点（第二个输入被合并掉了）。

**J4. 未信任项目 + `tools: "full"`：降级为只读并留痕**

1. 在一个**没点过信任**的项目里建任务，`tools: "full"`，prompt 让模型「把结果写进
   `OUT.md`」（或任何 `write` 工具调用）。
   **期望**：这次运行**照常完成**，`lastErrorCode: "downgraded"`，而 `OUT.md` **不存在**；
   `consecutiveFailures` 归零（降级是一次成功，不是失败）。
   **通过条件**：文件没出现 + `jq '.tasks[0] | {lastStatus, lastErrorCode}'` = `ok` / `downgraded`。
   **失败长什么样**：文件出现了 → `resolveTaskToolNames()` 在没有信任时也给了 `full`；任务被
   直接判失败 → 降级被当成错误码计进了失败（会连续失败 10 次后自动 `disabled`）。

**J5. 不打开任何页面，5 分钟任务也按时跑**

1. 重启服务，**不打开浏览器**（不连任何页面），观察约 6 分钟。
   **期望**：任务按时跑，会话文件出现在 `~/.pi/agent/sessions/<cwd>/` 下。
   **通过条件**：`jq '.tasks[0].recentRuns | length'` 增加，且全程没有浏览器请求。
   **失败长什么样**：只有打开页面才跑 → `instrumentation.ts` 的 `register()` 没启动 runner
   （`docs/plans/2026-11-10-workbench-automation-plan-v2.md` F14 的兜底只剩「第一个开页面的人」
   那一条，属于次要入口，不该是唯一入口）。

**J6. 状态条：`paused` 的任务不会自己跑**

1. 把任务改成 `state: "paused"`（或把它做成 `disabled`），保持 `nextRunAt` 在过去。
   **期望**：`selectDueTasks()` 不选它 —— 15 s 一轮的 tick 跑过之后，`lastStatus` / `recentRuns`
   / `lastRunAt` 全都不变；状态条展开行的 `自动化` 行仍是「0 个启用 / 1 个任务」（数字跟着
   `active` 走，不跟着 `total` 走）。
   **通过条件**：等 2 分钟，`automations.json` 的 `updatedAt` 也不变（没有任何写盘）。
   **失败长什么样**：paused 的任务被跑起来 → `selectDueTasks()` 的 `state !== "active"` 分支回归；
   状态条显示「1 个启用」而任务其实是 paused → 投影把 `total` 当成 `active` 了。

**J7. 状态条：`failed` 显示 warn，「上次运行失败」排在最前**

1. 让任务真失败一次（例如把 provider 凭据改坏，或用一个会 401 的模型），或者直接手写
   `lastStatus: "failed"` + `lastRunAt` 为 5 分钟前，然后刷新页面。
   **期望**：侧栏那条折叠行变成琥珀色状态点（`data-tone="warn"`），第一个短语是
   **「上次运行失败」**；展开后 `自动化` 行同样是 warn，详情里带错误码
   （形如「上次运行失败（provider_error）」），行值仍是「N 个启用 / M 个任务」。
   **通过条件**：折叠行与展开行**都是** `warn`，且两处文本都含「上次运行失败」。
   **失败长什么样**：tone 是 `ok` / `muted` → `lastStatus ∈ {failed,timeout,interrupted}` 的
   三分支被改成了只看 `ok`；折叠行第一个短语是「下一个 HH:MM」→ 失败短语的优先级被排到了规则 5 之后。
   注意 `muted` 只用于「我拿不到数据」，失败**必须**是 `warn`（§2.3 的自律）。

**J8. 状态条：另一个实例持锁时是 `muted`，不是 `warn`**

1. 起**两个**服务进程指向同一个 `~/.pi/agent`（同一个允许根），让第二个进程拿到
   「锁在别人手里」的结论（`automations.lock.pid` 是第一个进程且活着）。在第二个进程的页面上看折叠行。
   **期望**：折叠行出现「另一实例在运行任务」，且 `data-tone="muted"`（不是 warn）——
   用户在界面上**无事可做**，这不是故障。
   **通过条件**：`GET /api/workbench/status` 的 `automation.lockHolder === "other"`，DOM 里
   折叠行 `data-tone="muted"` 且文本含「另一实例在运行任务」。
   **失败长什么样**：`warn` → 「需要人动手」的 tone 自律被破坏（§2.1 规则 4）；
   第二个进程也在跑任务 → 单实例锁没生效（`lockHolder()` 的 pid 探测被跳过，或 `isAlive` 抛错
   后默认成了「别人活着」/「没人活着」的错一边）。
