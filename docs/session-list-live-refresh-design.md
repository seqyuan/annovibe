# 会话/项目列表实时刷新设计

> 关联文档:`session-architecture-upgrade-plan.md`(总览 §1.2 消息推送)、`message-completion-truncation-fix-plan.md`(同类双源竞态的另一个具体场景)。
> 对比对象:`/Volumes/process/tmp/agents/deepseek-harness`(dsh)。
> 目标:去掉「Projects 与 New Project 之间的刷新按钮」依赖,让侧栏项目列表 + 会话列表像 dsh 一样**自保持新鲜**,而不是靠手动刷新兜底。

---

## 0. 一句话结论

对齐 dsh 的**原则**(push + 增量补漏 + 单一索引真值),而不是照搬它的**机制**(事件溯源 + seq 寻址)——后者要求 pi 暴露 seq 化存储,annovibe 作为 pi 的控制面板做不到。可行的落地分两步:

1. **第一步(低成本)**:给列表接口加「索引指纹」,侧栏轮询从「拉全量」降为「O(1) 问指纹,变了才拉」;服务端用 `fs.watch` 加速,但轮询兜底。
2. **第二步(贴近 dsh 事件化)**:把「指纹变了」升级为结构化变更事件(created/changed/deleted/project-added)fan-out,侧栏订阅而非轮询。

---

## 1. 现状与问题

### 1.1 刷新按钮到底做什么

`components/SessionSidebar.tsx` 的 `handleRefreshProject`(约 775 行):

```ts
await loadProjects(false);            // GET /api/projects?sessions=false → 项目 registry
const cwds = new Set([...已加载 cwd, effectiveCwd]);
await Promise.all([...cwds].map(cwd => loadSessionsForCwd(cwd, false))); // GET /api/sessions?cwd=
```

它手动重拉两份 REST 数据,覆盖三个盲区:

| 盲区 | 现状 |
|---|---|
| **项目列表不自动刷新** | `/api/projects` 只在挂载 + `refreshKey` 变化时拉,没有周期刷新 |
| **非当前项目的会话列表陈旧** | 30s 轮询只刷 `effectiveCwd`,别的项目不动 |
| **拉取失败/超时** | 报错文案就是 "click Refresh to retry" |

### 1.2 已有自动机制(按钮不需要覆盖这些)

- 挂载时 `loadProjects`(`useEffect [loadProjects, refreshKey]`);
- `refreshKey` bump(AppShell 在 session created/forked/agent_end/项目增删改/置顶时 bump);
- `session-created` 窗口事件 → 重拉当前项目会话;
- 30s `setInterval` 轮询当前项目会话;
- `lib/running-session-feed.ts`:SharedWorker + 5s 轮询 `/api/agent/running`,只推 running ids。

### 1.3 与 dsh 的本质差距

dsh 的列表新鲜度来自(`packages/session/session-persistence/src/coordinator.ts`):

- `ctx.on('session/event', (session, event) => ...)` —— 每个 committed event 落盘后 fan-out;
- `readFrom(id, fromSeq)` —— 断线/落后按 seq 读后缀补漏;
- `SessionProjectionRegistry.onChanged` —— 投影变更 feed,客户端订阅。

annovibe 缺的正是**「会话索引变化」这一信号的产生与推送**:pi 不向 annovibe 发变更通知,annovibe 只能被动读 JSONL。所以按钮是"pull 模型缺了一块 push"的产物。

---

## 2. 目标与原则

**目标**:项目列表 + 会话列表**自保持新鲜**,刷新按钮降级为"极端兜底"。

**原则**(对齐 dsh 而非照搬):

1. **单一索引真值**:annovibe 已经有两层索引(`session-projection-cache.ts` 按 `(mtimeMs,size)` 失效、`session-meta-store.ts` 内存索引、`session-list-cache.ts` 按 cwd 缓存)。继续用它们,不引入第二套数据。
2. **增量补漏**:变化时只重算受影响的项目/会话,不全量扫描。
3. **push 加速、poll 兜底**:`fs.watch` 做加速;但跨平台/网络挂载(如 `/Volumes/...`)不可靠,轮询必须保留为正确性兜底。
4. **不做 pi 侧改动**:不引入事件溯源、不引入 seq 寻址存储(那是 dsh 自研存储才有的,见 `session-architecture-upgrade-plan.md` P2-2)。

---

## 3. 设计

### 3.1 第一步:索引指纹 + 变更信号(低成本,消按钮)

#### 3.1.1 服务端「会话索引代次」

新增 `lib/session-index-watch.ts`,维护进程内:

```ts
// 每个 cwd 一个单调递增的 generation;某个 cwd 的会话目录有变化就 +1 并标记 dirty。
interface SessionIndexState {
  generationByCwd: Map<string, number>;   // cwd → 单调递增代次
  changedCwds: Set<string>;               // 本轮已变但未消费的 cwd
  lastScanAtByCwd: Map<string, number>;
}
```

代次的推进来源(三路,幂等):

1. **显式失效**(权威、精确):会话创建/fork/删除时,由 rpc-manager / session-reader 的写路径调用 `bumpSessionIndex(cwd)`。
2. **`fs.watch`(加速)**:recursive watch `~/.pi/agent/sessions/`,文件 add/change/unlink 时,把所属 cwd(从目录名反解 `--...--` 编码)标 dirty。**只做加速,不负责正确性**。
3. **轮询兜底(正确性)**:冷启动或 watch 失效时,`getCwdGeneration(cwd)` 做 `readdirSync + statSync`(只 stat,**不读文件内容**),取 `max(mtimeMs,size)` 派生代次。

> 关键:兜底扫描是 O(N) stat,但**绝不读文件头/parse JSON**。对比现在 `listSessionsByCwds` 要读每文件头 + parse,成本低一个数量级。

#### 3.1.2 接口加指纹参数

- `GET /api/sessions?cwd=X&fingerprint=1` → 返回 `{ generation, sessions? }`。带 `fingerprint` 时,若 `generation` 与客户端传的 `?generation=G` 相同,直接 `{ generation, unchanged: true }`,不返回 `sessions`。
- `GET /api/projects?fingerprint=1` → 返回 `{ generation, projects? }`,generation = 项目 registry 文件 mtime + 全体 cwd 会话代次的组合指纹。

#### 3.1.3 侧栏消费

`SessionSidebar.tsx`:

- 30s 全量轮询 → **5~15s 指纹轮询**(只 `?fingerprint=1`,O(1));
- 指纹变化才拉全量;
- 项目列表也纳入指纹轮询(补上"项目列表无自动刷新"盲区);
- 刷新按钮**保留**,但只作为 `fs.watch` 与轮询都失效时的兜底(如网络盘 watch 不可用 + 轮询被节流)。

#### 3.1.4 变更信号推送(可选,加速观感)

新增 `GET /api/session-index/events`(SSE),服务端在代次推进时广播 `{ type: "cwd-changed", cwd }` / `{ type: "project-added", cwd }`。侧栏订阅后**立即**重拉,不必等下一轮指纹轮询。

- 复用 `running-session-feed.ts` 的 SharedWorker 模式,或直接走独立 SSE。
- 事件**幂等**:带 `generation`,客户端按代次去重,重复事件不重拉。

### 3.2 第二步:结构化事件流(对齐 dsh 的 `session/event`)

在第一步的 `cwd-changed` 基础上,把信号升级为**结构化事件**,annovibe 自持事件源(不依赖 pi):

```
session-created  / session-changed(标题、消息数、mtime) / session-deleted
project-added    / project-renamed / project-hidden / project-pinned
```

- 事件由 `session-index-watch.ts` 的「显式失效」路径直接产生(那里本就知道是创建还是删除),watch 兜底只产生粗粒度的 `cwd-changed`。
- 侧栏订阅 `GET /api/session-index/events`,收到 `session-created` 直接插入列表、`session-deleted` 直接移除、`session-changed` 只更新那条——**不再拉全量**。
- 这就是 dsh `ctx.on('session/event')` 的等价物,区别只是事件源从「pi 的落盘事件」换成「annovibe 的索引层 + 显式失效 + watch」,粒度从「seq 精确」退化为「cwd 级 + 显式事件级」,但足以覆盖侧栏需求。

---

## 4. 文件级改动清单

| 文件 | 改动 | 步骤 |
|---|---|---|
| `lib/session-index-watch.ts`(新增) | 代次 store + 显式失效 + fs.watch + 兜底 stat 扫描;导出 `bumpSessionIndex(cwd)`、`getCwdGeneration(cwd)`、`subscribeIndexChanges(listener)` | 第一步 |
| `app/api/sessions/route.ts` | 支持 `?fingerprint=1&generation=G`,命中返回 `{unchanged:true}` | 第一步 |
| `app/api/projects/route.ts` | 支持 `?fingerprint=1`,返回组合指纹 | 第一步 |
| `app/api/session-index/events/route.ts`(新增) | SSE 变更事件流(第一步 cwd-changed;第二步结构化事件) | 第一步/二 |
| `components/SessionSidebar.tsx` | 30s 全量轮询 → 指纹轮询 + 订阅事件;刷新按钮降级为兜底 | 第一步 |
| `lib/rpc-manager.ts` / `lib/session-reader.ts` 写路径 | 会话创建/fork/删除处调用 `bumpSessionIndex(cwd)` | 第一步 |
| `lib/session-list-cache.ts` | 代次变化时失效对应 cwd 缓存 | 第一步 |
| `lib/running-session-feed.ts`(可选) | 复用其 SharedWorker 通道承载 session-index 事件,或保持独立 | 第一步 |

---

## 5. 关键决策与权衡

- **为什么用 `mtime/size` 派生代次而不是 hash**:stat 已足够判断"变了没有",hash 需要读内容,违背"兜底不读文件"的原则。
- **fs.watch 只是加速**:跨平台(`/Volumes/...` 可能是 APFS/网络挂载)watch 可能漏事件或不可用,所以正确性靠「显式失效 + 轮询兜底」,watch 只降低延迟。
- **generation 单调递增 + 客户端按代次去重**:幂等,重复/乱序事件不触发重复拉取。
- **冷启动代价**:进程重启后 `generationByCwd` 为空,首次指纹轮询触发一次兜底 stat 扫描,之后回到 O(1)。可接受。
- **不做 seq / 事件溯源**:那是 dsh 自研存储的产物,annovibe 受 pi JSONL 格式约束,强行引入等于另起一套存储,与"控制面板"定位冲突(见总览文档 P2-2)。

---

## 6. 验证方案

- **单元**:`session-index-watch.ts` 的 generation 派生(同 mtime/size 不变、内容变化、增删文件)、`bumpSessionIndex` 幂等。
- **接口**:`/api/sessions?cwd=X&fingerprint=1&generation=G` 在「无变化」时返回 `unchanged:true` 且不读文件头(用日志/计时验证无 head read)。
- **端到端**:
  1. 在 CLI 新建一个会话 → 侧栏不点刷新,数秒内项目/会话列表自动出现;
  2. fork/删除会话 → 侧栏自动更新;
  3. 杀掉 fs.watch(或网络盘场景)→ 轮询兜底仍能收敛;
  4. 刷新按钮在极端场景(服务端 watch 失效 + 轮询被节流)下仍可用。
- **门禁**:`tsc --noEmit` 0 错误、`npm run lint`、`node --test lib/*.test.mjs` 全绿。

---

## 7. 未覆盖项

- 消息内容级实时同步(侧栏只关心会话**列表/元数据**,不关心会话内消息——那条走现有 per-session SSE,已解决)。
- 事件溯源 + seq 寻址(长期方向,受 pi 约束,见总览文档 P2-2)。
- 多机/多进程共享索引(当前是单进程 Next.js,`globalThis` 即可;若未来多实例需外置到投影缓存文件)。
