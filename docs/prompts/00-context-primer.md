你是 AnnoVibe 项目的编码助手。工作目录：

```text
/Volumes/data/github/seqyuan/annovibe
```

## 先读这些文件（按顺序）

1. `AGENTS.md` —— 架构、陷阱与发布规则（**必读，尤其是「Key Design Decisions & Traps」里的每一条**）
2. `docs/tech-debt.md` —— **当前债务清单**（每条带 现状 / 触发条件 / 验收 / 出处；从这里开工）。
   **截至 0.8.193 没有未关闭条目**：§21（子 agent 观察层的三处覆盖缺口）已于 0.8.193 关闭，
   其余是"裁决禁止 / 明确不做 / 季度人工复核"。所以新工作应来自用户需求，而不是从债务清单里找；
   新债直接加到 `docs/tech-debt.md` §23 起
3. `docs/roadmap-0.9.md` —— **已关闭（CLOSED）** 的 0.9 施工图（工作包 A–G 全部完成），只作历史
4. `docs/NEXT-SESSION-HANDOFF.md` 顶部基线（余下是历史记录，按需查）
5. `docs/adr/0001`–`0005` —— 文件/请求边界、项目信任、SSE 与上下文载荷、API 凭据、Host 白名单按鉴权强制
6. 与你任务相关的那条提示词（`docs/prompts/05`–`11` 是已关闭的 0.9 包，仅作历史；
   `03-regression-verification` / `04-release` 仍有效）

## 当前基线（2026-12-01）

- AnnoVibe `0.8.227`（`package.json`；`v0.8.227` 已打 tag）
  ——`main` == `origin/main`；最近 14 版（0.8.173–0.8.186）的净收益与三条事故教训见
  `docs/NEXT-SESSION-HANDOFF.md` 顶部
- pi SDK `1.8.0`（三包精确同版 + 直接依赖 `typebox` 1.3.27）、next `16.4.6`、React 19
- 门禁（改完必须全绿），CI 在 PR 与 main push 上跑同一套（`.github/workflows/release-preflight.yml`）：

```bash
node_modules/.bin/tsc --noEmit     # 3–5s
npm run lint                       # 0 warning（不接受新增警告）
npm test                           # 1675 个用例，全部是 lib/**/*.test.mjs
node scripts/audit-prod.mjs        # 生产审计门禁：通过（1 allowlisted / 0 blocking）
```

依赖审计现状（2026-12-04）：`scripts/audit-prod.mjs` **通过（0 allowlisted / 0 blocking）**，
`npm audit --omit=dev` **0 vulnerabilities**。pi SDK 升到 1.8.0 后它自己钉了 cross-spawn 7.1.2，
那两条仅供 Windows `.bat`/`.cmd` spawn 的 advisory（`GHSA-GHV9-86VM-4V8M` / `GHSA-M6QR-M48X-3XHH`）
一起消失，白名单里那条带复审触发的例外按约定删除（`docs/tech-debt.md` §51 已关闭）。
`lib/sdk-pin.test.mjs` 现在钉住四件事：三个 SDK 包精确同版、`typebox` 与 SDK 同版、
**装到磁盘上的** minimatch >= 11.0.8 与 cross-spawn >= 7.1.0、任何 override 都不得低于 SDK 的
精确钉版，外加三个已退役的 advisory id 不许回到白名单。

**override 不是发布包的安全修复**：`overrides` 只对本仓库根生效，用户 `npm i -g` 拿到的是
SDK 自己钉的版本 —— 用 override 把门禁刷绿只会让发布的树继续带 advisory。这条判断在
2026-12-04 直接决定了「升 SDK」而不是「加 cross-spawn override」。

历史（0.8.228，§53）：`ws` 是直接依赖 → 升 `^8.23.1`；`minimatch` 被 SDK 精确钉住 → 用**同 major**
的 `overrides: 11.0.10`（patch，不改 glob 语义）；删掉已经变成**降级**的 `undici: 8.12.3` override。
全量 `npm audit --include=dev` 为 **11 项**（0C/3H/8L），high 是 `ansi-to-react` / `linkify-it` /
`dompurify`（后两个是打包进 `.next` 的 devDependency，盲点见 `docs/tech-debt.md` §4）。
本机导出了 `NODE_ENV=production`，裸 `npm audit` 会跳过 devDependencies。

pi SDK 三个包精确钉在 **1.8.0** 且必须同版（`lib/sdk-pin.test.mjs`）。**pi-ai 1.5 起主入口不再
re-export TypeBox**：`Type` 改从直接依赖 `typebox`（钉 pi-coding-agent 自己那一版）导入，
涉及 `lib/memory-extension.ts` / `lib/plot-kernel-extension.ts` / `lib/automation-tool-extension.ts`。
SDK 文档说「扩展可以继续从 pi-ai 导入 Type」只对**经 pi 扩展加载器**的文件成立，这三个走 Next 编译。

浏览器冒烟（生产构建，不要用 dev 模式）：

```bash
npm run build
PI_CODING_AGENT_DIR=/tmp/ui-test ANNOVIBE_ENABLE_SMOKE=1 node_modules/.bin/next start -p 31234 -H 0.0.0.0 &
scripts/ui-fixture.sh              # 两个假 provider + 两个项目 + 一个空会话
                                   # 注意：$UI_FIXTURE_DIR 是 agent 目录，项目在 ${UI_FIXTURE_DIR}-projects
                                   # （agent 目录不是工作区，见 docs/tech-debt.md §56）
npm run smoke:ui                   # 115 项检查（含请求循环、shell 模式、斜杠菜单打字过滤、工作台状态条（1 次探针 + 折叠零轮询 + 自动化行）、技能徽章（选中不插文本、发送才展开）、文件标签、模型菜单搜索/空态、headers 占位符、subagent 运行钻取：面板懒加载 / 详情分页 / 无 view=full，子 agent 控制面：能力门控 / stop→stopping / 成本行，能力上限提示：dry-run 必须说“未强制” / enforce+not-synced 必须是 warn 且不是“已强制”，子 agent 层级视图：容器行无 agent 芯片 / 缩进 depth / +N not shown，widget 桥：加载即调用 __widgetSendMessage 只填输入框且零 prompt POST，以及任务会话的时钟标记、上下文圆环：hover 预览 / click 固定抗移出 / **宽限期内回移触发钮预览不关** / 向上弹出 / 面板含推理强度与压缩按钮 / **推理强度可用性提示渲染** / **面板跟随触发钮（输入框增高 / 视口缩放）** / 模型菜单不再列推理强度 / 移动端环，**压缩 P1/P2a：/smoke/session-stream 独立手动压缩持有发送（零 prompt POST）/ 落定恰好一次 flush / 重试横幅显示与 compaction_end 清空**，**模型向导批量校验：第三步逐模型通过/失败徽章（本地 SSE stub）/ 结果步移除失败行后导入不含该 id**，**409 三方合并：保留草稿改动 + 冲突横幅 + 再保存带新 revision（route mock）**，**向导免鉴权：勾选后 key 框禁用 + 占位说明 / 导入写 `unused` 进编辑器 payload**，**模型可见性对话框：从模型菜单打开并列出模型 / 勾选 PUT key+visible 并回显**）
npm run test:api                   # 149 项凭据/写边界/分页/fork/branch/agent-new/file-tree/Host 闸门/deferred media/subagent 控制面断言（自己起 31299；14b frontmatter 409 / 14c soul dangling 409 为 0.8.222 新增；15ac 两条是准入窗口栅栏，15ad 两条是 destroy→SDK dispose，15ae 两条是子进程 env 净化，15af 两条是 SSE 图片预算，15ag 三条是非法 models.json 的读路径解释，15ah/15ai 两条是系统提示分段实测的接线与精确记账，15aj–15am 四条是会话预算真的改了运行时窗口，15an 是图片缩放上限落到活模型上，15ao/15ap 是改名语义与活 wrapper 改名竞态，15y 是 agent 目录不能作为项目，15aq 是独立手动压缩拒绝带 reason 且 run 内 steer 放行，15ar 是 sessionUsage 全量求和窗口无关，15as 两条是 catalog-defaults 的 session 鉴权与归属解析接线，15at 两条是 test 失败分类的接线：401→auth 不回传原文 / 429+insufficient_quota→quota pre-status，15au 六条是模型可见性：session 鉴权 / GET 全可见 / PUT 隐藏+缓存失效后 /api/models 反映 / 全关 422 / 重新打开还原 / 项目级 glob 读侧反映+写侧 409）
                                   #   30e–30j + 22j–22l 已实测（0.8.202 在克隆里构建后跑过：106/106）
scripts/ui-fixture.sh --many 300 && UI_SMOKE_MANY=1 npm run smoke:ui   # 118 项（含分页）
```

断言数以脚本实际输出为准：`test:api` **149/149** 与冒烟 **115/115** / **118/118**（P4b 模型可见性后；
此前 **137/137** / **104/104** / **107/107** 是 2026-12-01 在克隆
`/tmp/annovibe-verify-08224` 里实测值（有在服务的实例，构建与浏览器验证都在克隆里做，见
`docs/tech-debt.md` §22）；新增的两条冒烟断言做过**负控**：退回对应修复后恰好这两条变红（99/101）。
`npm test` **1675** = 1663 + 11（P4b：`lib/model-visibility.test.mjs` 11（物化 / pin 保留 / 全关拒绝 / 未知模型 / 显式列表判定）+ `lib/api-auth.test.mjs` 1（visibility 路由 session 类））；**1663** = 1660 + 3（P4a 免鉴权占位：`lib/model-wizard.test.mjs` 1（`resolveWizardApiKey`）+ `lib/no-auth-key-contract.test.mjs` 2（装好的 pi 接受占位 / 无 key 解析为无 auth））；**1660** = 1635 + 25（Qoder 借鉴 P3：`lib/models-config-conflict-merge.test.mjs` 25（provider/字段/model-id/header-键粒度 / 结构删除规则 / 凭据空值不算编辑 / 四张意图旁表重建 / banner 抑制守卫））；**1635** = 1619 + 16（Qoder 借鉴 P2：`lib/model-batch-test.test.mjs` 16（并发上限 / abort 丢弃迟到 / 只重测 fail / keepPass 重入 / remove / reset / 抛错收敛））；**1619** = 1599 + 20（Qoder 借鉴 P1：`lib/model-test-error.test.mjs` 20（pre-status 顺序 / status 映射 / 消息兜底 / 金丝雀守卫 / loadError 瞬态切分））；**1599** = 1577 + 22（模型向导一批：`lib/model-presets.test.mjs` 8 + `lib/model-wizard.test.mjs` 9 + `lib/catalog-model-fallback.test.mjs` 新增 4（limits 随行预填 / 不计入冲突）+ `lib/api-auth.test.mjs` 新增 1（catalog-defaults 分类））；**1577** = 1560 + 17（模型面板一批：`lib/provider-picker.test.mjs` 8（精选顺序 / 搜索可达全量 / 显示全部 / 百炼预设）+ `lib/catalog-model-fallback.test.mjs` 9（按-id 兑底：一致合并 / 归属 provider 优先 / 冲突无归属则跳过 / 拷贝不共享））；**1560** = 1536 + 24（压缩 P1+P2：`lib/compact-held-send.test.mjs` 6 + `lib/session-usage.test.mjs` 6 + `lib/compaction-outcome.test.mjs` 6 + `lib/agent-event-model.test.mjs` 重试 6）；**1536** = 1535 + 1（`lib/sdk-pin.test.mjs`：装上的 cross-spawn >= 7.1.0，**读磁盘**而不是读 SDK 声明）；1535 = 1527 + 8（`lib/install-integrity.test.mjs`：安装被截断时启动前点名缺失文件 —— 存在且非空 / EDQUOT 措辞 / 三个入口的源码守卫）；1527 = 1523 + 4（`lib/external-app-lifecycle.test.mjs`：exit 钩子 / 端口重试 / child 身份判据）；1523 = 1516 + 3（`lib/session-projection-cache.test.mjs`：有界清扫 / 反向索引）+ 4（`lib/im/config.test.mjs`：原子写 + 0600）；1516 = 1513 + 3（`lib/session-switch-guards.test.mjs`：迟到 `get_tools` / `get_commands` 的归属复检）；1513 = 1509 + 4（`lib/file-access.test.mjs`：agent 目录不是工作区 —— 父目录作根 / 符号链接 / `allowFileRoot()` / cwd）；1509 = 1507 + 2（`lib/sdk-pin.test.mjs`：装上的 minimatch 下限 / override 不得低于 SDK 钉版）；1507 = 1499 + 2（改名读侧一致 / reducer 事件）；1499 = 1487 + `lib/image-limits.test.mjs` 12 例；1487 = 1485 + 2 例（让路语义 / 双胞胎防漂移）；1485 = 1472 + `lib/context-budget.test.mjs` 13 例；1472 = 1457 + `lib/prompt-sections.test.mjs` 9 例 + `lib/context-breakdown.test.mjs` 新增 6 例；
1457 = 1449 + context-ring 8 例（6 几何/语义 + 2 条源码守卫）；1449 的构成：
（1380 + `lib/widget-message-policy.test.mjs` 的 8 个 + `lib/prompt-admission.test.mjs` 的 6 个
+ `lib/command-env.test.mjs` 的 8 个 + `lib/command-env-runtime.test.mjs` 的 4 个
+ `lib/node-engine-floor.test.mjs` 的 5 个 + `lib/cli-stop-policy.test.mjs` 的 7 个 + `lib/ci-gates.test.mjs` 的 8 个
+ `lib/agent-event-wire.test.mjs` 的 7 个 + `lib/api-auth.test.mjs` 的 1 个 + `lib/sdk-pin.test.mjs` 的 5 个）。脚本里增删断言时，
同一 commit 更新本节与 `docs/NEXT-SESSION-HANDOFF.md` 的数字。

## 代码地图（2026-12-01 规模；行数只作量级参考，不要当断言）

```
app/            70 个 API route + App Router 页面
components/     ModelsConfig 2618 · ChatInput 2461 · SessionSidebar 1462 · FileExplorer 1109 ·
                ChatWindow 934 · AppShell 835 · MessageList 361 · AppToolbar 238
                + 已拆出：ComposerModelMenu 433 · ContextBreakdown 447（圆环面板：占用/推理/预算/
                  消耗/压缩）· SessionTreeItem 272 · SidebarProjectSwitcher 253 · ContextRing 268
                  （composer 压力环，hover 预览 / click 固定）· SubagentFloatingPanel 159 ·
                  SessionTitleEditor 135 · ComposerOverflowMenu 129 · AutoTitleButton 78
                  （`TopBarSessionStats` 已于 0.8.224 删除 —— 压力只有一个表面，不要复活）
hooks/          useAgentSession 2356 · useExtensionUi 220 · useAgentStream 168 · useBashLive 129 ·
                useWorkspaceTabs 73
lib/            rpc-manager 2341 · session-reader 637 · agent-event-model 394 ·
                context-ring（70/90 阈值 + 环几何，纯函数）· context-breakdown（5 段/2 段分桶）·
                prompt-sections（组合时的精确字符数分段 + 线上闭集投影）·
                context-budget（会话预算：只缩不涨的钳制 + 相对档位 + 克隆注入）·
                image-limits（图片缩放上限：模型未声明时填 1568px/1MB）·
                thinking-levels / thinking-hints（档位与三态可用性提示）·
                subagent-control（能力门控 / 动作矩阵 / stopping 状态机，纯函数）·
                session-sidebar-model 118 · models-config-model 150 · workspace-tab-model 40 ·
                content-blocks / subagent-widget / subagent-run / session-reparent /
                provider-error / provider-error-message / bash-live-buffer / sse-detach 形状（0.8.173–177 的闸门）·
                api-auth / api-error / path-security / file-access / request-security / atomic-file …
bin/            pi-web.js（CLI/守护进程）· annovibe-im-gateway.js（IM sidecar）
scripts/        check-npm-pack.mjs · ui-fixture.sh · ui-smoke.mjs · api-smoke.mjs · bench-sessions.mjs
docs/           adr/ plans/ prompts/ archive/ + roadmap-0.9 + handoff + component-split-plan 等
                （archive/ = 已完成/已废弃设计稿，只作历史参考）
```

关键不变量（违反任何一条都会造成历史 bug 复现）：

1. **API 凭据只来自 cookie / gateway bearer / internal token**，绝不由 `Host`、URL hostname 或
   `X-Forwarded-For` 推导（ADR-0004，`lib/api-auth.ts` 是唯一分类表）。
2. **文件写路径**必须经 `lib/file-access.ts` 或「服务端生成的成员白名单」（skills 写边界）。
3. **hook 返回并被 effect 依赖的回调必须身份稳定**（`hooks/useBashLive.ts` 的 ref 手法）。
4. **agent 事件处理保持分发器**：纯决策在 `lib/agent-event-model.ts`，副作用是数据。
5. **不要用 `Host: localhost` 之类的本地判断做授权**；sidecar 走共享密钥。
6. `fork` 之后必须立刻销毁 wrapper；`entryIds` 必须与 pi 的 context 条目一一对应。
7. **消息 `content` 数组必须恒为稠密**：流式装配给跳过的 index 填 `padding` 占位块
   （`lib/streaming-message.ts` + `lib/content-blocks.ts`），任何迭代都要先 `isContentBlock()`；
   稀疏数组会让 `block.type` 抛 `reading 'type'` 并打穿到路由级边界（债务 §18）。
8. **`writeFileSync({mode})` 会被 umask 掩掉**：要保住权限位必须 `chmod`（`lib/atomic-file.ts` 已如此做）。
   本机 umask 是 `002`、CI 是 `022`，所以「本地绿了」不代表权限位对 —— 涉及 mode 的断言必须显式设 umask
   （见 `lib/session-reparent.test.mjs` 的 umask 用例）。
9. **扩展 widget 里的 `PI_*_JSON:` 是协议不是文案**：`hooks/useExtensionUi.ts` 只把
   `classifyExtensionWidgets()`（`lib/subagent-widget.ts`）筛出的人类可读部分交给渲染层（债务 §17）。
10. **子 agent 控制面事件走 `emitTransient()`，不进 replay 环**（`lib/rpc-manager.ts`）：
   `subagent_activity` / `subagent_child_status` 在输出期可达 ~1 次/秒。进 200 条 ring 会把
   `message_update` delta 挤掉（重连即 `replay_gap` → 整段重载）；刷新 `lastEventAtMs` 则让 25 s
   的流式 stall 自愈被永久续命。客户端对应用 `isSubagentControlEvent()`
   （`lib/subagent-control.ts`）把这两个类型排除在 `lastStreamActivityAtRef` 之外。

## 环境注意（本机）

- `NODE_ENV=production` 已导出 → 安装依赖必须 `npm install --include=dev`，否则 devDependencies 被剪掉。
- `npm run build` 与 `npm run dev` 不能同时占用 `.next`；跑冒烟时用 `next start` + 独立端口，
  结束后 kill 进程并清理临时目录。
- **不要动真实 `~/.pi/agent`**：验证一律用 `PI_CODING_AGENT_DIR=/tmp/...`。
  只有「扩展/子代理真实模型验证」那条提示词允许**符号链接**用户凭据，且需用户明确许可。
- 端口：`30141` 是用户正在运行的实例，**不要碰**；测试用 31234/31300 等。

## 工作方式

1. 先读、再测、再改；改完用同一套门禁对比（不要跳过冒烟）。
2. 每个工作包独立提交，提交信息写清「为什么」而不只是「改了什么」。
3. 发版遵循 `AGENTS.md`：bump patch、CHANGELOG 顶部条目、`tsc`、annotated tag。
   **`git push`（含 tag）之前，把版本、CHANGELOG 与门禁结果贴给用户确认。**
4. 遇到与本文冲突的旧文档，以 `AGENTS.md` + 本次提示词 + 代码现状为准，并在完成后修正文档。
5. 不要为了「看起来更快」而降低验证标准；有疑问就当面向用户确认，而不是猜。

现在告诉我：你被分配的是哪个债务项（`docs/tech-debt.md`），以及是否已读过 `AGENTS.md` 与对应提示词。
