# 会话/项目列表实时刷新设计 v3

> 基于 `session-list-live-refresh-design-v2.md` 的复审修订版。
> 关联文档：`session-architecture-upgrade-plan.md`（总览 §1.2）、`message-completion-truncation-fix-plan.md`。
> 对比对象：`/Volumes/process/tmp/agents/deepseek-harness`（dsh）。
> 日期：2026-08-18

---

## 0. v3 修订记录

v2 的方向正确（opaque revision、invalidate hint、拒绝 O(1) 与目录名反解、before/list/after 一致性、SSE 不 replay、in-flight dirty guard）。v3 在此基础上修正 6 处：

| # | v2 问题 | v3 修正 |
|---|---|---|
| 1 | metadata 目录全局 stamp 使任意 metadata 变更失效**所有** cwd revision，造成跨项目重载风暴 | metadata 是 annovibe 自持 sidecar（pi 不写），全走 `session-meta-store.ts`，改由**显式失效**覆盖；从 cwd manifest 中移除 metadata stamp |
| 2 | projectRevision 包含「所有 cwd 完整 manifest」，项目总览 probe 变成 O(全部 session 数) stat | projectRevision 降为「registry stat + sessions 根目录子目录清单（名 + 目录 stat）」，实现 O(cwds)；完整 per-cwd manifest 只用于**已加载/可见** cwd |
| 3 | manifest 用 `size/mtimeNs/ctimeNs/ino`，但 `session-projection-cache` 仍用 `(mtimeMs,size)`，ns 级变化下 revision 变而 projection 命中旧值 | projection-cache 的 file identity 升级为与 manifest 同字段，两处共用同一组 stat 字段 |
| 4 | cwd 映射「读第一条 JSONL header」未限定读法 | 明确为**有界读**（首行/~4KB，不整文件），半写时延后重试 |
| 5 | `force=1` 只提了绕过 list-cache + projection-cache | 补充：`force=1` 同时绕过 1–2s `recentProbes` 复用 |
| 6 | `SessionIndexEvent` 类型未定义 | 补充类型定义 |

v2 中「砍掉 v1 第二步结构化事件流」的判断予以确认并保留（见 §3.5、§8）。

---

## 1. 决策摘要

目标：侧栏项目列表与会话列表自保持新鲜，刷新按钮只作人工强制重同步入口。

方案：

1. **服务端索引快照 + opaque revision**：每个 cwd 和项目总览各有一个不透明 revision，由文件清单 + `stat` 元数据 + 项目 registry 派生；不用单点 `mtime/size`，也不用进程内计数器。
2. **失效提示 + 快照拉取**：显式写路径与 `fs.watch` 只发失效提示；客户端收到后重新请求 fingerprint，变化后再拉完整列表；客户端不做本地 created/changed/deleted patch。
3. **stat 轮询兜底**：轮询做 `readdir + stat`（O(N) stat，不读 JSONL 内容）；仅 revision 未变时跳过文件头读取与解析。
4. **缓存按 revision 失效**：`session-list-cache` 把 revision 纳入缓存键，不以 TTL 为唯一失效条件。
5. **SSE 不承担 replay**：SSE 只发 invalidate hint；revision 只能由 probe/list 响应确立；断线/重启/乱序后由 fingerprint 快照收敛。

---

## 2. 目标、非目标、新鲜度契约

### 2.1 目标

- CLI 新建/修改/fork/删除 session 后，侧栏在正常轮询周期内收敛，无需点刷新。
- 项目 registry 的增/改名/隐藏/置顶/排序自动反映。
- 当前项目与已加载项目的会话列表不依赖固定 30s 全量拉取。
- watch 不可用、网络挂载、Next.js 重启、SSE 断线时，仍靠 fingerprint 轮询收敛。
- 失败时保留最后一份列表并标识 stale/error，不把「点刷新」当唯一恢复路径。

### 2.2 非目标

- 不保证「内容被改写且 `size/mtime/ctime/ino` 全不变」的异常文件操作能被 stat 发现（需内容 hash/全读，另行评估）。
- 不做 session 消息的 seq 事件日志、replay、跨进程持久索引。
- 不在客户端按单事件直接维护 session tree。
- 折叠项目只需项目计数/概要新鲜，展开时再拉 session 列表。

### 2.3 新鲜度契约

「新鲜」= 在普通文件系统写入会更新 stat、或显式写路径/`fs.watch` 可见的前提下，客户端在一个轮询周期或 SSE 延迟后，得到与服务端某个稳定快照对应的列表。

revision 是**不透明 token**：客户端只做相等比较，不比较大小，不假设跨重启格式一致。

---

## 3. 设计

### 3.1 索引状态与 revision

新增 `lib/session-index-watch.ts`，用 `globalThis` 保存进程级状态（沿用项目约定，避免 dev hot reload 多实例）：

```ts
export type SessionIndexScope = "cwd" | "projects";

export interface SessionIndexEvent {
  type: "index-invalidated";
  scope: SessionIndexScope;
  cwd?: string;              // scope === "cwd" 时必填
  invalidationId: string;    // "<process-epoch>:<counter>"，仅同进程去重
  revision?: string;         // 可选：事件发生在一次 manifest reconcile 之后时附带
}

interface SessionIndexState {
  processEpoch: string;                       // 仅通知去重，非真值
  cwdRevisions: Map<string, string>;          // cwd → opaque revision（probe 结果缓存）
  projectRevision: string | null;
  cwdBySessionDir: Map<string, string>;       // session 目录名 → cwd（正向映射）
  dirtyCwds: Set<string>;
  dirtyProjectIndex: boolean;
  probeLocks: Map<string, Promise<ProbeResult>>;
  recentProbes: Map<string, { result: ProbeResult; expiresAt: number }>;
  listeners: Set<(event: SessionIndexEvent) => void>;
}
```

#### cwd manifest

对某 cwd 的 session 目录：

1. `readdir` 得到 `.jsonl` 文件名集合；
2. 对每个文件 `stat`，记录相对文件名、`size`、`mtimeNs`、`ctimeNs`、`ino`；
3. 按文件名排序；
4. 对稳定序列化的 manifest 做 hash → `cwdRevision`。

**不再包含 metadata stamp**（v3 修订 #1）：metadata 由 `session-meta-store.ts` 显式失效覆盖，见 §3.3-A。

manifest 含文件名，新增/删除不会被「最大值不变」掩盖；`mtimeNs/ctimeNs/ino` 优先于毫秒级 mtime。读取失败记录为 probe error 并置 `stale`，不把不完整目录当成稳定空列表。

**只 stat 不读内容**；用 `fs/promises` + 有界并发（16–32），不在主事件循环用 `readdirSync/statSync` 扫大量文件；同 scope 并发用 `probeLocks` 合并，复用 1–2s `recentProbes` 防多 tab 惊群。

#### project revision

`projectRevision` = hash 以下（v3 修订 #2）：

- `annovibe-projects.json` 的 `size/mtimeNs/ctimeNs/ino`；
- sessions 根目录的**子目录清单**（子目录名 + 子目录 stat）。

子目录 mtime 在「该 cwd 内新增/删除 session 文件」时变化，因此能发现：新项目、项目删除、以及**折叠项目**的 session 增删（保持 chatCount 新鲜）。

**权衡（显式接受）**：折叠项目内仅「内容修改」（新消息，不改 chatCount）导致的 `lastAccessed` 排序字段变化，不会立即反映到项目总览，直到该项目被打开或下一次完整项目重算。当前/可见项目的 lastAccessed 由其 per-cwd probe 驱动刷新（见 §3.6）。

### 3.2 cwd 映射：不反解目录名

`getSessionDirForCwd()` 的 `--...--` 编码不可逆（`/`、`\`、`:` 都替换为 `-`）。映射建立：

- 对已知 cwd，用 `getSessionDirForCwd(cwd)` 直接登记目录映射（该 helper 需从 `session-reader.ts` **导出**）；
- 发现未知 session 目录时，**有界读**其中 `.jsonl` 文件的第一条 header（首行/~4KB，v3 修订 #4）取得 `header.cwd` 后登记；
- header 缺失/解析失败 → 延到下次 debounce/reconcile 重试，不猜目录名；
- 映射只用于把 watch 事件路由到 cwd，列表本身以 session 文件 header/projection 为准。

### 3.3 三路失效来源

#### A. 显式失效

```ts
bumpSessionIndex(cwd: string, reason?: string): void
bumpSessionIndexBySessionId(sessionId: string, reason?: string): void
bumpProjectIndex(reason?: string): void
subscribeIndexChanges(listener: (event: SessionIndexEvent) => void): () => void
```

调用点：

- `/api/agent/new`：header 创建后、首次 prompt 完成后；
- `rpc-manager.ts`：fork 文件创建后；必要时把 pi 落盘通知映射为 cwd dirty；
- `/api/sessions/[id]`：rename/delete，以及 delete 对 direct children 的 `parentSession` reparent；
- `session-meta-store.ts`：metadata 增/删/改调用 `bumpSessionIndexBySessionId(sessionId)`；
- `lib/projects.ts`：`writeRegistry` 统一触发 `bumpProjectIndex()`。

**metadata 失效（v3 修订 #1）**：`bumpSessionIndexBySessionId(sessionId)` 解析 sessionId → cwd：

1. 从 projection cache 取 `SessionProjection.cwd`（该 cache 已存 cwd，可加 `findProjectionCwdById`）；
2. 命中 → `bumpSessionIndex(cwd)`；
3. 未命中（projection 冷）→ `bumpProjectIndex()` 兜底（安全，代价是项目总览重算）。

原子顺序：**先标 dirty 并删对应列表 cache，再递增进程内 invalidation counter，最后广播 hint**。bump 不做 manifest probe，不伪造 revision；显式失效只覆盖 annovibe 自己的写路径，不替代 watch/轮询。

#### B. fs.watch 加速

watch `getSessionsDir()` 与项目 registry 所在目录，debounce 200–500ms。watch 只标 dirty + 广播 hint，不在回调里读内容。复用 `lib/file-watch.ts` 的 `globalThis`/引用计数/错误清理/debounce 经验，不为其复用文件树 payload，也不为每个浏览器连接各建一个 watcher。

watcher error、目录删除、网络挂载不支持 recursive watch 时保留 dirty 并靠 stat reconcile；恢复后先做一次全 root reconcile。

#### C. stat reconcile 兜底

调度：

- 当前项目 + 已加载可见项目：10s ± 20% jitter；
- 项目总览：30s ± jitter；
- 页面 hidden→visible、SSE 重连：立即 probe；
- `index-invalidated` hint：debounce 后立即 probe。

「低成本」= 不读文件内容，不是 O(1)。agent 持续写同一 JSONL 时，watch change 事件用 trailing debounce（约 1s），create/delete 用 200–500ms。

### 3.4 API 协议

#### session fingerprint

```text
GET /api/sessions?cwd=<encoded>&fingerprint=1&revision=<opaque>
```

`{ "revision": "...", "unchanged": true }` 或 `{ "revision": "...", "unchanged": false }`。

完整列表：

```text
GET /api/sessions?cwd=<encoded>
```

`{ "revision": "...", "sessions": [...], "runningSessionIds": [...] }`。

内部把 revision 与列表作为同一快照：probe `beforeRevision` → 读 cache/生成列表 → probe `afterRevision`；`before===after` 才返回稳定结果；否则重试一次，仍不一致则返回列表 + `stale:true` + `revision:afterRevision`。

#### project fingerprint

```text
GET /api/projects?fingerprint=1&revision=<opaque>
```

同 `{ revision, unchanged }` 形状。完整项目请求 `GET /api/projects` 实时路径用 `includeSessions=true` 发现 session-only 项目；`?sessions=false` 仍可作只读 registry 内部优化，但不作发现外部新项目的最终接口。

#### 强制重同步

```text
GET /api/sessions?cwd=<encoded>&force=1
GET /api/projects?force=1
```

`force=1` 必须：跳过 `session-list-cache`、`session-projection-cache`、**以及 `recentProbes` 复用**（v3 修订 #5），重算 manifest、重读 session header 覆盖 projection；否则异常文件系统保留原 stat 时仍可能返回旧数据。该参数只用于人工诊断，不进正常轮询。

所有 fingerprint/list 响应 `Cache-Control: no-store`；第一版保持 JSON 协议，不把列表新鲜度绑到 HTTP 304 语义。

### 3.5 SSE invalidate hint

新增 `GET /api/session-index/events`，事件只表达「哪个快照可能变化」：

```json
{ "type": "index-invalidated", "scope": "cwd", "cwd": "/work/app", "invalidationId": "<epoch>:<n>" }
{ "type": "index-invalidated", "scope": "projects", "invalidationId": "<epoch>:<n>" }
```

若事件在 reconcile 之后发出可附带 `revision`，但客户端**不得**用 SSE 里的 revision 更新本地快照版本——只有 fingerprint/list 响应能确立 revision。

要求：先订阅再发初始 invalidate；`invalidationId` 仅同进程去重；不承诺 replay，SSE 重连后立即 project + 当前/已加载 cwd probe；每 30s heartbeat，abort 清理；服务端无 listener 时不主动扫所有 cwd。

第一版每页一个 `EventSource`；多 tab 成本明显后再并入 `running-session-worker.js`。

> v3 确认：不实现 v1 的「结构化 `session-created/changed/deleted` 事件 + 客户端增量 patch」——那需要完整事件语义/顺序/replay/事务，当前没有稳定事件日志，直接 patch 会把文件系统竞态转移到另一套易漂移状态。

### 3.6 SessionSidebar 消费逻辑

- 初次加载用 `includeSessions=true` 完整项目快照；
- 维护 `projectRevisionRef`、`cwdRevisionRef`；
- project probe 变化 → 完整刷新 projects，再只为当前/已加载未折叠项目刷新 session；
- cwd probe 变化 → 只刷新该 cwd；未加载/折叠项目展开时按当前 revision 加载；**当前项目**的 probe 变化同时更新其项目级 chatCount/lastAccessed（本地派生，避免整表重算）；
- SSE 只触发 probe，不直接改 `projects`/`sessionsByCwd`；
- 轮询保留，SSE 只降延迟；
- 手动刷新走 `force=1`，跳过列表 cache 强制重建。

**in-flight 防竞态**（每 cwd）：

```ts
interface ClientCwdState {
  revision: string | null;
  requestedRevision: string | null;
  dirtyWhileLoading: boolean;
  loadPromise?: Promise<void>;
}
```

请求完成比较响应 revision 与请求期间观察到的 revision；不同或 `dirtyWhileLoading` 则立即再 probe/full load，旧响应不覆盖新状态。项目列表同理。

错误处理：失败保留旧数据、标 stale、退避重试；错误文案不再要求点 Refresh。

### 3.7 cache 约束

`lib/session-list-cache.ts`：

```ts
interface SessionListCacheEntry {
  revision: string;
  sessions: SessionInfo[];
  cachedAt: number;
}
```

`getCachedSessionList(cwd, revision)` 仅 revision 相等命中；`setCachedSessionList` 写入 probe 得到的 revision；`bumpSessionIndex(cwd)`/delete/watch dirty 时删对应 cache。

**`session-projection-cache.ts`（v3 修订 #3）**：file identity 从 `(mtimeMs, size)` 升级为 `(size, mtimeNs, ctimeNs, ino)`，与 manifest 共用同一组 stat 字段，避免 ns 级变化下 revision 变而 projection 命中旧值。它仍是单 session 的 listing projection，不替代 cwd manifest，也不作项目总览 revision。

---

## 4. 文件级改动清单

| 文件 | 改动 | 阶段 |
|---|---|---|
| `lib/session-index-watch.ts`（新增） | cwd/project manifest、opaque revision、explicit invalidation、watch、dirty reconcile、SSE subscribers、`SessionIndexEvent` 类型 | 第一步 |
| `lib/session-list-cache.ts` | entry 加 revision；revision 不一致不命中 | 第一步 |
| `lib/session-projection-cache.ts` | file identity 升级为 `size/mtimeNs/ctimeNs/ino`；新增 `findProjectionCwdById` | 第一步 |
| `lib/session-reader.ts` | 导出 `getSessionDirForCwd`；列表读取支持 bypass projection（`force=1` 用） | 第一步 |
| `app/api/sessions/route.ts` | fingerprint 参数；返回 revision；before/list/after；`force=1` cache-bypass | 第一步 |
| `app/api/projects/route.ts` | project fingerprint；实时完整读取默认含 sessions；返回 project revision；`force=1` cache-bypass | 第一步 |
| `app/api/session-index/events/route.ts`（新增） | invalidate hint SSE、初始事件、heartbeat、cleanup | 第一步 |
| `components/SessionSidebar.tsx` | project/cwd probe、SSE 订阅、loaded cwd refresh、in-flight dirty guard、退避重试 | 第一步 |
| `app/api/agent/new/route.ts` | header/首次 prompt 后显式失效 | 第一步 |
| `lib/rpc-manager.ts` | fork 后显式失效；pi 落盘事件映射 cwd dirty | 第一步 |
| `app/api/sessions/[id]/route.ts` | rename/delete/reparent 后显式失效 | 第一步 |
| `lib/session-meta-store.ts` | 写/删路径调 `bumpSessionIndexBySessionId` | 第一步 |
| `lib/projects.ts` | `writeRegistry` 统一 `bumpProjectIndex()` | 第一步 |
| `lib/file-watch.ts` | 按需抽取 watcher 生命周期/错误处理；不直接复用文件树 payload | 可选 |
| `public/running-session-worker.js` | 第一版不改；多 tab 成本确认后再复用 SharedWorker | 后续 |

---

## 5. 关键权衡

- **为什么不用纯 generation**：进程内单调计数适合通知去重，不是跨重启/跨进程/跨外部写入的真值。文件 manifest 派生 opaque revision 后，重启只是重算同一文件状态，不把「generation 恰好相等」误判为 unchanged；processEpoch 仅用于事件去重。
- **为什么不承诺 O(1)**：发现外部 CLI 变化必然要探测。只 stat 不读内容已是相对便宜的 O(N) 探测；真正省掉的是 O(N) 文件头读取 + JSON 解析 + 完整列表构造。
- **为什么 SSE 不直接 patch UI**：同一变化可能触发多 watch 事件、半写 JSONL、删除连带 reparent、排序/隐藏整体变化。事件作 invalidation hint 可幂等，直接 patch 需要完整事件语义/顺序/replay/事务，当前没有。
- **项目总览 vs 已加载 cwd 的成本分离（v3 修订 #2）**：项目总览只做「registry + 根目录子目录清单」，O(cwds)；完整 per-cwd manifest 只用于已加载/可见 cwd，O(该 cwd session 数)。代价是折叠项目的内容级 recency（lastAccessed）滞后，chatCount（增删）仍新鲜。
- **metadata 靠显式失效而非 stat（v3 修订 #1）**：metadata 是 annovibe 自持 sidecar，写路径唯一，显式失效零盲区且零 stat 成本；若未来有非 annovibe 写 metadata，再加 per-cwd stamp。

---

## 6. 异常与一致性处理

| 场景 | 服务端 | 客户端 |
|---|---|---|
| JSONL 正在写 | before/after 不同或 head parse 失败 → stale/重试 | 保留旧列表，延迟重试，不用空列表覆盖 |
| watch 漏事件 | stat probe 发现 manifest 变化 | full load |
| watch 初始化失败 | 记录错误，保持 dirty/reconcile | 继续轮询，不把 SSE 断开当数据不变 |
| SSE 断线/丢事件 | 不 replay | 重连后立即 fingerprint probe |
| Next.js 重启 | 内存 map 丢，首次 probe 重建 manifest | revision 不等则重拉 |
| 网络盘 stat 延迟/不稳 | probe 失败返回错误/stale，不生成「空目录」revision | 保留旧数据退避重试 |
| session delete + child reparent | 显式标 dirty，watch 也标 | full load 后重建 tree/sort |
| 多 tab 同时改 | 各 tab 经 revision 收敛 | 不依赖本地事件顺序；失败可重试 |
| 高频 agent 写 | debounce + in-flight dirty guard 合并 | 请求结束仍 dirty 则再刷 |

---

## 7. 验证方案

### 7.1 单元测试（`lib/session-index-watch.test.mjs`）

1. manifest 对文件新增/删除/改名敏感；
2. `size/mtimeNs/ctimeNs/ino` 变化改变 revision；
3. 同一 manifest 顺序不同产生同一 revision；
4. 未知 session 目录不能由目录名猜 cwd，能由完整 header 建立映射（有界读）；
5. 显式 bump 标 dirty、删 cache、只广播一次 debounce 事件；
6. `bumpSessionIndexBySessionId`：projection 命中走 cwd bump，冷则走 project bump；
7. watcher error 后 probe 仍收敛；
8. 同 scope 并发 probe single-flight；
9. project revision 覆盖 registry + sessions 根子目录清单，不包含完整 cwd manifest；
10. before/list/after 不一致时最多重试一次并返回 stale。

`lib/session-list-cache` 扩展：revision 相同命中、不同不命中、bump 后旧 cache 不可见、多 cwd 互不影响。

### 7.2 API 测试

- fingerprint 首次返回 revision；相同返回 `unchanged:true` 且不调 session head parser；变化返回 `unchanged:false`；
- `force=1` 跳过 list-cache、projection-cache 与 recentProbes，能强制重读；
- 完整列表 revision 与列表同快照；
- `/api/projects` 发现未注册 cwd 的 session-derived project；
- 所有响应 `Cache-Control: no-store`。

### 7.3 端到端

1. CLI 新建 session，侧栏不点刷新，项目与会话在周期内出现；
2. 非当前项目 CLI 新建 session，项目计数更新，展开后 session 出现；
3. fork/rename/delete session，父子 tree 与排序自动更新；
4. 改 project name/hidden/pinned/order，多 tab 最终一致；
5. 模拟 watch 不可用，stat 轮询仍收敛；
6. SSE 断线后变更，重连 probe 补回；
7. 写入过程中轮询，UI 不把旧列表换成空/半截列表；
8. 多 tab 并行写入，不出现旧响应覆盖新列表；
9. 手动刷新仍能强制刷新所有已加载 cwd。

### 7.4 门禁与观测

- `tsc --noEmit`、`npm run lint`、`node --test lib/*.test.mjs` 全绿；
- 记录 probe 次数、manifest stat 耗时、full list 次数、stale/retry、SSE 重连次数；
- 在真实 `/Volumes/...` 网络/挂载场景验证 watch 失败与 stat 延迟，不以本机 APFS 代替。

---

## 8. 后续方向

仅在第一阶段 revision + snapshot + invalidate hint 稳定后评估：

- 持久化 session index projection，减少冷启动目录 stat；
- session index SSE 与 running-session SharedWorker 合并；
- 若 pi 或 annovibe 自己提供可持久化 seq 事件源，再考虑结构化事件与按 seq 补漏；
- 多进程/多实例时，把 manifest/revision/subscriber 从 `globalThis` 迁到共享投影或外部协调器。

在此之前不实现 v1 第二步，避免并行维护文件事实与客户端事实两套真值。
