# 会话/项目列表实时刷新设计 v2

> 基于 `docs/session-list-live-refresh-design.md` 的审查修订版。
> 关联文档：`session-architecture-upgrade-plan.md`（总览 §1.2 消息推送）、
> `message-completion-truncation-fix-plan.md`（同类双源竞态）。
> 对比对象：`/Volumes/process/tmp/agents/deepseek-harness`（dsh）。
> 日期：2026-08-18

---

## 0. 决策摘要

目标仍然是让侧栏项目列表和会话列表自保持新鲜，刷新按钮只作为人工强制重同步入口。

v2 采用一套更窄、更可验证的第一阶段方案：

1. **服务端索引快照 + opaque revision**：每个 cwd 和项目总览都有一个不透明的 revision。revision 由文件清单、文件 stat 元数据、项目 registry 元数据等派生，不能只用单个 `mtime/size` 或进程内计数器。
2. **失效提示 + 快照拉取**：显式写路径和 `fs.watch` 只负责发出失效提示。客户端收到提示后重新请求 fingerprint，变化后再拉完整列表；客户端不直接对本地数组做 created/changed/deleted 的局部 patch。
3. **stat 轮询兜底**：轮询的正确性依赖 `readdir + stat`，这是 O(N) 的目录扫描，但不读取 JSONL 内容。只有 fingerprint 未变化时才避免读取文件头和解析 session。
4. **缓存按 revision 失效**：`session-list-cache` 必须把 revision 纳入缓存键，不能继续以固定 TTL 作为唯一失效条件。
5. **SSE 不承担 replay**：SSE 是低延迟加速通道，不是持久事件日志。事件只携带失效序号；revision 只能由 probe/list 响应确立。断线、进程重启、事件乱序后，客户端通过 fingerprint 快照收敛。

v1 中的“第二步结构化事件流”暂不作为本次实施目标。除非将来有稳定的事件日志或明确的写路径语义，否则让客户端直接应用结构化事件会把文件系统竞态转移到另一套容易漂移的状态上。

---

## 1. 对 v1 的审查结论

### 1.1 必须修正的问题

| v1 设计 | 审查结论 | v2 修正 |
|---|---|---|
| 指纹轮询为 O(1) | 不成立。若要发现外部 CLI 写入，服务端至少要扫描目录并 stat 文件；只有命中内存 revision 时才是 O(1) 返回。 | 明确区分“无内容读取”和“O(1)”。轮询成本是 O(N) stat，避免 O(N) 文件头读取和 JSON 解析。 |
| `max(mtimeMs, size)` 派生代次 | 不安全。增删非最大文件可能不改变 max；同一目录也可能出现相同的 max 值。 | 使用排序后的文件名 + `size/mtimeNs/ctimeNs/ino` manifest，再对 manifest 做 hash，revision 为 opaque 字符串。 |
| 从 `--...--` 目录名反解 cwd | 不可行。当前编码把 `/`、`\`、`:` 都替换成 `-`，存在碰撞且不可逆。 | 维护“session 目录 → cwd”映射；未知目录只在发现新文件时读取 JSONL 第一条完整 header，不能依赖目录名反解。 |
| 进程内 generation 作为真值 | 进程重启后会重置；多个进程也各自独立；外部写入仍需要探测才能推进。 | revision 以文件系统快照为真值，进程内 generation 只用于减少重复通知，不能单独用于判断新鲜度。 |
| session cache 只按 TTL | fingerprint 命中后仍可能返回旧的 `session-list-cache`。 | cache entry 保存 `revision`，读取时必须要求 revision 相等；显式失效同时删除对应 cwd cache。 |
| `sessions=false` 的项目接口可发现新项目 | 当前该模式只读项目 registry，不包含仅由外部 CLI session 引入的 cwd。 | 初次/项目变化后的完整项目读取使用 `includeSessions=true`；fingerprint 只负责判断需要不需要做这次完整读取。 |
| SSE 事件直接插入/删除列表 | 文件变更可能是半写 JSONL、批量写入、重命名或多事件合并；局部 patch 容易漏父子关系和排序变化。 | SSE 只发送 invalidate hint；服务端快照是唯一返回给 UI 的列表真值。 |
| “写路径调用 bump”覆盖全部变化 | 仍遗漏外部 CLI、pi 内部落盘、session metadata、项目 registry、删除时对子 session 的 reparent 写入。 | 显式失效、watch、stat reconcile 三路并存，并分别覆盖 session 文件、metadata 和 project registry。 |
| fingerprint 前后不定义一致性 | 扫描期间文件可能继续增长，revision 和返回列表可能不匹配。 | 服务端采用 before/list/after 检查；不一致时重试一次，仍不一致则返回 `stale:true`，客户端立即重试而不是缓存该结果为稳定快照。 |

### 1.2 仍然成立的判断

- 不引入 pi 侧事件溯源、seq 寻址或第二套 session 存储。
- `fs.watch` 只能降低延迟，不能作为正确性来源。
- 项目列表和 session 列表应共享同一套索引失效机制，但它们的 revision 范围不同。
- 消息内容级实时同步继续走现有 per-session SSE；本设计只负责列表元数据。

---

## 2. 目标、非目标和新鲜度定义

### 2.1 目标

- CLI 新建、修改、fork、删除 session 后，侧栏无需点击刷新即可在正常轮询周期内收敛。
- 项目 registry 的新增、改名、隐藏、置顶、排序变化能自动反映。
- 当前项目和已加载项目的会话列表不依赖固定 30 秒全量拉取。
- watch 不可用、网络挂载、Next.js 重启或 SSE 断线时，列表仍能依靠 fingerprint 轮询收敛。
- 失败时保留最后一份可用列表，并标识 stale/error；不把“点击刷新”作为唯一恢复路径。

### 2.2 非目标

- 不保证恶意或异常文件系统操作（内容被改写且 `mtime/ctime/size/ino` 全部保持不变）可以仅靠 stat 被发现。若需要该级别保证，必须增加内容 hash 或完整读取，另行评估成本。
- 不做 session 消息的 seq 事件日志、事件 replay 或跨进程共享持久索引。
- 不在客户端根据单个事件直接维护完整 session tree。
- 不要求折叠项目也立即加载其全部 session；折叠项目只需保持项目计数/概要新鲜，展开时再拉 session 列表。

### 2.3 新鲜度契约

“新鲜”定义为：在普通文件系统写入会更新 stat 元数据，或显式写路径/`fs.watch` 可见的前提下，客户端在一个轮询周期或 SSE 延迟后得到与服务端某个稳定快照对应的列表。

revision 是不透明 token，客户端只做相等比较，不能比较大小，也不能假设跨服务端重启保持同一格式。

---

## 3. 设计

### 3.1 索引状态和 revision

新增 `lib/session-index-watch.ts`，沿用项目中 `globalThis` 保存进程级状态的约定，避免 Next.js dev hot reload 产生多个 registry。建议状态如下：

```ts
interface SessionIndexState {
  // 只作为同一进程内的通知去重和 debounce 辅助，不是真值。
  processEpoch: string;
  cwdRevisions: Map<string, string>;
  projectRevision: string | null;
  cwdBySessionDir: Map<string, string>;
  dirtyCwds: Set<string>;
  dirtyProjectIndex: boolean;
  probeLocks: Map<string, Promise<ProbeResult>>;
  recentProbes: Map<string, { result: ProbeResult; expiresAt: number }>;
  listeners: Set<(event: SessionIndexEvent) => void>;
}
```

#### cwd manifest

对一个 cwd 对应的 session 目录执行：

1. `readdir` 得到 `.jsonl` 文件名集合；
2. 对每个文件 `stat`，记录相对文件名、`size`、`mtimeNs`、`ctimeNs`、`ino`；
3. 加入 session metadata stamp。第一版可使用 metadata 目录的 `mtimeNs/ctimeNs/ino` 作为粗粒度 stamp，使任意 metadata 原子替换都让各 cwd revision 失效；后续再优化为只加入该 cwd session id 对应的 metadata 文件；
4. 按文件名排序；
5. 对稳定序列化后的 manifest 做 hash，得到 `cwdRevision`。

manifest 包含文件名，因而新增/删除文件不会被“最大值不变”掩盖。`mtimeNs/ctimeNs/ino` 优先于只使用毫秒级 mtime。读取失败的文件要记录为 probe error，并让本次结果保持 `stale`，不能把不完整目录当成稳定的空列表。

这一步只读取目录项和 stat，不读取 session 文件内容。revision 未变化时，列表接口可复用 `session-projection-cache` 和 `session-list-cache`，跳过每个 JSONL 的 head read。probe 必须使用 `fs/promises` 和有界并发（建议 16-32），不能在 Next.js 主事件循环上用 `readdirSync/statSync` 扫描大量文件；同一 scope 的并发 probe 通过 `probeLocks` 合并，并可复用 1-2 秒的最近结果，避免多 tab 同时轮询造成惊群。

#### project revision

`projectRevision` 至少覆盖：

- `annovibe-projects.json` 的 `size/mtimeNs/ctimeNs/ino`；
- sessions 根目录下 cwd session 子目录的名称和 stat；
- 已知 cwd 的 `cwdRevision` 集合；
- session metadata 目录的 revision（metadata 变化会影响 `sessionKind/createdBy` 等列表字段）。

项目 fingerprint 只需判断“项目总览是否可能变化”。一旦变化，完整项目接口用 `includeSessions=true` 重新计算项目集合，解决外部 CLI 在未注册 cwd 下新建 session 的发现问题。

### 3.2 cwd 映射：不反解目录名

当前 `getSessionDirForCwd()` 的安全目录名是不可逆编码，不能从 `--...--` 目录名恢复 cwd。watcher 使用以下方式建立映射：

- 对已知项目 cwd，直接通过与 `getSessionDirForCwd(cwd)` 相同的函数登记目录映射；
- 初次扫描或发现未知 session 目录时，先列出其中的 `.jsonl` 文件；
- 对新增/未知文件最多读取第一条完整 JSONL header，取得 `header.cwd`，然后登记目录映射；
- header 不完整或 JSON 解析失败时，延迟到下一次 debounce/reconcile 重试，不把目录名猜成 cwd；
- 映射只用于把 watch 事件路由到 cwd，列表本身仍以 session 文件 header/projection 为准。

这样既避免全量读取内容，也避免目录名碰撞导致事件发到错误项目。

### 3.3 三路失效来源

#### A. 显式失效

新增最小 API：

```ts
bumpSessionIndex(cwd: string, reason?: string): void
bumpProjectIndex(reason?: string): void
subscribeIndexChanges(listener: (event: SessionIndexEvent) => void): () => void
```

调用点必须覆盖：

- `/api/agent/new`：新 session header 创建后、首次 prompt 完成后；
- `rpc-manager.ts`：fork 文件创建后；必要时在 pi 的 message/session-info 落盘通知后标记该 cwd dirty；
- `/api/sessions/[id]`：rename、delete，以及 delete 时对 direct children 的 parentSession reparent；
- `session-meta-store.ts` 的 metadata 新增、更新、删除路径：由调用方传入 cwd，或提供显式的 `bumpSessionIndexBySessionId()`；
- `lib/projects.ts`：所有 registry 写入统一调用 `bumpProjectIndex()`，包括 upsert、rename、hidden、pinned、reorder、remove。

显式失效的原子顺序是：**先标 dirty 并删除对应列表 cache，再递增进程内 invalidation counter，最后广播 hint**。bump 时尚未执行文件 manifest probe，因此不能伪造“新 revision”。显式失效只能保证 annovibe 自己知道的写路径；它不能替代 watch 和轮询。

#### B. fs.watch 加速

watch `getSessionsDir()` 和项目 registry 所在目录，使用 debounce（建议 200-500ms）合并批量事件。watch event 只把对应 cwd/project 标记 dirty 并广播 invalidate hint，不在回调中读取所有 session 内容。

仓库已有 `lib/file-watch.ts`。实现时应复用其 `globalThis`、引用计数、错误清理和 debounce 经验；不要把文件树 payload 逻辑直接复用到 session index，也不要为每个浏览器连接各自创建一个 sessions watcher。

watcher error、目录删除、网络挂载不支持 recursive watch 时，保留 dirty 状态并依赖 stat reconcile。watcher 恢复后先做一次全 root reconcile。

#### C. stat reconcile 兜底

服务端提供 `probeCwdRevision(cwd)` 和 `probeProjectRevision()`。建议调度：

- 当前项目和已加载且可见的项目：10 秒左右，带 ±20% jitter；
- 项目总览（可能扫描全部 cwd manifest）：30 秒左右；
- 页面从 hidden 恢复 visible、SSE 重连：立即 probe；
- `index-invalidated` hint：debounce 后立即 probe。

这里的“低成本”是“不读文件内容”，不是 O(1)。目录内有 N 个 session 文件时，probe 是 O(N) stat。服务端只在 revision 发生变化后执行 `listSessionsByCwds` 的 head/projection 读取。若 agent 正持续写同一 JSONL，watch 对 change 事件采用 trailing debounce（建议约 1 秒），create/delete 可使用更短的 200-500ms debounce，避免按 token 刷新侧栏。

### 3.4 API 协议

#### session fingerprint

```text
GET /api/sessions?cwd=<encoded>&fingerprint=1&revision=<opaque>
```

返回：

```json
{ "revision": "...", "unchanged": true }
```

或 revision 变化/首次请求时：

```json
{ "revision": "...", "unchanged": false }
```

完整列表请求仍为：

```text
GET /api/sessions?cwd=<encoded>
```

返回：

```json
{
  "revision": "...",
  "sessions": [],
  "runningSessionIds": []
}
```

完整列表接口内部要把 `revision` 和列表作为同一快照返回。建议流程是：

1. probe 得到 `beforeRevision`；
2. 读取 cache 或生成列表；
3. 再 probe 得到 `afterRevision`；
4. `beforeRevision === afterRevision` 才返回稳定结果；
5. 不一致时最多重试一次；仍不一致则返回列表但加 `stale: true` 和 `revision: afterRevision`，客户端短延迟重试。

#### project fingerprint

```text
GET /api/projects?fingerprint=1&revision=<opaque>
```

返回同样的 `{ revision, unchanged }` 形状。

完整项目请求：

```text
GET /api/projects
```

实时刷新使用 `includeSessions=true` 的完整结果。`?sessions=false` 可以继续作为只读 registry 的内部优化，但不能作为发现外部新项目的最终接口。

手动强制重同步使用：

```text
GET /api/sessions?cwd=<encoded>&force=1
GET /api/projects?force=1
```

`force=1` 必须跳过 `session-list-cache` 和 `session-projection-cache`，重新计算 manifest，并对目标范围重新读取 session header 后覆盖 projection；否则在异常文件系统保留原 stat 的情况下，所谓“手动兜底”仍可能返回旧数据。该参数只用于人工操作和诊断，不进入正常轮询路径。

所有 fingerprint/list 响应使用 `Cache-Control: no-store`。若使用 HTTP 304，必须同时保证客户端仍能取得对应的 running ids；第一版建议保持 JSON 协议，避免把列表 freshness 和 running status 绑在 HTTP 缓存语义上。

### 3.5 SSE invalidate hint

新增 `GET /api/session-index/events`，事件只表达“哪个快照可能变化”：

```json
{
  "type": "index-invalidated",
  "scope": "cwd",
  "cwd": "/work/app",
  "invalidationId": "<process-epoch>:<counter>"
}
```

项目事件：

```json
{
  "type": "index-invalidated",
  "scope": "projects",
  "invalidationId": "<process-epoch>:<counter>"
}
```

若事件是在一次 manifest reconcile 之后发出，可以附带当时已知的 `revision`，但客户端**不得**用 SSE 中的 revision 更新本地快照版本；只有 fingerprint/list 响应可以确立 revision。

要求：

- 订阅必须先建立，再发送初始 invalidate，避免初始 probe 与订阅之间丢事件；
- `invalidationId` 只用于同一进程生命周期内去重；客户端不比较大小，也不依赖事件顺序；
- 不承诺 replay。SSE 重连成功后立即执行项目 fingerprint probe，并对当前/已加载 cwd 执行 probe；
- 每 30 秒发送 heartbeat；abort 时清理 listener 和 timer；
- 服务端没有 listener 时不需要持续扫描所有 cwd，扫描由 API probe 或显式失效触发。

第一版可以每个页面一个 `EventSource`。若实测多 tab 连接成本明显，再将该通道并入现有 `running-session-worker.js` 的 SharedWorker，而不是一开始同时引入两套浏览器传输抽象。

### 3.6 SessionSidebar 消费逻辑

`SessionSidebar.tsx` 需要从“定时直接拉列表”调整为“probe → 变化才 full load”：

- 初次加载项目时请求完整项目快照，使用 `includeSessions=true` 发现 session-only 项目；
- 维护 `projectRevisionRef` 和 `cwdRevisionRef`；
- 项目 probe 变化：完整刷新 projects，然后只为当前项目/已加载且未折叠项目刷新 session；
- cwd probe 变化：只刷新该 cwd；未加载或折叠项目不拉 session，展开时按当前 revision 加载；
- SSE 只触发 probe，不直接修改 `projects`/`sessionsByCwd`；
- 轮询仍保留，SSE 只是降低延迟；
- 手动刷新按钮调用 `force=1`，跳过列表 cache 并强制重建目标项目及所有已加载 cwd，保留为诊断和极端兜底。

必须补充 in-flight 防竞态状态。当前 `loadSessionsForCwd` 会合并同 cwd 的请求；若新事件在请求进行中到达，旧请求完成后可能把新事件“消费掉”。每个 cwd 至少需要：

```ts
interface ClientCwdState {
  revision: string | null;
  requestedRevision: string | null;
  dirtyWhileLoading: boolean;
  loadPromise?: Promise<void>;
}
```

请求完成后比较响应 revision 与请求期间观察到的 revision；若不同或 `dirtyWhileLoading` 为 true，立即再 probe/full load。旧响应不能覆盖更新 revision 的状态。项目列表同理。

错误处理：请求失败时保留旧数据，将该 cwd 标为 stale，采用退避重试；错误文案不再要求用户点击 Refresh 才能恢复。

### 3.7 cache 约束

修改 `lib/session-list-cache.ts`：

```ts
interface SessionListCacheEntry {
  revision: string;
  sessions: SessionInfo[];
  cachedAt: number;
}
```

`getCachedSessionList(cwd, revision)` 只有在 revision 相等时命中。`setCachedSessionList` 必须写入 probe 得到的 revision。`bumpSessionIndex(cwd)`、delete、watch dirty 时删除对应 cache；不要以“收到 SSE 就把 cache 标记成新鲜”，因为事件只代表可能变化。

`session-projection-cache.ts` 仍然是单 session 的 listing projection，不能代替 cwd manifest，也不能作为项目总览 revision。两者职责分别是：manifest 判断是否需要重新列，projection 减少重新列时的 head read。

---

## 4. 文件级改动清单

| 文件 | 改动 | 阶段 |
|---|---|---|
| `lib/session-index-watch.ts`（新增） | cwd/project manifest、opaque revision、explicit invalidation、watch、dirty reconcile、SSE subscribers | 第一步 |
| `lib/session-list-cache.ts` | cache entry 加 revision；revision 不一致不命中 | 第一步 |
| `lib/session-reader.ts` | 导出统一的 cwd→sessionDir helper；列表读取支持 bypass projection，供 `force=1` 使用 | 第一步 |
| `app/api/sessions/route.ts` | fingerprint 参数；完整结果返回 revision；快照 before/list/after 一致性检查；`force=1` cache-bypass | 第一步 |
| `app/api/projects/route.ts` | project fingerprint；实时完整读取默认包含 sessions；返回 project revision；`force=1` cache-bypass | 第一步 |
| `app/api/session-index/events/route.ts`（新增） | invalidate hint SSE、初始事件、heartbeat、cleanup | 第一步 |
| `components/SessionSidebar.tsx` | project/cwd probe；SSE 订阅；loaded cwd refresh；in-flight dirty guard；退避重试 | 第一步 |
| `app/api/agent/new/route.ts` | header/session 创建和首次 prompt 后显式失效；移除只依赖 cache invalidate 的假设 | 第一步 |
| `lib/rpc-manager.ts` | fork 后显式失效；必要时将 pi 落盘事件映射为 cwd dirty | 第一步 |
| `app/api/sessions/[id]/route.ts` | rename/delete/reparent 后显式失效；metadata 更新同步失效 | 第一步 |
| `lib/session-meta-store.ts` | 让 metadata 写/删路径可通知对应 cwd，或提供 sessionId → cwd 的失效 helper | 第一步 |
| `lib/projects.ts` | `writeRegistry` 统一触发 project index bump；避免各 route 遗漏 | 第一步 |
| `lib/file-watch.ts` | 若需要，抽取共享 watcher 生命周期/错误处理；不直接复用文件树 payload | 可选 |
| `public/running-session-worker.js` | 第一版不改；多 tab 连接成本确认后再复用其 SharedWorker | 后续 |

---

## 5. 关键权衡

### 5.1 为什么不用纯 generation

单调 generation 适合进程内通知去重，但不是跨重启、跨进程、跨外部写入的真值。用文件 manifest 派生 opaque revision 后，服务端重启只会重新计算同一份文件状态，不会把“generation 恰好相等”误判成 unchanged。进程 epoch 仍可保留，用于事件去重，但不能代替 revision。

### 5.2 为什么不承诺 O(1) fingerprint

发现外部 CLI 的变化必然需要某种探测。只 stat 而不读 JSONL 是相对便宜的 O(N) 探测；真正减少的是 O(N) 文件头读取、JSON 解析和完整列表构造。除非另建持久化索引或使用 OS 原生可靠变更日志，否则不存在同时满足“任意外部变化、O(1)、不读内容”的方案。

### 5.3 为什么 SSE 不直接 patch UI

同一个文件变化可能触发多个 watch event；pi 的写入可能暂时留下不完整 JSONL；删除操作还可能改写子 session 的 parentSession；项目排序和隐藏状态也可能整体变化。事件作为 invalidation hint 可以幂等，直接 patch 则需要另一套完整的事件语义、顺序、replay 和事务保证。当前 annovibe 没有这些条件，回到快照拉取更稳妥。

### 5.4 项目列表的范围

项目总览同时受 registry 和 session-derived project 影响。因此 fingerprint 只做廉价变化检测，变化后必须允许完整项目读取扫描 session headers。若未来 session 数量很大，再把“发现 cwd”独立持久化为 project projection；不能通过把 `sessions=false` 永久当成真值来隐藏外部项目。

---

## 6. 异常和一致性处理

| 场景 | 服务端行为 | 客户端行为 |
|---|---|---|
| JSONL 正在写入 | before/after revision 不同或 head parse 失败，返回 stale/重试 | 保留旧列表，延迟后重试，不显示空列表覆盖旧数据 |
| watch 漏事件 | stat probe 发现 manifest 变化 | full load |
| watch 初始化失败 | 记录错误，保持 dirty/reconcile | 继续轮询，不把 SSE 断开当作数据不变 |
| SSE 断线/事件丢失 | 不负责 replay | 重连后立即 fingerprint probe |
| Next.js 重启 | 内存 map 丢失，首次 probe 重建 manifest | opaque revision 不相等时重新拉列表 |
| 网络盘 stat 延迟/不稳定 | probe 失败返回错误或 stale，不生成“空目录” revision | 保留旧数据并退避重试 |
| session delete + child reparent | 显式标记 cwd dirty，watch 也会标记 | full load 后重新构建 tree/sort |
| 多 tab 同时修改 | 每个 tab 都通过 revision 收敛 | 不依赖本地事件顺序；失败请求可重试 |
| 高频 agent 写入 | debounce + in-flight dirty guard 合并刷新 | 一次请求结束后若仍 dirty，再做一次刷新 |

---

## 7. 验证方案

### 7.1 单元测试

新增 `lib/session-index-watch.test.mjs` 或等价测试，覆盖：

1. manifest 对文件新增、删除、文件名变化敏感；
2. `size/mtimeNs/ctimeNs/ino` 变化会改变 revision；
3. session metadata stamp 变化会使受影响列表失效；
4. 同一 manifest 顺序不同仍产生同一 revision；
5. 未知 session 目录不能通过目录名猜 cwd，能通过完整 header 建立映射；
6. 显式 bump 会标记 dirty、失效对应 cache、只广播一次 debounce 事件；
7. watcher error 后仍能通过 probe 收敛；
8. 同一 scope 的并发 probe 被 single-flight 合并，不重复扫描；
9. project revision 覆盖 registry、session root、cwd revision、metadata 变化；
10. 快照 before/list/after 不一致时最多重试一次并正确返回 stale。

扩展 `lib/session-list-cache` 测试：

- revision 相同命中；
- revision 不同不命中；
- bump 后旧 cache 不可见；
- 多 cwd 失效互不影响。

### 7.2 API 测试

- fingerprint 首次请求返回 revision；
- 相同 revision 返回 `unchanged:true` 且不调用 session head parser；
- `force=1` 跳过列表 cache 和旧 projection，能强制重读目标范围；
- revision 变化返回 `unchanged:false`；
- 完整列表的 revision 与列表同一稳定快照对应；
- `/api/projects` 能发现未注册 cwd 的 session-derived project；
- 所有响应带 `Cache-Control: no-store`。

### 7.3 端到端

1. 在 CLI 新建一个 session，侧栏不点击刷新，项目和 session 在正常周期内出现；
2. 在非当前项目 CLI 新建 session，项目计数更新，展开项目后 session 出现；
3. fork、rename、delete session，父子 tree 和排序自动更新；
4. 修改 project name、hidden、pinned、order，所有已打开 tab 最终一致；
5. 模拟 watch 不可用/关闭，stat polling 仍能收敛；
6. 在 SSE 断线后产生变更，重连 probe 能补回；
7. 在 session 写入过程中轮询，UI 不会把旧列表替换成空列表或半截列表；
8. 多 tab、多个并行 agent 持续写入时，不出现旧响应覆盖新列表；
9. 手动刷新仍能强制刷新所有已加载 cwd，作为最终诊断入口。

### 7.4 门禁和观测

- `node_modules/.bin/tsc --noEmit` 通过；
- `npm run lint` 通过；
- `node --test lib/*.test.mjs` 全绿；
- 记录 probe 次数、manifest O(N) stat 耗时、full list 次数、stale/retry 次数、SSE 重连次数；
- 在真实 `/Volumes/...` 网络/挂载场景验证 watch 失败和 stat 延迟，不以本机 APFS 结果代替跨挂载验证。

---

## 8. 后续方向

只有在第一阶段的 revision + snapshot + invalidate hint 稳定后，才评估：

- 把 session index projection 持久化，减少冷启动的目录 stat；
- 将 session index SSE 与 running-session SharedWorker 合并，降低多 tab 连接数；
- 若 pi 或 annovibe 自己提供可持久化的 seq 事件源，再考虑结构化 `session-created/changed/deleted` 事件和按 seq 补漏；
- 多进程/多实例部署时，把 manifest/revision/subscriber 从 `globalThis` 迁移到共享投影或外部协调器。

在这些条件具备前，不直接实现 v1 的第二步“客户端收到结构化事件后增量 patch 列表”，避免并行维护文件事实和客户端事实两套真值。
