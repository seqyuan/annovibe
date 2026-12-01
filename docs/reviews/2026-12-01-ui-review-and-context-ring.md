# AnnoVibe 全面 Review（UI 重点）+ 上下文圆环进度条方案评估

- 日期：2026-12-01
- 基线：`0.8.223`（`main` == `origin/main`）
- 方法：通读 `AGENTS.md` / `docs/tech-debt.md` / `docs/prompts/00-context-primer.md` + UI 代码审查；
  在独立克隆中做生产构建 + `scripts/ui-fixture.sh` + Playwright **DOM 量化审计**
  （1440 / 700 / 390px，明暗双主题）。在服务的 30141 实例未受影响。
  截图与审计脚本留存于 `/Volumes/data/tmp-review/`（`shots/`、`shoot.mjs`、`rich_session.py`）。
  所有数字均为 DOM 实测，非目测。
- 状态：**第①步已实施 + 落地后 review 已修正**（圆环 + 面板 + 压缩 + 思考搬移，2026-12-01 提交；
  同日第四轮 review 改 4 处、撤回 1 条误报，见 **§8**；第五轮清理待做项，见 **§9**；第六轮实施待做项③，见 **§10**）。
  最新门禁实测（克隆 `/tmp/annovibe-verify-08224`）：tsc / lint 0 warning / `npm test` **1485** /
  `smoke:ui` **103/103** / `--many 300` **106/106** / `test:api` **133/133**。
  第②步（5 段分桶）**已实施**（§9）；第③步（会话级预算覆盖）**已按修正设计实施**（§10 / tech-debt §52，含一处活体抓到的回复截断缺陷）。
  另：门禁期间发现上游 cross-spawn critical advisory（与本次改动无关），见 `docs/tech-debt.md` §51。

---

## 第一部分：Review

### 1. 工程面（简评）

纪律性高于绝大多数同类项目：不变量文档化、纯函数 + 1449 条单测、三层安全边界、
性能预算（delta-only SSE、`content-visibility`、memo 白名单、SSE 图片预算）。
已知债务（tech-debt §1 巨型模块、§4 devDeps 审计盲点、§25 跨进程 models.json 锁、
§3 剩余浏览器断言）本文不重复。**以下 UI 问题均为债务清单之外的新发现。**

### 2. P1 — 实测可用性问题

#### 2.1 对比度大面积不达标（最高优先级）

WCAG AA 失败实测：**浅色主题 44 处，深色 29 处**。根源是设计令牌本身：

| 令牌 | 实测对比度 | 使用场景 |
|---|---|---|
| `--text-dim`（浅 #9ca3af） | **2.07–2.54 : 1** | 侧栏时间戳、消息数、代码语言标签（10–11px） |
| `--text-dim`（深 #6b7280） | 2.43–3.6 : 1 | 同上 + 行号、"Edit from here" |
| `--text-muted` 在 `--bg-panel` 上 | 4.17–4.43 : 1 | 顶栏统计、"New Chat" 等，borderline |

另：`MessageList.tsx` 错误条硬编码 `text-red-400`（#f87171），浅色背景上约 2.5:1；
`globals.css` 的 `.mermaid-diagram-error-message` 同值。

**修复**：只改 `app/globals.css` 两个 token（浅色 dim ≥ #6b7280，深色 dim ≥ #9ca3af），
错误色改为随主题的变量。半天工作量，收益最大。

#### 2.2 断点分裂：JS 768px vs CSS 640px

`AppShell.tsx` `useIsMobile()` 用 `<=768`；`globals.css` 移动断点是 `max-width:640`。
700px 实测得到**混合态**：桌面版侧栏（`position:relative`、260px）+ 移动版 composer，
minimap 被 JS 隐藏。641–768 区间（竖屏平板、分屏窗口）布局语义不一致。
**修复**：统一为一个来源，建议 `matchMedia("(max-width:640px)")`。

#### 2.3 移动端触控目标过小

390px 实测 **40 个交互元素 < 40px**，大量 22–28px：消息复制 27×22、刷新 22×22、
主题切换 30×28、表格复制 21×21。移动 CSS 还把顶栏按钮压到 30×28。
**修复**：移动断点下最小 40×40 命中区（padding 扩大，不改视觉尺寸）。

#### 2.4 焦点可见性与对话框无障碍

- 主输入 `textarea` 内联 `outline:none`，外框 border/shadow 在 focus 时**无任何变化**（实测）
  ——键盘用户不知道光标在哪。
- 全项目 **72 个 `onMouseEnter/Leave` JS hover**，零 `:focus-visible` 规则。
  hover 对键盘/触屏不存在；内联颜色在主题切换后残留旧值。
- `SettingsDialog`：Escape 可关（好），但**无 `role="dialog"` / `aria-modal`，
  打开时焦点不移入、无焦点陷阱、背景不锁滚动**（实测 `activeInside:false`）。
  对照：`ContextBreakdown` 反而做对了（`role="dialog"` + 自动 focus + Escape + 外点关闭）。

#### 2.5 过时的新手引导

`AppShell.tsx` 空态文案 "Add models via the **Models** button at the bottom" ——
侧栏底部现在只有 Settings 齿轮，Models 已搬进 Settings 对话框
（`SessionSidebar.tsx` / `SidebarProjectSwitcher.tsx` 已无任何 Models 入口，实测确认）。
且该卡片 `pointerEvents:none` 悬在左上角，位置与形态都不像引导。

### 3. P2 — 一致性问题

1. **语言混杂**：同屏出现「空闲」「未命名会话」「详情」「停止 Agent」与
   "Load earlier messages" / "Get Started" / "Copy"；`<html lang="en">` 但产品面向中文用户。
   建议定主语言，收敛到一张字符串表（无需完整 i18n 框架）。
2. **原生 `window.confirm`**：14+ 处（fork、删模型、停子 agent……），中英文案混用，
   与整体定制 UI 割裂。建议共享 `ConfirmDialog`（顺便解决 2.4 的 dialog a11y）。
3. **静默失败**：`AppShell.handleSaveTitle` 的 `catch {}` 改名失败无提示；
   顶栏 Update 按钮复制命令到剪贴板**无 toast、无标签变化**，`.catch(()=>{})` 连失败都吞。
4. **硬编码主题色**：右栏开关激活边框 `rgba(37,99,235,0.45)` 是浅色主题的蓝，
   深色主题（accent #60a5fa）下不协调；应走 `color-mix(var(--accent) …)`。
5. **样式体系三分裂**：Tailwind 已配置但仅 ~17 个文件用类名；`ModelsConfig.tsx` 有
   **181 个内联 style 对象**；`globals.css` `.models-config-shell` 用 ~20 条 `!important`
   覆盖内联样式——两套体系在打架，也是 §1 拆不动的深层原因。建议定一个方向
   （CSS Modules 或 Tailwind），随拆分逐步迁移，hover 一并从 JS 移回 CSS。
6. **费解的示能**：memory 按钮标签 `{" >_".trim()}`（渲染 `>_`，字面量本身也很奇怪），
   唯一解释是中文 title tooltip；9–10px 大写微标签在低对比度下双重不可读。

### 4. P3 — 小项

- `MessageList.phaseLabel` 与 `StreamingStatusBar.phaseLabel` 是两份近似实现
  （"Thinking..." vs "Working…"，省略号风格不同）——合并为一处。
- `StreamingStatusBar` 的 pulse 作用于整行**包括计时器**，数字闪烁干扰读数；只 pulse 状态词。
- 聊天容器 `scrollbar-width:none` + 全局 4px 滚动条：桌面有 minimap 补偿，
  移动端两者皆无，长会话缺少滚动位置反馈。
- **死 CSS**：`.chat-stats-center`（`globals.css` 移动块）无任何组件使用（实测 grep 零命中），可删。
- 构建警告 `module.createRequire failed parsing argument` ×8（`lib/subagent-ceiling-runtime.ts`
  的双形态 import 引起）——webpack 噪音，无运行时影响，记录备查。

### 5. 建议执行顺序

1. 对比度 token + 错误色（只动 `globals.css`，半天）
2. 断点统一（一处 hook + 核对移动 CSS）
3. focus-visible + SettingsDialog a11y + 共享 ConfirmDialog
4. 语言收敛（先定主语言，再清字符串）
5. hover→CSS 迁移与样式体系统一，**挂靠 tech-debt §1 的组件拆分**做，不单独立项

符合本项目文化的固化建议：把对比度 / 触控目标审计脚本做成 `ui-smoke` 的几条断言
（思路见 `/Volumes/data/tmp-review/shoot.mjs`）——0.8.173–0.176 已经证明
"只有渲染过的页面才能抓住的 bug"这一课，a11y 同理。

---

## 第二部分：上下文圆环进度条方案评估（终裁位置：composer 模型座右侧，见 §7）

### 1. 现状盘点（annovibe）

**顶栏统计**（`components/TopBarSessionStats.tsx`）：

- 一个长条按钮：`↑ in · ↓ out · ⟳ cacheRead · ▢ 15% / 128k`，四组数字常显，
  宽度随数值增长（实测移动端只能靠 `overflow-x:auto` 横滚，`globals.css:669`）。
- 上下文颜色阈值：`>70%` 黄、`>90%` 红（`ContextBreakdown` 内同阈值，fraction 形式）。
- 点击展开 `components/ContextBreakdown.tsx`：260px fixed 面板，精确 used/window +
  单色进度条 + **字符数粗估分桶**（system prompt 估算，`lib/context-breakdown.ts`）+ 剩余。
  a11y 做得对：`role="dialog"`、自动 focus、Escape、外点关闭、fixed 定位避开移动横滚裁剪。
- **in/out/cache 数字只在触发条和 tooltip 里，面板内没有**——面板只讲上下文，不讲消耗。
- `percent === null` 时显示 `? / 128k`；无 `contextWindow` 时按钮是哑状态（点了不开，
  代码注释明确承认这是刻意防"高亮但什么都不弹"）。

**压缩入口**：**没有专门的压缩按钮**。`/compact` 是斜杠菜单的 native 项
（`ChatInput.tsx:144`）；`compactError` 把 `/` 触发钮染红 + 红点，
`compactError/compactInfo` 显示在斜杠下拉内部。执行路径：
`useAgentSession.handleCompact`（blocking POST `sendAgentCommand({type:"compact"})`，
`isCompacting` 防重入，成功后 `loadSession(replace)`）；服务端 `commandRequiresIdle` 空闲门控。

**数据通道**：`ChatWindow → AppShell(onSessionStatsChange / onContextUsageChange) →
AppToolbar → TopBarSessionStats`。compact 的状态与 handler 目前**只到 ChatWindow/ChatInput**，
没有上顶栏的通道。

### 2.1 参照物 A：ennote `components/ContextMeter.tsx`

- 14px SVG 双圆环（r=5.5，`strokeDasharray = C·pct/100`，`rotate(-90)`），位于 **composer 发送键旁**（非顶栏）。
- 压力分级 `≥85% is-high / ≥95% is-critical`（与 annovibe 的 70/90 不同）。
- **无投影不渲染**；有统计但无 contextWindow 时退化为中性 Activity 图标，面板仍可开。
- 点击开 264px `role="dialog"` 面板：标题百分比 + `~used/capacity` + **多色分段条**
  （system/tools/messages 或 categories）+ 图例行 + **页脚会话聚合（ContextStats）**——
  即"消耗数字收进面板"正是 ennote 已做的取舍。
- 外点关闭、overlay 层、投影消失时自动收起过期面板。

### 2.5 参照物 B：coder 的上下文 popover（2026-12-01 用户提供截图）

触发点在 **composer 底部状态条右端**（IDE 式：`node01` / `annovibe` / `main` 旁边）：
**分段小横条 + 绿色 `37%`**，悬停**或**点击弹出 276px 面板：

```
上下文窗口                                    37%
展示当前任务的上下文占用情况；压缩会摘要早期内
容，需等待片刻并消耗少量积分。
[▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬]        ← 分段条
● 系统提示词                          2%
● 系统工具                            8%
● Skill（8个）                        <1%
● 消息                               15%
  其他                               12%
[        ⤓ 压缩上下文                  ]  ← 通栏按钮
```

四个值得单独点出的细节：

1. **「其他 12%」不是「剩余」**——2+8+<1+15+12 = 37%，它是未归因的真实一段，
   不是窗口余量。比只给「剩余」信息量高，也诚实（承认模型侧有未拆分的部分）。
2. **描述行先讲代价**：「压缩会摘要早期内容，需等待片刻并消耗少量积分」——
   在按下按钮**之前**交代后果，正是 `window.confirm`（本文 §3.2）该做的事，且不打断。
3. **压缩按钮常显、通栏、在面板底部**，37% 时也给，不按压力阈值隐藏。
4. **悬停或点击皆可**：悬停 = 扫一眼，点击 = 固定。

**与 ennote 的关系**：两者是不同问题的答案。ennote 的环是**触发态**（14px，前注意）；
coder 的分段条是**面板内**的表达（能分段就必须有宽度）。它们不冲突，应各取所长。

#### 采纳 / 不采纳

| coder 的做法 | 裁决 |
|---|---|
| 面板内容结构（色点 + 右对齐 % + 通栏压缩按钮 + 代价说明 + 「其他」桶） | **全采纳**——本次最大收获 |
| 悬停即开 | **采纳，但必须双通道**：hover 延迟 ~300ms 开「预览态」，点击「固定」；移出后 400ms 宽限关，移入面板保持。触屏无 hover，点击路径不能退化成备胎 |
| 触发点 = 分段条，放 composer 底部状态条 | **不采纳**。annovibe 没有底部状态条，新增一条等于与顶栏双重记账；移动端 composer 已两行。环留顶栏，分段条只作面板内可视化 |
| 硬编码绿色状态色 | 不采纳。走 token / `color-mix(var(--accent) …)`，否则重犯本文 §3.4 的错 |

#### 附带发现：coder 的 5 段，annovibe 拿得到

现状 `lib/context-breakdown.ts` 只有 **2 段**（系统提示粗估 + 对话），因为 pi 的 `get_state`
只给 `{ percent, contextWindow, tokens }`。但 `lib/rpc-manager.ts:1875` 的
`buildFinalBaseSystemPrompt()` **自己就在拼装** SOUL / HARNESS / MEMORY / pi prompt 四个离散部分——
拼的时候记下每段字符数即可，**不需要 pi 提供任何新数据**：

| coder 的行 | annovibe 的数据来源 |
|---|---|
| 系统提示词 2% | SOUL + HARNESS + MEMORY（组合时精确字符数） |
| 系统工具 8% | pi prompt blob（工具片段 + 项目指令） |
| Skill（8个）<1% | pi prompt 中的 skills 段 + `get_commands` 的 skill 计数 |
| 消息 15% | used − 系统合计 |
| 其他 12% | 余量未归因 |

即「2 段粗估」可升级为「5 段实测」，代价是给 compose 路径加一个 `sectionLengths` 旁路记录。
建议作为本工作包的**第二提交**，不与圆环改造混在一起。

### 3. 评估结论：**方向正确，建议做，但按 annovibe 的语义做，不是像素级照搬**

收益（按确定性排序）：

1. **空间与单一表面**：顶栏四组长条数字整个移除，composer 思考座换成 ~28px 圆环（+% 标签）；
   移动端顶栏不再需要横滚 hack。压力只有一个表面，不再顶栏/composer 两处记账。
2. **压力可读性**：圆环填充 + 颜色是前注意（preattentive）信号，比读 "15% / 128k" 快；
   70/90 阈值色已有，直接映射到环。
3. **压缩终于有了语义正确的家**：压缩是上下文压力的 remedies，把「压缩上下文」按钮
   放在压力读数旁边，比藏在斜杠菜单里可发现得多；`compactError` 的红点也从费解的 `/`
   挪到它真正描述的对象上（呼应第一部分 P2-6）。
4. **组件复用度高**：`ContextBreakdown` 面板骨架（fixed 定位、a11y、估算分桶）全部保留，
   圆环 SVG ~15 行、零依赖；不是重写，是改造。

代价与风险（每条都有对策）：

| # | 风险 | 对策 |
|---|---|---|
| R1 | **常显消耗数字消失**：有用户盯着 in/out 看成本 | 圆环保留一个 `15%` 小标签（~48px 总宽）；in/out/cacheRead/cacheWrite 移入面板新增"会话消耗"节（ennote 的 ContextStats 位置）。百分比是可行动数字，in/out 是诊断数字，取舍成立 |
| R2 | **percent=null / 无 window 的哑状态**：0% 环会谎报"空预算" | 照 ennote：无投影退化为中性图标；只要 sessionStats 存在面板就可开（顺手修掉现在的哑按钮）。`lib/context-ring.ts` 纯函数把 `percent|null → dasharray/压力档` 收进单测 |
| R3 | **阈值语义漂移**：ennote 85/95 vs annovibe 70/90 | 保留 70/90。阈值与自动压缩/fork 建议的语义相关，不做静默变更 |
| R4 | **compact 上顶栏需要新提升通道**，而 AppShell 已是 ~30 个 useState 的 god component | 不新增 4 个 prop：把 stats/context/compact 合成**一个** `sessionRuntimeSummary` 对象走既有回调模式提升；回调必须身份稳定（AGENTS 不变量 #3，0.8.141 请求风暴教训） |
| R5 | **compact 是阻塞 POST + 空闲门控** | 面板按钮 `disabled = agentRunning \|\| isCompacting`（服务端 `commandRequiresIdle` 会拒，UI 先挡）；点击后**面板不关**，原位显示 isCompacting 进度与结果/错误——压缩完成后面板里的用量条自己下降，这正是把按钮放进面板的叙事闭环 |
| R6 | **双入口状态分裂**：`/compact` 斜杠项保留，错误显示两处 | 状态单一来源在面板；`/` 触发钮的红点/红染移除，斜杠项只负责触发。compactError/Info 的 5s/2s 自动消失定时器（useAgentSession）不动 |
| R7 | **位置之争**：ennote 环在 composer、coder 条在底部状态条、annovibe 原拟顶栏 | **已裁决（§7）：放 composer，模型选择按钮右侧（原思考强度座位置）**。R4 提升通道因此整个不需要，模型相邻语义保留 |
| R9 | **hover 与 click 打架**：移出关闭会把刚点开的面板收掉 | 两态分离：hover → 预览态（300ms 延迟开，移出 400ms 宽限关，进入面板取消关闭）；click → 固定态（移出不再关，Esc / 外点关）。用一个小 hook 收口，不散落在组件里 |
| R8 | **动画**：dasharray 过渡 + 主题切换 | `transition: stroke-dasharray 0.2s`，尊重 `prefers-reduced-motion`；颜色全部走 token / `color-mix(var(--accent)…)`，不引入新的硬编码（呼应 P2-4） |

### 4. 施工清单（建议一个工作包，独立提交）

1. `lib/context-ring.ts`（纯函数：percent→dasharray、70/90 压力档、null 语义）+ `lib/context-ring.test.mjs`。
2. `components/ContextRing.tsx`：双圆环 SVG，props `{ percent: number|null, size? }`，
   中性退化态；`aria-hidden`（语义在触发按钮的 aria-label 上）。
3. ~~`TopBarSessionStats.tsx` 触发条换圆环~~ **已废（§7）**：`TopBarSessionStats` 整个从顶栏移除；
   圆环改在 composer 模型座右侧渲染（见 §7）。
4. `ContextBreakdown.tsx`：按 coder 形态重排——顶部百分比 + **分段条**（各段宽度按 %）+
   色点/右对齐百分比的行列表（含「其他」未归因段）+ **通栏「压缩上下文」按钮**（含代价说明行：
   「压缩会摘要早期内容，需等待片刻」）+ 新增「会话消耗」节（in/out/cacheRead/cacheWrite，
   tabular-nums）；按钮 `disabled = agentRunning || isCompacting`，isCompacting 原位 spinner，
   compactError/compactInfo 原位展示且**面板不关**。
5. ~~通道：合成对象提升到 AppShell~~ **已废（§7）**：圆环在 composer，`ChatWindow` 把
   `contextUsage / sessionStats / compact 状态与 handler / thinking` 直接作 props 传给
   ChatInput（这些它本来就有，实测 ChatWindow.tsx:212–213）；AppShell 反而删除
   `onSessionStatsChange / onContextUsageChange` 两组状态与回调。无提升通道，R4 消失。
6. `ChatInput.tsx`：移除 `/` 钮的 compactError 红染/红点与下拉内错误区；
   `/compact` 项与键盘路径保留。
7. 门禁：`tsc` / `lint` / `npm test` 全绿；`ui-smoke` 新增断言——
   圆环 dasharray 随 percent 变化、percent=null 不渲染 0% 环、面板含消耗节、
   agentRunning 时压缩按钮 disabled、compactError 显示在面板而非 `/` 钮。
   （现状 ui-smoke 对顶栏统计**零断言**，实测 grep 确认——本次正好补上。）
8. 顺手删死 CSS `.chat-stats-center`；§7 后 `.topbar-session-stats` 的移动横滚规则也成死代码，一并删。
9. （第二提交，可拆）`buildFinalBaseSystemPrompt()` 旁路记录 `sectionLengths`，
   把 2 段粗估升级为 5 段实测（见 §2.5「附带发现」）。

工作量估计：**1–2 天**（含门禁与冒烟断言）。不动 `useAgentSession` 的 compact 语义、
不动服务端、不动 SSE——纯展示层 + 一条既有模式的提升通道，风险面小。

### 5. 一句话裁决

ennote 的圆环是"压力计 + 详情抽屉"的正确形态；annovibe 照此改造顶栏，同时把压缩从
斜杠菜单的暗巷里搬进它语义上属于的面板，是一次**净收益为正**的改动——前提是守住
null 语义、70/90 阈值、身份稳定回调与空闲门控这四条 annovibe 自己的不变量。

### 6. 第二轮（2026-12-01）：思考强度 + 上下文窗口入面板；300K/600K/1M 档位评估

#### 6.1 思考强度入面板：可行，接线便宜

- `set_thinking_level` 命令已存在、空闲门控（`lib/agent-command-gate.ts`）、状态已在
  `useAgentSession`——并入 R4 的合成提升通道即可，无新机制。
- 代价：① 可选档位是模型相关的（`composerLevelsFor()`），面板需知道当前模型，
  提升通道再加一个字段；② 思考强度是高频旋钮，现在紧邻模型选择器（换模型→档位列表
  跟着变），挪进顶栏面板切断这层相邻语义。
- 移动端反而受益：从 composer 溢出菜单深处升到永远可见的顶栏。
- 裁决：**整体搬移、单一入口**，composer 模型座只留模型；运行中禁用（与压缩同规则）。
  不做双入口——思考强度没有键盘路径，双份只增加状态同步面。

#### 6.2 上下文窗口入面板：先改语义

现状核实：`contextWindow` 是 **models.json 的模型属性**（全局，ModelsConfig 编辑，
`NumInput` placeholder 128000），**没有会话级覆盖**。两种解释：

- (a) 改模型真实窗口 → 写 models.json，影响所有用该模型的会话，要过 revision 栅栏 +
  缓存失效 + wrapper 重载。配置操作，**留在 ModelsConfig**，不进快捷面板。
- (b) 会话级预算覆盖 → 新功能，可行：`ScopedModel.model` 是完整 `Model` 对象
  （实测 SDK `model-resolver.d.ts`），会话创建时克隆并改写 `contextWindow` 注入
  （`rpc-manager.ts:2199` 的 scopedModels 路径）；会话中途改 = 空闲门控下重建 wrapper
  （trust 变更已有同款先例）。

**安全约束：只缩不涨。** 覆盖值必须 `min(用户值, 模型声明窗口)`，标签叫「上下文预算」
（提前压缩），不叫「窗口」。把 128K 模型"设"成 1M，环会显示人畜无害的 12%，而请求在
provider 侧撞 context-length 错误——0.8.203 教训禁止的"状态词假装事实"。

#### 6.3 固定 300K / 600K / 1M 档位：**不合适**

| 事实 | 后果 |
|---|---|
| 主流真实窗口：DeepSeek 128K、GPT-4o 128K、Claude 200K（1M 需 beta header）、GLM/Kimi 128–256K、Gemini 1M+ | 三档全部 ≥300K，对大多数模型的每一档都是超出真实容量的扩张——唯一危险的方向 |
| 固定绝对值不随模型迁移 | 同一个 300K 档在 Gemini 上是收缩（安全），在 DeepSeek 上是谎报（危险） |
| 长上下文有真实代价 | Gemini >200K 部分双倍计价；pi 自动压缩从窗口扣 `reserveTokens`（默认 16384） |

**替代方案（同样三个档，但诚实）：**

```
上下文预算
( ) 跟随模型（200K）        ← 默认，永远第一项
( ) 50%（100K）
( ) 25%（50K）
[自定义 ____ ]  模型上限 200K
```

- 相对档位（25% / 50% / 100%）对任何模型成立，括号显示换算后的绝对值；
- 自定义输入钳制到模型声明上限，旁边常显「模型上限 …」；
- 模型窗口未知（目录与 models.json 都没有）时禁用并提示去 ModelsConfig 补——
  与 `percent=null` 同一状态，语义一致；
- 真需要 1M（Claude beta / Gemini）的正路是改 models.json 的 `contextWindow`，
  ModelsConfig 已支持，不在快捷面板开危险口子。

#### 6.4 对施工清单的增量

- ~~提升通道对象再加 thinking/budget~~ **已废（§7）**：改为 ChatWindow → ChatInput 直接 props，
  含 `thinking: { level, availableLevels, onChange }` 与 `budget: { modelWindow, override, onChange }`。
- 面板新增「运行设置」节：思考强度档位列表 + 上下文预算（相对档位 + 钳制输入）。
- 会话级预算覆盖是**新机制**（scopedModels 克隆注入 + 空闲重建），建议独立第三提交，
  先落「跟随模型 / 只读显示模型上限」，覆盖能力后补——避免圆环改造被新机制拖住。
- 新增断言：预算覆盖不得超过模型声明窗口（纯函数单测）；运行中思考/预算控件 disabled；
  窗口未知时预算控件禁用且有提示。

### 7. 位置终裁（2026-12-01 第三轮，用户指定）：composer，模型座右侧

**圆环放 composer 工具条、模型选择按钮右侧——原思考强度座的位置。**思考强度收进圆环弹窗，
composer 不再单独展示（模型座变纯模型；`ComposerModelMenu` 的思考 pane 与移动溢出菜单
的思考项一并移除，单一入口）。

三个实测事实支撑这个位置优于原顶栏方案：

1. **模型座流式期也渲染**（`renderModelSeat` 无 `isStreaming` 门控，仅内部禁用触发）——
   圆环运行中依然可见，而压力恰在运行中最重要。
2. **R4 提升通道整个不需要**：`ChatWindow` 手里本来就有 `contextUsage / sessionStats /
   isCompacting / compactError / compactInfo`（ChatWindow.tsx:212–213），直接 props 传
   ChatInput；AppShell 反而删两组状态与回调，`TopBarSessionStats` 整个移除——净减代码。
3. **模型相邻语义保留**：换模型→思考档位列表跟着变，圆环（含思考）坐在模型座旁，
   这层关系原样保留。ennote / coder 的触发点也都在 composer，三个参照物收敛同一处。

随之而来的四个施工修正：

| 项 | 修正 |
|---|---|
| 面板朝向 | composer 在视口底部，**向上弹**（同其他 composer 下拉 `bottom: calc(100%+6px)`）；移动端走既有 `mobileSheetStyle` 底部抽屉。`ContextBreakdown` 现有向下 fixed 锚定需反转 |
| 流式期行为 | 圆环触发器**不禁用**（面板要看实时用量），只禁用面板内思考/预算/压缩控件——与模型座"整个禁用"相反 |
| 顶栏 | `TopBarSessionStats` 整个移除；`globals.css` `.topbar-session-stats` 移动横滚规则变死代码，随 `.chat-stats-center` 一起删 |
| ChatInput 膨胀 | 圆环 + 面板保持独立组件（`ContextRing.tsx` + 改造后 `ContextBreakdown.tsx`），ChatInput 只多一个渲染点与一组透传 props，不加重 tech-debt §1 |

移动布局：模型座在移动第一行全宽（`isMobile && renderModelSeat`），圆环坐该行右侧，
顶栏不再有统计横滚 hack。悬停预览态（R9）在 composer 同样适用：面板在环上方，
指针上移进入面板的路径短，宽限逻辑不变。
### 8. 落地后 review（2026-12-01 第四轮）：4 处修正 + 1 条撤回

第①步提交后逐条核验，改了 4 处、**撤回 1 条我自己报错的断言**。全部在克隆
`/tmp/annovibe-verify-08224` 实测：`tsc` / lint 0 warning / `npm test` **1457** /
`smoke:ui` **101/101**（`--many 300` **104/104**）/ `test:api` **127/127** / audit-prod 绿。

**修正**

1. **hover 的第三条路径漏了**（真 bug，可复现）。`handleTriggerEnter` 在 `open` 为真时
   直接 `return`，没清已武装的关闭定时器：移出触发钮 → 400ms 内**回移** → 定时器照常在
   400ms 后关掉面板，而指针正停在钮上，`mouseenter` 不会再触发 ⇒ 只能移开再移入才重开。
   面板自己的 `onPanelEnter` 是清定时器的，触发钮这条缺了同一行。按原样复刻回调做状态机
   模拟确认（`arm open → preview → arm close → CLOSE fired`，`open=false`）。
   修法一行；`lib/context-ring.test.mjs` 加源码守卫 + `smoke:ui` 加一条渲染断言。
2. **思考强度搬移掉了可用性提示**，`lib/thinking-hints.ts` 因此成了零引用死模块
   （它的 5 个单测还在跑，所以「全绿」掩盖了这件事）。真正的损失不是死代码：
   `composerLevelsFor(null)` 对**未声明**档位的模型返回全部 7 档，旧 effort pane 会显示
   「该模型未声明可用档位，选择可能被忽略」/「不接受推理强度参数」。搬进面板后照列 7 个
   chip，用户选 `high` 被 pi 静默钳掉而 UI 毫无表示——0.8.203「状态词假装事实」的同一类。
   已把 hint 接进面板（`data-thinking-availability-hint`），模块重新有唯一消费者。
3. **审计门禁的规则句与例外自相矛盾**：AGENTS 写「only when npm reports **no fix
   available**」，而 cross-spawn 那条 npm **报了 fix**（只是 fix 是破坏性降级 SDK）。
   脚本注释已诚实改成「no acceptable fix exists」，AGENTS 没跟。已同步，并写明
   「降级 exact-pinned SDK 不算 fix」。另：白名单只按 id 匹配、不重查 `fixAvailable`，
   触发条件满足后会**静默续期** ⇒ ALLOWED 行现在打印 npm 当前的 `fixAvailable`
   （故意不做硬门禁：可接受性是人的判断）。见 tech-debt §51。
4. **两份首读文档事实错误**：`00-context-primer.md` 与 `NEXT-SESSION-HANDOFF.md` 仍写
   「白名单为空 / prod 0 vulnerabilities」，实测是 **1 条 advisory / 3 个包 critical**。
   `eb862a3` 改了 AGENTS + tech-debt，恰好漏了这两份「每个新会话先读」的文件。已改。
   顺带同步 AGENTS File Map（`TopBarSessionStats` 已删却仍在列、两个新组件没进地图）、
   primer 代码图与 `component-split-plan` 的引用。

**撤回：「同一个百分数两套算法会分叉」**

我第一轮报了这条，理由是环用 `contextUsage.percent`、面板条用 `breakdown.percent =
tokens/window`，形状上像两个来源。**实测不成立**：SDK 的 `tokens` 是 `Math.ceil` 逐条
求和（整数，见 `estimateTokens` / `estimateContextTokens`），而 `Math.round` 与
`toFixed(0)` 只在 .5 边界不同。对 7 种真实窗口（8k/32k/128k/200k/400k/1M/1048576）
穷举全部整数 token：压力档分叉 **0**、标签分叉 **0**。只有构造小数 token 才分叉，
不可达。**不改这块代码**——这条是「从代码形状推断、没实测就写进报告」的反面教材，
正是本仓反复强调的 measured, not guessed。

**未做（留档）**：面板锚点与视口高度只在开面板那一刻读一次，打开期间窗口缩放或输入框
增高会错位；无断言覆盖。第②步（5 段分桶）与第③步（会话级预算覆盖，只缩不涨）仍未实施。

### 9. 待做项清理（2026-12-01 第五轮）：①② 已落地，③ 的设计稿被实测推翻

**① 面板锚点跟随 —— 已修**

锚点与视口高度原先只在开面板那一刻读一次，打开期间输入框增高或窗口缩放会让面板错位。
`ResizeObserver` 修不了：它观察**尺寸**，而触发钮自己那个 28px 盒子从不改尺寸，只改位置。
改为**开着时每帧重测、只在真变了才 setState**（一次 `getBoundingClientRect`/帧，仅在面板在屏上时），
覆盖所有成因。`viewportHeight` 与 rect 同批测量并随 anchor 一起传，避免两次测量之间缩放导致倾斜。

**这两条断言的第一版是装饰性的，负控抓了出来。** 初版只断言「面板在触发钮上方」——
去掉修复后它**仍然全绿**：实测面板漂移了 45px（输入框增高）/ 66px（视口缩放），但方向仍在上方。
真正的不变量是 `bottom = vh - top + 6` 那个 **6px 间隙**。改成断言间隙 ≤8px 后，
去掉修复恰好这两条变红（101/103），恢复后 gap=6/6。

**② 5 段分桶 —— 已落地**

`lib/prompt-sections.ts`（纯函数）+ 组合时旁路记录 + `get_state.systemPromptSections`：

| 段 | 来源 | 精确性 |
|---|---|---|
| 人格与记忆 | SOUL/HARNESS/MEMORY 块 + 连接分隔符（取 base 的余量） | 字符数精确 |
| 工具与项目指令 | pi 渲染的 prompt 减去 skills 段 | 字符数精确 |
| 技能 | pi 的 `<skills>` 段（**有标记才拆，无标记记 0**） | 字符数精确 |
| 运行时指令 | base 之后追加的 widget/plot/kernel/IM | 字符数精确 |
| 消息与其他 | `used − 前四段估算` | **减法，不是测量** |

三条 honesty 约定：
- **字符数精确 ≠ token 精确**。token 列一律 chars/4 粗估并保留「估算」徽章；精确字符数放在 hover。
  面板脚注随路径改词，不能拿「粗估」一笔抹掉已经精确的那一半。
- 最后一段叫**「消息与其他」**而不是「对话」：它还含工具 schema、图片等未归因部分。
- `sections` 缺失（老服务端）→ 退回 2 段；**全 0 与 null 是两回事**（前者是「测到了空提示」）。

`<skills>` 标记由 pi 自己的 section 循环生成（`buildSystemPromptSections`），是结构不是散文；
`lib/prompt-sections.test.mjs` 有一条**对已安装 SDK 的契约断言**，上游改名会被发现，
而不是永远静默退化成「没有技能」。

**接线由 API 探针证明，不由单测证明**：`test:api` 15ah/15ai。负控实测——删掉
`promptBox.sections = sections;` **一行**，1472 个单测**全绿**，两条探针变红。
15ai 断言的是精确记账：四段之和 == 它所描述的那份 prompt 的长度。

**③ 会话级预算覆盖 —— 未实施，设计稿的注入点不可用**

§6.2 方案 (b) 说「克隆 Model 注入 scopedModels」。**读 SDK 源码实测，这条路走不通**：
`createAgentSession` 给 `findInitialModel` 传的是**硬编码 `scopedModels: []`**；
即便传了也只在 `!isContinuing` 时生效，而每个已存在会话都是 continuing；
`scopedModels` 的语义本就是「cycling 用」。真正的杠杆是**显式 `options.model`**。
详见 `docs/tech-debt.md` §52（含修正后的机制与验收要求）。**需要重新裁决后再动工**，
面板的「上下文预算」节保持只读「跟随模型」。

**门禁（克隆 `/tmp/annovibe-verify-08224` 实测）**：tsc / lint 0 warning ·
`npm test` **1472** · `test:api` **129/129** · `smoke:ui` **103/103** · `--many 300` **106/106** ·
audit-prod 绿（1 allowlisted）。四条新断言全部负控过。

### 10. 待做项③ 实施（2026-12-01 第六轮，船长授权真实凭据活体验证）

§9 判定「设计稿的 scopedModels 注入点不可用」后，按**修正设计**实施完成。机制与验收全文见
`docs/tech-debt.md` §52（已关闭）。要点：

- 注入点是**显式 `options.model`**（克隆后），不是 scopedModels；`resolveBranchModel()` 镜像
  pi 自己的 `getSessionContextSettings` 规则挑模型，`applyModelSelection()` 换模型时按新窗口重钳。
- 中途改走 **idle-gated `set_context_budget` + 重建 wrapper**，不用 `setModel()`——实测它会
  重置本会话的推理强度。
- 客户端改完用 **POST `get_state`** 取回生效值：GET 与 `?includeState` 都只读活着的 wrapper。
- UI：相对档位「跟随模型 / 50% / 25%」+ 常显「模型上限 …」，运行中禁用。自定义输入未做。

**活体验证抓到一处单测与 API 探针都看不见的真缺陷**：缩小 `contextWindow` 会连带饿死**回复**。
pi-ai `clampMaxTokensToContext()` 用同一个窗口算回复预算，窗口 4096 + 输入 ~939 ⇒ `max_tokens: 1`，
assistant `stopReason: "length"`。据此把 `MIN_CONTEXT_BUDGET` 定为 32768，并规定抬到下限后
若 ≥ 模型窗口就返回 `null`。修正后同一脚本回答完整。

**「提前压缩」是直接观测到的，不是推断**：隔离 agent dir + deepseek-v4-flash，同设置同会话——
预算 32768 / reserve 32000 ⇒ 阈值 768 < tokens ~1000 ⇒ 压缩触发；取消预算 ⇒ 窗口 1000000
⇒ 阈值 968000 ⇒ 压缩不触发。凭据只读副本到 throwaway dir，验证后 shredding 删除；
`~/.pi/agent` 与在服务的 30141 实例未被写入（已核对 projects / sessions / session-meta）。

**门禁（克隆实测）**：tsc / lint 0 warning · `npm test` **1485** · `test:api` **133/133** ·
`smoke:ui` **103/103** · `--many 300` **106/106** · audit-prod 绿（1 allowlisted）。
