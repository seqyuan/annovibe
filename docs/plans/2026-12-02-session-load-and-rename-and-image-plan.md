# Session 加载优化 + 改名统一 + 粘贴图片策略：详细方案

- 日期：2026-12-02
- 状态：**方案稿，待船长裁决后实施**
- 依据：三份子 agent 侦察报告（deepseek-harness / oh-my-pi / pi-web，全文在
  `~/.pi/agent/.../subagent-artifacts/outputs/{97925a4b,37eeaaa,bcf6ccf}/context.md`）
  + 本机实测（`/Volumes/data/tmp-review` 命令留痕）。
- 原则：**measured, not guessed**——本文每个「痛点」都带本机测量数字；
  每个方案点都标注「学谁 / 不学谁 / 为什么」。

---

## 0. 本机实测基线（决策依据）

| 事实 | 测量 | 含义 |
|---|---|---|
| 会话总量 | 78 目录 / 917 文件 / 1.3GB | 列表侧不是瓶颈 |
| 列表全枚举 | readdir 917 文件 **45ms**（我方 header-only 读法） | pi-web 的磁盘列表索引**无收益** |
| 列表 warm 命中 | **5ms**（bench-sessions） | 缓存已足够 |
| 最大会话 | 51MB / **仅 609 行**，平均 88KB/行 | 瓶颈是**巨行**不是行数 |
| 51MB 行构成 | **36 张 inline base64 PNG = 49MB**（toolResult 侧，全部 2000px、单张最高 4.5MB） | 根因是 SDK 4.5MB 单图上限 + inline 落盘 |
| `SessionManager.open` 51MB | **228ms**（608 entries） | 冷解析成本（JSON.parse 整行） |
| 裸 read+split+parse 51MB | 272ms + 71ms | parse 是主项；读 defer 链路**无损**（实测顶层 `data` 形状也能剥，628→134 字节） |
| 冷开 tail | `coldBytesRead ≈ fileSize`（bench-session-open） | 刻意扫到文件头（在 compaction 停会丢 `thinking_level_change`，有测试钉住） |

---

## 0.5 SDK 事实核对（三条，两条推翻了初稿写法）

> 写方案的初稿里有两条是**推断**的，核对 SDK 源码后都不成立。留档以免再被猜一遍。

### F1 `session_info` 在 context 里，但不产生消息 → **运行中改名安全**

`buildContextEntries()` 返回**整条路径**（含 `session_info`，`session-manager.js:201-231`），
所以改名会让 leaf 指向它。但 `sessionEntryToContextMessages()` 对
`session_info` 落进最后的 `return []`（`session-manager.js:166-192`），而
`contextProducingIds()` 正是按「产生 ≥1 条消息」过滤的（`session-tail.ts:872-879`），
`projectProducingMessages()` 也 `if (rawMessages.length === 0) continue`（`session-tail.ts:944-946`）。

⇒ **改名不会在消息列表里多出条目，`entryIds` 对齐不受影响。**
方案初稿担心的「运行中改名会漂移 entryIds / 必须挪进 IDLE_GATED」**不成立**，不需要降级。

### F2 `ImageContent` **没有** `path` 字段 → 方案初稿的 C1-α（prompt 图片 path 化）**不可行**

- SDK 类型是 `{ type: "image"; data: string; mimeType: string }`（`pi-ai/dist/types.d.ts:280-284`），
  **无 `path`**。`lib/types.ts:55-65` 里的 `path` / `source` 是 annovibe 本地扩展（UI 用）。
- `_normalizePromptImages()` 第一句就是 `Buffer.from(image.data, "base64")`
  （`agent-session.js:1676-1690`）——传 path 形状会得到空 buffer，
  `processImage` 失败后**静默丢弃图片**（只回一条 hint）。
- pi SDK **没有** omp 那种 blob 外置 + 读时回填（`grep blob|rehydrate` 在 core 下为空）。

⇒ 「把已上传的 path 发给 SDK」这条路封闭。**C 包必须换成 SDK 支持的旋钮。**

### F3 真正的旋钮：`model.inputLimits.images.resize`（**同时管用户图与工具图**）

schema 已校验：`{ maxWidth, maxHeight, maxBytes, jpegQuality }`
（`pi-ai/dist/providers/model-schema.d.ts:51-79`）。两个消费点：
- 用户 prompt 图：`_normalizePromptImages()` → `resizeOptions: this._limitsModel()?.inputLimits?.images?.resize`
  （`agent-session.js:1682-1685`）
- 工具结果图：`normalizeToolResultImages()`（`agent-session.js:425-428`）与
  `read` 工具本身（`core/tools/read.js:206-209`）

默认值 2000×2000 / **4.5MB** / jpegQuality 80（`utils/image-resize-core.js:9-14`）。
⇒ 这是唯一既能缩用户图、又能缩工具图的官方旋钮，且**落盘的就是它处理后的结果**。

### F4 51MB 会话的图其实来自 `read` 工具，不是粘贴

实测该 51MB 文件：36 张 inline PNG **全部**是 `toolResult`，`toolCallId` 反查工具名 **100% 是 `read`**
（agent 读了 2000px 的 PNG）。粘贴图在这台机器上并不多。
⇒ C 包若只治「粘贴」，对这 49MB **一点用都没有**。必须从 `inputLimits` 下手（见 F3）。

### F5 `.annovibe-uploads/` 是只写不读的副本

`uploadChatImages()` 把图存成文件（`useAgentSession.ts:1360-1369`），但**服务端没有任何读回路径**
（`grep annovibe-uploads` 只有写入与注释）。它的唯一用途是乐观消息的 `path` 字段让浏览器经
`/api/files/` 显示全分辨率；会话一重载就从 inline data 渲染，副本从此是**死数据**。

## 1. 工作包 A：流式/让路式解析（学 omp 的 ≥8MiB 流式）

### 问题
51MB 会话冷开：`SessionManager.open` 228ms / 我方 tail 解析同量级，全部**同步阻塞事件循环**。
Next.js server 是单进程单线程——一个用户冷开大会话，所有其他用户的请求停 300ms。

### 方案（A1：分块 parse + 主动让路）

**改动点只有一个函数族**：`lib/session-tail.ts` 的骨架/正文解析循环。

```
现状：readFileSync → split('\n') → 每行 JSON.parse —— 一次性、阻塞
改为：256KB chunk readSync（已有 JSONL_CHUNK_BYTES）→ 行缓冲 → 每处理 N 行
      （或累计 M ms）await setImmediate() —— cooperative yield
```

- **不学 omp 的 Bun.file().stream()**：我们是 Node `readSync` 有界读（防 NFS 拖影把
  读撕成两段），chunk 读已在；缺的只是 parse 之间的 yield。
- **学的是它的两个参数**：每 1MiB 或 8192 条 yield 一次（omp `session-loader.ts:41-42`），
  坏行恢复窗口 64KiB（防二次方重扫）。
- **SDK 的 `SessionManager.open` 路径不动**：那是 SDK 代码。但 L4 活会话启动
  （`startRpcSession`）对大文件同样 228ms——同样只影响单次操作，且 POST 本来就是
  慢路径。**不为它改 SDK。**

### 边界与陷阱（每条都有出处）

1. **`parentId` 可以指回文件任意位置**（分支结构），所以**不能**学 pi-web 的
   「字节偏移续扫/跳过旧文件段」——分支回溯可能要求读任意旧行。**只在 parse 阶段
   yield，不改「必须读到头」的语义**（`session-tail.ts:1-9` 注释 + 
   `session-tail.test.mjs:133-145` 的 `skeletonSuffixIsEnough` 负例已钉死）。
2. `useAgentSession` 的 reducer 期望**一次性拿到整页**（replace/keep-append 语义）。
   流式只发生在 server 侧 route 内部，**wire 形状不变**，客户端零改动。
3. yield 引入的中间态只在函数内部，无并发写风险（读路径本来就有 mtime 键缓存）。

### 验收
- `bench-session-open` 新增 `parseYieldCount` 与 `maxBlockingMs` 指标：51MB 文件
  冷开时单次同步阻塞 **< 16ms**（一帧），总时长允许 +10%。
- 新增单测：注入 >8MiB 会话 fixture，断言 yields ≥ 总字节/1MiB - 1。
- 既有 1485 单测全绿（`session-tail` 测试是行级行为断言，不受分块影响——但要跑通证）。

### 规模估计
1 个文件（session-tail.ts）+ bench + 测试，约 1 天。

---

## 2. 工作包 B：两段式首屏（学 pi-web 的 summary=1）

### 问题
侧栏 50 条 = `listSessionsFast` 全量 header 读。917 文件 45ms 不是痛，但**那 45ms 发生在
导航切换项目时**，且每个文件 3 次有界读（head 8KB → tail 8KB → first-message 重试 20KB）。
100+ 会话的项目首次渲染串行等待。

### 方案（B1：detailsPending 两段）

- **学 pi-web**（`session-list-scanner.ts:116-184`）：`GET /api/sessions?cwd=&summary=1`
  只读每文件**首行 header**（≤4KB），title 缺失的行返回 `name: null, detailsPending: true`
  ——侧栏先渲染（会话已可点击、cwd/时间/id 可用），普通 listing 稍后补全 name/首消息。
- **不学它的持久化 json 索引**：本机 45ms 全枚举，索引是负收益（还引入失效问题）。
- 响应加 `sessionListVersion` + pending 计数；侧栏收到补全后**只更新 name 字段**，
  不重建树（`SessionSidebar` 已是 data 逐行更新，核对 merge 点即可）。

### 边界
- `summary=1` 与 `force=1` 正交；分页（`limit/offset`）作用于排序后的完整列表
  ——summary 模式**不做** limit 分页（首屏语义就是「全部行的轻量视图」）。
- 客户端 fallback：老 server 无 `detailsPending` 字段时行为不变（字段可选）。

### 验收
- `bench-sessions` 加一档 `summary first request` 指标：单文件有界读 1 次（≈现在 1/3 的 IO）。
- smoke:ui 断言「summary 响应含 detailsPending 行、补全后 name 到位、树不重建
  （用行数/stable id 比对）」。

### 规模
route + sidebar 合并点 + 测试，约 1 天。

---

## 3. 工作包 C：聊天窗口图片处理策略（按 F2/F3/F4 重写）

### 3.0 先把「策略」摊开（这是船长要的那个选择）

| 策略 | 会话落盘 | 模型可见 | 全分辨率回看 | 可行性 |
|---|---|---|---|---|
| **A 现状**：inline + 上传副本 | 双份，单图 ≤4.5MB | ✓ | ✓（副本） | 已实现 |
| **B 只 inline**（去掉上传副本） | 一份 | ✓ | ✗（靠 inline 原图，defer 后走 media 路由） | 改 3 行 |
| **C 缩小才 inline**（`inputLimits` + 前端降采样） | 一份，单图 ~300KB | ✓ | ✗（但本来就是缩略图场景） | 官方旋钮 |
| **D path 化**（图存文件、消息只存路径） | 极小 | **✗** SDK 无 path 图能力（F2） | ✓ | **不可行** |

**结论：走 C，并把 B 作为 C 的副产品**（缩小后不再需要那份全分辨率副本，除非用户显式要）。

### 3.1 C-1（核心）：注入 `inputLimits.images.resize` 默认值

**学谁**：不是学 omp 的 blob 存储（我们不能改 SDK 格式），而是**用 SDK 自己的 schema 旋钮**。

- 新增 `lib/image-limits.ts`（纯函数）：
  ```ts
  export const CONTEXT_IMAGE_RESIZE_DEFAULTS = { maxWidth: 1568, maxHeight: 1568, maxBytes: 1_000_000, jpegQuality: 82 };
  export function withImageResizeLimits<T extends { inputLimits?: ... }>(model: T): T
  ```
  `withImageResizeLimits` **只在模型自己没声明 `inputLimits.images.resize` 时**填充默认；
  声明了就完全尊重用户。与 `withContextBudget` 同一个「克隆不就地改」规矩（共享目录对象）。
- 注入点：`startRpcSession()` 的模型克隆处（0.8.226 刚建的 `budgetModel`/`withContextBudget`
  那条路径）——扩成 `withSessionModelOverrides(model, { budget, imageLimits })`，
  **并且改成「总是克隆」**（预算为 null 时也要能注入图限）。
- 为什么 1568 / 1MB：**1568 是 Anthropic 文档里的视觉输入推荐长边（文档依据，非本机实测）**——
  超过部分会被服务端二次缩放，白花带宽；1MB 覆盖 1568px PNG 的常见体积，
  把 SDK 默认的 4.5MB 天花板砍到约 1/4.5。**这两个数字是起始值，实施时用真实截图验证一次**：
  15an 探针会把「解出后的像素与体积」打出来，按实测再定。
- **负控/验收**：`test:api` 15an —— 用 fixture 生成一张 2000×1500 纯色 PNG（体积 ~4MB）
  发一轮 prompt，读回会话文件断言 image block 的 base64 解出后**像素 ≤1568** 且体积 <1MB。
  去掉 `withImageResizeLimits` 那一行 → 探针红（图回到 2000px）。

### 3.2 C-2：前端降采样（二级防线，解决「粘一张 8MB 截图」的**上传与内存**成本）

即便 C-1 让落盘变小，**粘贴瞬间**仍要把 8MB base64 送进内存、POST 到 `/api/images/upload`、
再 base64 一次发给 `/api/agent`。这条链的浪费发生在 C-1 之前。

- `components/ChatInput.tsx` 的 `processImageFiles()`（`:585-604`）在 FileReader 之前加一步：
  `createImageBitmap(file)` → 超长边则 canvas 缩到 1568 → `canvas.toBlob("image/jpeg", 0.85)`。
  纯客户端，约 40 行；**只在 `file.size > 512KB` 时触发**（截图正常也就几百 KB，不动它）。
- 与 C-1 的关系：C-1 是**兜底**（工具图、CLI 建的会话、绕过前端的路径都覆盖），
  C-2 是**提前省钱**（少传两次 base64）。两者不冲突。
- **风险**：`toBlob` 会把 PNG 转 JPEG（透明通道丢失）。截图/照片无所谓，**带透明的图会被改**——
  所以：`file.type === "image/png"` 且检测到 alpha 时保持 PNG（`toBlob("image/png")`），
  只在体积仍超限时才转 JPEG 并**在附件 chip 上显示「已压缩」**（诚实标注，不静默降质）。

### 3.3 C-3：`.annovibe-uploads` 副本的去留（B 策略，产品决策）

现状是**只写不读**（F5）。三个选项：

1. **删掉上传**（最省）：`useAgentSession` 不再 `uploadChatImages`，乐观消息的 `path`
   改成就地 `data:` URL 预览。会话重载走 defer + media 路由（0.8.223 已实现）。
   `.annovibe-uploads` 目录只保留给「用户显式保存到项目」的未来功能。
2. **保留上传，但懒加载**：只在用户点「查看原图/保存」时才上传。
3. **保持现状**（两份数据）：最贵，且副本无人读。

**建议 1**，但它是**行为变更**（用户现在能在文件树里看到粘贴的图），需船长点头。
若选 1，需同时：`/api/images/upload` 路由保留（IM/未来用），只是 web 粘贴路径不再调。

### 3.4 历史会话瘦身（可选，止损而非治本）

已有 51MB 级会话不会因为 C-1/C-2 变小。给一个**显式**工具：
`POST /api/sessions/[id]/compact-images`（idle-gated）——把 leaf 路径上 >256KB 的 inline 图
重写成「已移除」占位（**明确告知模型看不到该图了**），文件重写走 `writeFileAtomicSync`。
- **诚实边界**：这是破坏性操作，UI 必须写「历史图片将被移除，模型将无法再看到它们」。
- 默认不做，只在会话文件 >20MB 时侧栏提示一次。
- 工作量半天，**建议延后**，不与前三项混提交。

### 验收（C 整包）
- C-1：15an 探针（像素 + 体积双断言），负控过。
- C-2：单测（纯函数 `planImageDownscale(file)` 返回是否需要/目标尺寸）；
  smoke:ui 一条「粘贴 800KB PNG → 附件 chip 显示已压缩 → 会话文件内 base64 <1MB」。
- C-3：按裁决结果加「不再产生 `.annovibe-uploads` 孤儿」的断言。
- 实测目标：**新会话不再可能产生 >5MB 的 inline 图**；51MB 级文件从源头消失。

### 规模
C-1 1 天（含探针）· C-2 1 天 · C-3 半天 · C-4（历史瘦身）0.5 天且延后。

## 4. 工作包 D：session 改名统一（四条路径收口）

### 现状实测（问题比想象的具体）

**改名有 4 条互不一致的写路径**：

| 路径 | 写法 | 竞态 | 后果 |
|---|---|---|---|
| 顶栏 inline 编辑（AppShell→PATCH） | 裸 `SessionManager.open(filePath)` + `appendSessionInfo` | **活 wrapper 正在 appendFileSync 时，两个进程各持一份内存 fileEntries，各自 append**——文件里出现**分叉的 session_info**（双方 parentId 都指向同一个旧 leaf） | 下一轮 SDK open 读到**两条 session_info**；「最后一条赢」语义下**改名可能被另一进程的旧视图覆盖**；更糟：树里多出一个假分支 |
| 自动命名（auto-name route） | 经 `startRpcSession`（**正确路径**） | 无（wrapper 独占） | ✓ |
| `set_session_name`（RPC 命令） | 经 wrapper（正确） | 无 | ✓ |
| 创建时命名（session-create） | 创建瞬间无并发 | 无 | ✓ |

另外两个次生缺陷：
- **PATCH 的静默失败**：`AppShell` 的 `catch {}`（AppShell.tsx:211-213）——保存失败
  本地标题不变、**用户以为改成功了**。这是 review §2.5 记过的「静默失败」类。
- **改名不刷新已打开的顶栏标题**：PATCH 成功只 bump `refreshKey`（列表刷新），
  `ChatWindow` 内部 `session.name` 不重新拉取的话顶栏显示旧名（编辑路径自己
  setSelectedSession 掩盖了它，但列表里点同一会话回来时不掩盖）。

### 方案（D1：PATCH 收口到 wrapper + 失败可见）

**D1-α：PATCH 走 `startRpcSession`（与 auto-name 同款独占）。**
```
现状：SessionManager.open(filePath) → appendSessionInfo
改为：getRpcSession(id)?.isAlive() ? wrapper : startRpcSession(id, filePath, cwd)
      → wrapper.send({type:"set_session_name", name})
```
- `set_session_name` 已存在且 idle-gated 外（非 busy 也能改名——改名不是危险操作，
  但**运行中 wrapper append 与我们 PATCH 双写才是原问题**；经 wrapper 串行化后消失）。
- **`set_session_name` 保持在 IDLE_GATED 之外**——F1 已核对：
  `session_info` 虽在 `buildContextEntries()` 的路径里，但
  `sessionEntryToContextMessages()` 对它返回 `[]`，`contextProducingIds()` 按
  「产生 ≥1 条消息」过滤，`projectProducingMessages()` 直接 `continue`
  ⇒ **不产生消息、不移动 `entryIds`**。运行中改名安全，无需降级门控。
- 删 PATCH 里的裸 open；`invalidateCachedSessionContext` + `bumpSessionIndex` 保留。

**D1-β：把 SDK 的 `session_info_changed` 转发给客户端（白捡的一致性）。**
`AgentSession.setSessionName()` 除了 append 还 `_emit("session_info_changed")`
（`agent-session.js:3351-3356`），而 annovibe **没有转发它**（全仓 grep 为空）。
⇒ 后果：改名成功后顶栏标题靠 `setSelectedSession` 自己改、侧栏靠 `refreshKey` 重拉，
**另一个标签页永远看不到**。转发后：顶栏即时更新、侧栏只更新那一行的 name（不重建树）。
这条是纯增量、风险低，且顺手解决「改名后标题不刷新」的老问题。

**D1-γ：失败可见 + 失败恢复。**
`AppShell.handleSaveTitle` 的 `catch` 改为 setAutoNameStatus 同款错误条（复用
`{kind:"error"}` 通知位）；`res.ok` false 时回滚本地 `selectedSession.name` 到
fallbackTitle（现在 res.ok false 时本地没改过、但**编辑框已收起**——用户输入丢了，
改成失败时**回填草稿**重新展开编辑框）。

**D1-δ：名字的「单一真相」核对（读侧已有，写侧收口后自洽）。**
读侧三处已经一致（`session-name.ts` 镜像 SDK 语义、`extractSessionNameFromTail`
最新一条赢、`SessionInfo.name` 由此而来）。PATCH 收口后，**历史遗留的分叉文件**
（如果本机真有双 session_info 并存）不受影响——「最后一条赢」天然容错。
加一条**数据体检探针**（不做修复）：`test:api` 15ao 扫 fixture 造一个双
session_info 文件，断言显示名 = 文件里最后一条（把语义钉进测试，防 SDK 变卦）。

**不学 dsh 的「世代文件」/omp 的「256B title slot」**：都要求改格式；
SDK 的 append-only `session_info` 是可接受的（51MB 会话里一条 rename 行 100B）。

### 验收
- `test:api` 15ap：**并发竞态探针**——模拟 wrapper alive 时 PATCH（先 POST get_state
  启动 wrapper，立即 PATCH），断言文件里新增 session_info 恰好 1 条、parentId 链
  不断裂（读回 buildTree 无假分支）。负控：把 PATCH 退回裸 open → 探针红
  （会出现 2 条分叉 session_info 或链断——按实际形状断言）。
- 15ao（双 session_info 语义钉死）。
- smoke:ui：改名失败路径（mock 500）断言错误条出现、编辑框重新展开、草稿保留。
- AppShell 的静默 `catch {}` 删除（用 lint 的 no-empty-catch？没有就加源码守卫进
  ci-gates 式测试）。

### 规模
D1-α 半天（含 SDK `buildContextEntries` 对 session_info 的核对）；β+γ 1 天；
探针 1 天。合计 ~2.5 天。

---

## 5. 实施顺序与依赖

```
A（流式 parse）        ——独立，先做（最便宜、纯 server 侧，直接打实测痛点）
C-1（inputLimits 注入）——第二个（收益最大：51MB 的 49MB 是 `read` 工具图，F4）
D（改名统一）          ——独立，可并行（F1 已消解唯一的 SDK 核对项）
B（两段式首屏）        ——第四（45ms 不是痛，但导航切换可感知；A 改完 reader 顺手）
C-2（前端降采样）      ——第五（与 C-1 不冲突，解决粘贴瞬间的传输/内存）
C-3（uploads 去留）    ——等船长裁决后（行为变更：文件树里会看不到粘贴图）
C-4（历史瘦身）        ——延后（破坏性，且是止损不是治本）
```

**每个包独立提交、独立可发版。** C-3 是唯一需要产品决策的；其余都是纯收益或可回退。

每包独立提交、独立可发版；`expectedChecks` 数字按 AGENTS 规矩同 commit 更新。

## 6. 总验收（全包完成时）

- `bench-session-open`：51MB 文件 maxBlockingMs < 16ms（A）
- `bench-sessions`：summary 首请求 IO ≈ 全量的 1/3（B）
- **新会话不再可能产生 >5MB 的 inline 图**（C-1 的 `inputLimits` 同时管用户图与 `read`/工具图；
  C-2 再砍掉粘贴瞬间的传输量）；51MB 级文件从源头消失（C）
- 改名四路径 → 一路径；PATCH 竞态探针 + 双 session_info 语义钉死（D）
- 全门禁绿 + 每条新断言负控过

## 7. 风险清单

| 风险 | 缓解 |
|---|---|
| A 的 yield 拖长总时长 | 验收允许总时长 +10%；一帧 16ms 上限钉住最坏等待 |
| C-1 注入的图限让某些 provider 抱怨分辨率不足 | 只在模型**没声明** `inputLimits` 时注入；声明了就完全尊重。1568/1MB 由 15an 实测后定值 |
| C-2 的 canvas 降采样丢透明通道 | PNG + 检出 alpha 时保持 PNG；仅在仍超限时转 JPEG，并在 chip 上标「已压缩」 |
| ~~D 的 session_info 语义不利~~ | **已核对消解**（F1：产生 0 条消息，entryIds 不受影响） |
| pi SDK 升级改 image 格式 / 改 `inputLimits` schema | C-1 的 15an 探针会红——这正是它存在的意义 |
| C-1 收紧图限后某些 provider 抱怨图太小 | 默认 1568/1MB 是 Anthropic 官方视觉推荐值；仍留「原图」档由模型配置覆盖（声明了就尊重） |

---

## 8. 实施记录与三处推翻（2026-12-02 落地后回填）

按 A → C-1 → D → B → C-2 施工。**B 被实测否掉**，**C-1 的规则改了一次**，
**A 的理由改写了一次**。留档以免下一轮又照初稿做。

### A：让路，而不是「省掉 parse」

初稿的依据是 `SessionManager.open` 228ms 与「parse 23MB」。实测纠正两点：

| 初稿说法 | 实测 |
|---|---|
| 瓶颈是 JSON.parse | **不是**。2.78MB 的行 JSON.parse 只要 4ms；预剥离 base64 反而 **25ms**（更慢） |
| 冷开 190ms 全是 parse | 冷扫 `readSessionSkeleton` = 125ms，是**读 53MB + 逐行扫描**；page 装配另算 |

所以 A 落地为**分片让路**（`YIELD_AFTER_MS = 8`，共享 generator + async/sync 两个外壳）。
结果：冷扫最长连续阻塞 **130ms → 9.1ms**，总时长不变。
仪器也换了：`setInterval`/`monitorEventLoopDelay` 会假绿（本机两次测出 0ms），
**用「调用前挂一个 0ms 定时器，看它多久才触发」** 才准。

遗留：骨架缓存命中时 page 装配仍 ~54ms 一次性阻塞 → `docs/tech-debt.md` §53。

### C-1：规则从「模型声明就尊重」改成「**用户** models.json 声明才尊重」

初稿写「模型已声明 `inputLimits.images.resize` 就尊重」。实测发现
`2000/4718592/80` 是 pi-ai **供应商目录数据**（`providers/data/*.json`）给每个视觉模型
预置的默认值 —— 于是那条规则对所有有目录条目的模型都是**空操作**，15an 探针
第一次跑就报 `{"maxBytes":4718592,...}`。改成读用户 models.json（`models[]` +
`modelOverrides`）后才真正生效。

顺带确认 SDK 内部还有**两条** consumption point（prompt 图 + 工具结果图 + read 工具），
所以这一个旋钮同时治「粘图」与「read 读图」——后者才是那 49MB 的真凶（36 张全是 `read`）。

已知缺口：新会话第一次启动若既无 transcript 模型又无 settings 默认，不传显式模型
→ 那一个 turn 仍用 4.5MB。见 `docs/tech-debt.md` §54。

### B：**不做**（实测否掉）

初稿说「100+ 会话首次渲染串行等待」。实测（本机 140 个会话的最活跃项目）：
`listSessionsForCwd` **冷 26ms / 温 8ms**。两段式首屏（`summary=1` + `detailsPending`）
省不到 20ms，却要引入一个跨请求的状态机与「name 稍后补齐」的 UI 分支。
**收益不足，取消。**

### D：比初稿多出两处

1. `PATCH` 只在**活 wrapper 存在时**走 wrapper；没有 wrapper 时裸路径本来就安全
   （无第二写者），不为改名去起一个 AgentSession。
2. 顺带修了 `extractSessionNameFromTail` 的 `continue`：它与
   `getSessionNameFromEntries` / SDK `getSessionName()` 不一致，导致「清掉标题」
   在侧栏看起来像「改回来了」——同一个规则三处实现，那一处是异类。

E2E 负控（我在克隆里做的）：把 PATCH 退回裸路径 → `forkPoints=1`，15ap 变红。
