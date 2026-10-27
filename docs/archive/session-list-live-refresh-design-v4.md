# 会话/项目列表实时刷新设计 v4

> 基于 `session-list-live-refresh-design-v3.md` 的复审修订版。
> 关联文档：`session-architecture-upgrade-plan.md`（总览 §1.2）、`message-completion-truncation-fix-plan.md`。
> 对比对象：`/Volumes/process/tmp/agents/deepseek-harness`（dsh）。
> 日期：2026-08-18

---

## 0. v4 修订记录

v3 对 v2 的 6 项调整中，project probe 降为 O(cwds)、projection identity 对齐、header 有界读取、`force=1` 绕过 recent probe、补事件类型等方向成立。v4 进一步修正以下问题：

| # | v3 问题 | v4 修正 |
|---|---|---|
| 1 | metadata 从 cwd revision 完全移除，只靠进程内显式 hint；hint 后 fingerprint 可能仍 `unchanged:true`，重启后也无可验证依据 | cwd manifest 加入**该 cwd 相关 metadata 文件 identity**，不再用全局 metadata stamp；显式 bump 仅负责加速 |
| 2 | `bumpSessionIndexBySessionId()` 冷缓存时只 bump project，但 project 文件 revision 可能不变，旧 session list cache 不会失效 | 冷缓存改为 `all-cwds` 失效：清空全部 session list cache，并让客户端 probe 所有已加载 cwd |
| 3 | 1–2s `recentProbes` 可能让 before/after 得到同一旧结果，破坏快照一致性检查 | recent probe 只用于 fingerprint；完整 list 的 before/after 都走 fresh probe，dirty 时立即清 recent probe |
| 4 | `mtimeNs/ctimeNs/ino` 来自 bigint stat，直接写 projection JSON 会使 `JSON.stringify` 报错；旧 projection schema 也未定义迁移 | 新增可序列化 `FileIdentity`（十进制字符串）和 projection schema v2；旧 entry 视为 miss、惰性重建 |
| 5 | `stale:true` 返回 `afterRevision`，但未规定客户端能否提交；若提交该 revision，下一次 probe 可能 unchanged，半截列表永久保留 | stale 响应是候选结果，客户端不得提交 sessions/projects/revision；保留旧快照并按退避重试 |
| 6 | session create/delete/fork 只强调 cwd bump，未保证项目 chatCount/项目发现立即失效 | create/fork/delete 同时 bump cwd 与 project；内容/rename/metadata 只 bump cwd |
| 7 | `session-meta-store` 直接导入 index watcher，结合现有 `session-reader → session-meta-store` 容易形成循环依赖 | 抽取无上层依赖的 `session-paths.ts`、`file-identity.ts`；index watcher不得导入 session-reader |
| 8 | “本地派生 chatCount/lastAccessed”未给出覆盖规则；当前组件的 `project.chatCount ?? sessions.length` 和 `projectLastAccessed(...) || sessions[0]` 会优先使用旧服务端值 | 已加载 cwd 使用 session state 覆盖 chatCount，并取 server/session 两个时间的 max；不直接 patch 服务端项目真值 |

v3 对“不实现结构化事件直接 patch UI”的判断保留。

---

## 1. 决策摘要

目标：侧栏项目列表与会话列表自保持新鲜，刷新按钮只作人工强制重同步入口。

方案：

1. **文件系统快照 + opaque revision**：cwd revision 由 session 文件 manifest 和该 cwd 相关 metadata sidecar identity 派生；project revision 由项目 registry 与 session 子目录清单派生。
2. **invalidate hint + 条件拉取**：显式写路径和 `fs.watch` 只提示可能变化；fingerprint/list 响应才有权确立 revision。
3. **轮询兜底**：当前/已加载 cwd 做 O(该 cwd session 数) stat；project probe 做 O(cwds) 子目录 stat；不宣称 O(1)。
4. **缓存按 revision 命中**：list cache 和 projection cache 使用同一套可序列化文件 identity；dirty 先清缓存再广播。
5. **SSE 不承担 replay**：断线、重启、乱序后重新 probe；客户端不按事件直接修改 session tree。
6. **稳定快照才可提交**：before/list/after 不稳定时返回 stale，但客户端和服务端 cache 都不得把候选结果登记为稳定 revision。

---

## 2. 目标、非目标与新鲜度契约

### 2.1 目标

- CLI 新建、修改、fork、删除 session 后，侧栏在正常轮询周期内收敛，无需点击刷新。
- 项目 registry 的新增、改名、隐藏、置顶、排序自动反映。
- 当前项目和已加载项目不再每 30 秒无条件全量拉列表。
- watch 不可用、网络挂载、Next.js 重启或 SSE 断线时，仍能靠 fingerprint 轮询收敛。
- metadata 更新在进程内能立即提示；hint 丢失或重启后，仍可由 per-cwd metadata identity 检出。
- 请求失败或快照不稳定时保留最后一份稳定列表，不用空列表/半截列表覆盖。

### 2.2 非目标

- 不保证内容被改写且 `size/mtime/ctime/ino` 全不变的异常文件操作能被 stat 发现；该级保证需要内容 hash。
- 不做 session 消息 seq 日志、事件 replay、跨进程持久索引。
- 不在客户端按单事件直接维护 session tree。
- 折叠且未加载项目只保证项目身份、registry 字段和 chatCount（session 增删）收敛；其中已有 session 的内容修改所导致的 recency 允许延迟到该 cwd 被加载、其他 project full refresh 或人工 force refresh。

### 2.3 新鲜度契约

“新鲜”指：在普通文件写入会更新 stat，或显式写路径/`fs.watch` 可见的前提下，客户端在一个轮询周期或 SSE 延迟后得到与服务端某个**稳定快照**对应的列表。

revision 是不透明 token：客户端只比较相等，不比较大小，不依赖编码格式。只有 `stale !== true` 的 fingerprint/list 响应可以确立本地 revision。

---

## 3. 基础类型与依赖边界

### 3.1 可序列化 FileIdentity

新增 `lib/file-identity.ts`，manifest 与 projection cache 共用：

```ts
import { stat as fsStat } from "fs/promises";

export interface FileIdentity {
  size: string;
  mtimeNs: string;
  ctimeNs: string;
  ino: string;
}

export async function readFileIdentity(path: string): Promise<FileIdentity> {
  const value = await fsStat(path, { bigint: true });
  return {
    size: value.size.toString(),
    mtimeNs: value.mtimeNs.toString(),
    ctimeNs: value.ctimeNs.toString(),
    ino: value.ino.toString(),
  };
}
```

理由：bigint 不能直接 `JSON.stringify`。统一转成十进制字符串，既保留 ns 精度，又能稳定序列化和 hash。若某平台字段不可用，helper 统一提供明确 fallback；不能让 manifest 与 projection 各自实现一套兼容逻辑。

### 3.2 路径 helper 与循环依赖

新增 `lib/session-paths.ts`，只依赖 Node path 和 pi 的 `getAgentDir()`，导出：

```ts
getSessionsDir(): string
getSessionDirForCwd(cwd: string): string
getSessionMetaDir(): string
getSessionMetaPath(sessionId: string): string
```

依赖方向必须为：

```text
session-paths / file-identity
        ↑
projection-cache / session-meta-store / session-index-watch
        ↑
session-reader / rpc-manager / API routes
```

`session-index-watch.ts` 不得导入 `session-reader.ts`；`session-meta-store.ts` 可以通知 index watcher，但 index watcher不能反向导入 meta store或 session reader。这样避免现有 `session-reader → session-meta-store` 与新增通知路径形成初始化循环。

---

## 4. 索引设计

### 4.1 状态与事件

```ts
export type SessionIndexScope = "cwd" | "projects" | "all-cwds";

export interface SessionIndexEvent {
  type: "index-invalidated";
  scope: SessionIndexScope;
  cwd?: string;            // scope === "cwd" 时必填
  invalidationId: string;  // <processEpoch>:<counter>，仅同进程去重
  revision?: string;       // 仅诊断；客户端不得据此提交 revision
}

interface ProbeResult {
  revision: string;
  stale: boolean;
  error?: string;
}

interface SessionIndexState {
  processEpoch: string;
  invalidationCounter: number;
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

状态存于 `globalThis`，遵循现有 hot-reload 约定。`cwdRevisions/projectRevision` 是最近一次 probe 结果缓存，不是独立真值。

### 4.2 cwd manifest

对目标 cwd：

1. `readdir` session 目录并保留 `.jsonl` 文件；
2. 为每个 session 文件读取 `FileIdentity`；
3. 从标准 pi 文件名提取 session UUID；若 projection 已有该 path 的 id，以 projection 为准；
4. 列出 `session-meta` 目录，并只为本 cwd session id 对应的 metadata 文件读取 `FileIdentity`；不存在 metadata 时记录显式 `null`；
5. session 条目按文件名排序，metadata identity 与对应 session 条目放在一起；
6. 稳定序列化后 hash，得到 cwd revision。

示意：

```ts
interface CwdManifestEntry {
  fileName: string;
  session: FileIdentity;
  sessionId: string | null;
  metadata: FileIdentity | null;
}
```

这样 metadata 更新只影响所属 cwd，不会像 v2 的全局 metadata stamp 一样失效所有项目；同时它是持久文件事实，显式 hint 丢失或服务端重启后仍可发现。

标准 pi 文件名包含 UUID。无法从文件名或现有 projection 获得 id 的 orphan 文件不参与 metadata 关联，但 session 文件自身仍参与 cwd revision；orphan 本身不可点击，且没有可靠 metadata 归属。

probe 使用 `fs/promises` 和 16–32 的有界并发。相同 scope 的同模式 probe 可 single-flight；不同模式（cached/fresh/force）不能错误复用同一个 recent result。

### 4.3 project manifest

project revision hash：

- `annovibe-projects.json` 的 `FileIdentity` 或显式 missing sentinel；
- sessions 根目录下子目录清单：子目录名 + 子目录 `FileIdentity`，按名称排序。

创建/删除 session 文件通常更新其父目录 mtime/ctime，因此 project probe 可发现新项目和 chatCount 变化，成本为 O(cwds)。已有 session 内容增长不会更新父目录 stat，因此折叠未加载项目的 recency 延迟是明确接受的权衡，而不是宣称完全实时。

项目完整列表仍用 `includeSessions=true` 发现 session-only cwd。project manifest 只判断是否需要做这次昂贵读取，不替代项目列表真值。

### 4.4 cwd 映射

`--...--` 目录编码不可逆，不能反解 cwd：

- 已知 cwd 通过 `getSessionDirForCwd(cwd)` 登记；
- 未知 session 目录选择一个 JSONL，最多读取 4KB 并仅解析第一条完整 header；
- 首行超过缓冲区、缺换行、半写或解析失败时标记待重试，不整文件读取、不猜 cwd；
- 映射只用于路由 watch hint，列表归属仍以 header/projection 为准。

---

## 5. 失效、probe 与缓存语义

### 5.1 显式失效 API

```ts
bumpSessionIndex(cwd: string, reason?: string): void
bumpSessionIndexBySessionId(sessionId: string, reason?: string): void
bumpAllSessionIndexes(reason?: string): void
bumpProjectIndex(reason?: string): void
subscribeIndexChanges(listener: (event: SessionIndexEvent) => void): () => void
```

顺序必须为：

1. 标 dirty；
2. 删除对应 `session-list-cache`；
3. 删除该 scope 的 `recentProbes`；
4. 递增 invalidation counter；
5. 广播 hint。

`bumpSessionIndexBySessionId()`：

1. projection id→cwd 命中：bump 该 cwd；
2. 未命中：调用 `bumpAllSessionIndexes()`，清空全部 session list cache，并广播 `scope:"all-cwds"`；
3. 不再用单独 `bumpProjectIndex()` 作为 session metadata 的兜底，因为 project revision 未变化时它不能使 cwd fingerprint 改变。

`all-cwds` 只用于低频冷缓存兜底；客户端只 probe 已加载 cwd，不扫描全部项目。

### 5.2 调用点及影响范围

| 写操作 | cwd invalidation | project invalidation |
|---|---:|---:|
| session create / fork | 是 | 是 |
| session delete（含 child reparent） | 是 | 是 |
| session rename / message end / compaction | 是 | 否 |
| session metadata set/update/delete | 是；id 冷时 all-cwds | 否 |
| project upsert/rename/hidden/pinned/reorder/remove/touch | 否 | 是 |

具体调用点：

- `/api/agent/new`：session 文件首次可见后同时 bump cwd/project；首次 prompt 完成后 bump cwd；
- `rpc-manager.ts`：fork 成功后同时 bump cwd/project；`message_end`/compaction 完成后 bump cwd，避免按 token bump；
- `/api/sessions/[id]`：rename bump cwd；delete/reparent 后 bump cwd/project；
- `session-meta-store.ts`：atomic write/rename/unlink 成功后通知；
- `lib/projects.ts`：`writeRegistry` 成功后统一 bump project。

失败写入不得发送“成功变化”hint。写入完成后再 bump，避免客户端在文件落盘前反复读取半成品。

### 5.3 fs.watch

watch sessions 根目录和项目 registry 所在目录：

- create/delete：200–500ms debounce；
- change：约 1s trailing debounce，避免 agent 流式写入期间按 token 刷侧栏；
- 已知目录事件映射到 cwd；未知目录先 bump project，再异步有界读 header 建映射；
- watch error 后记录 degraded 状态，正确性由 poll probe 保证；恢复后做 fresh root/project probe；
- watcher 为进程级单例，不能按浏览器连接各建一份。

可复用 `lib/file-watch.ts` 的生命周期经验，但不复用其文件树 payload 和目录 children 重算逻辑。

### 5.4 三种 probe 模式

```ts
type ProbeMode = "cached" | "fresh" | "force";
```

- **cached**：fingerprint GET 使用；可复用 1–2s recent result；dirty 时不得复用。
- **fresh**：完整列表 before/after 使用；绕过 recent result，但可与同一 scope、同一 fresh 阶段的并发请求 single-flight。
- **force**：人工刷新使用；绕过 recent result，并要求 list 层绕过 list/projection cache。

关键约束：

- dirty/bump/watch 必须先删除相应 recent result；
- full list 的 `after` probe 必须 fresh，否则 before/list/after 检查形同虚设；
- single-flight key 至少包含 scope + mode，不能让 force/fresh 请求挂到 cached probe；
- probe 失败返回 stale/error，不生成“空目录”的稳定 revision。

### 5.5 projection cache schema v2

```ts
interface ProjectionIndexV2 {
  version: 2;
  entries: Record<string, SessionProjectionV2>;
}

interface SessionProjectionV2 {
  identity: FileIdentity;
  id: string;
  cwd: string;
  created: string;
  parentSession?: string;
  title?: string;
  messageCount: number;
  firstMessage: string;
}
```

加载旧 index 或缺少 `version:2/identity` 的 entry 时视为 cache miss，重新读取该 session header并写回 v2。不要尝试把旧 `mtimeMs` 推算成 ns identity。迁移失败只影响性能，不影响正确性。

list cache：

```ts
interface SessionListCacheEntry {
  revision: string;
  sessions: SessionInfo[];
  cachedAt: number;
}
```

只在 stable revision 相等时命中；stale candidate 不得写 cache。

---

## 6. API 与快照一致性

### 6.1 fingerprint

```text
GET /api/sessions?cwd=<encoded>&fingerprint=1&revision=<opaque>
GET /api/projects?fingerprint=1&revision=<opaque>
```

稳定返回：

```json
{ "revision": "...", "unchanged": true, "stale": false }
```

或：

```json
{ "revision": "...", "unchanged": false, "stale": false }
```

probe 失败返回 5xx 或 `{stale:true,error}`；不能把失败范围当作空 manifest。

### 6.2 完整 session 快照

```text
GET /api/sessions?cwd=<encoded>
```

流程：

1. `freshProbe` 得到 before；
2. 按 before revision 命中 list cache，或生成 session list；
3. `freshProbe` 得到 after；
4. before===after 且两者非 stale：提交稳定结果、写 list cache；
5. 不一致时重试一次；
6. 再不一致，返回 `stale:true`、候选 sessions、`retryAfterMs`，但不写 list cache。

稳定响应：

```json
{
  "revision": "...",
  "sessions": [],
  "runningSessionIds": [],
  "stale": false
}
```

stale 响应中的 revision 仅用于诊断。客户端必须保留上一个稳定 sessions/revision，不提交候选值，并按 `retryAfterMs` 退避重试。不得立即无限循环；建议 250ms 起步、最大 2s，并在页面不可见时停止主动重试。

### 6.3 完整 project 快照

```text
GET /api/projects
```

project 完整列表同样执行 fresh before/list/after，稳定后才提交和缓存。否则在 `listProjects({includeSessions:true})` 扫描期间发生 session create/delete 时，project revision 与 chatCount 可能不对应。

这里的稳定契约覆盖 registry 字段、项目集合和 chatCount。由于 project revision 有意不包含已有 session 文件内容，未加载 cwd 的 `lastAccessed` 是 advisory 字段，允许滞后；已加载 cwd 由 §8.2 的稳定 cwd snapshot 覆盖展示值。

`?sessions=false` 只可作为 registry-only 内部路径，不能用于首次发现 session-only project。

### 6.4 force

```text
GET /api/sessions?cwd=<encoded>&force=1
GET /api/projects?force=1
```

force 跳过：

- recent probe；
- session list cache；
- session projection cache。

它重新读取目标 header并覆盖 projection。项目 force 会扫描所有项目/session，成本较高，只用于人工诊断。响应仍要遵守 before/list/after；force 不是接受不稳定快照的理由。

所有 fingerprint/list 响应使用 `Cache-Control: no-store`。

---

## 7. SSE 协议

新增 `GET /api/session-index/events`：

```json
{ "type": "index-invalidated", "scope": "cwd", "cwd": "/work/app", "invalidationId": "<epoch>:<n>" }
{ "type": "index-invalidated", "scope": "projects", "invalidationId": "<epoch>:<n>" }
{ "type": "index-invalidated", "scope": "all-cwds", "invalidationId": "<epoch>:<n>" }
```

要求：

- 先注册 listener，再发送初始 invalidate，避免订阅间隙；
- invalidationId 只用于同进程去重，不作全局顺序；
- SSE revision 即使存在也只作诊断；
- cwd hint → probe 该 cwd；projects hint → probe project；all-cwds hint → probe所有已加载 cwd；
- 不 replay；重连后 probe project + 当前/已加载 cwd；
- 30s heartbeat，abort 时清 listener/timer；
- 第一版每页一个 EventSource，多 tab 成本确认后再并入 running-session SharedWorker。

SSE 事件仍是 invalidate hint，不升级为客户端直接应用的 created/changed/deleted patch。

---

## 8. SessionSidebar 消费逻辑

### 8.1 加载与 probe

- 初次项目加载使用完整 `GET /api/projects`，发现 session-only cwd；
- 当前项目和已加载可见项目：约 10s ±20% jitter；
- project：约 30s ± jitter；
- hidden→visible、SSE 重连：立即 probe；
- cwd/project hint debounce 后 probe 对应 scope；
- project revision 变化：刷新完整 projects，然后只 probe 已加载 cwd，不无条件 full load；
- cwd revision 变化：full load 该 cwd；
- 折叠未加载 cwd 不拉 session，展开时首次 full load。

### 8.2 项目概要派生

对已加载 cwd，UI 使用 session state 派生展示值，而不是继续优先使用旧 `ProjectInfo`：

```ts
const effectiveChatCount = state?.loaded
  ? state.sessions.length
  : project.chatCount;

const effectiveLastAccessed = maxIso(
  project.lastAccessed,
  state?.loaded ? state.sessions[0]?.modified : null,
);
```

因此需修改当前逻辑：

- `project.chatCount ?? group.sessions.length` → loaded 时以 `sessions.length` 为准；
- `projectLastAccessed(project) || sessions[0]?.modified` → 取两个非空值中的较新值。

这只是稳定服务端 project snapshot 与稳定 cwd snapshot 的视图合并，不是按 SSE 事件 patch 项目真值。

### 8.3 in-flight 防竞态

```ts
interface ClientCwdState {
  revision: string | null;        // 最近稳定 revision
  requestedRevision: string | null;
  dirtyWhileLoading: boolean;
  loadPromise?: Promise<void>;
}
```

规则：

- 请求期间收到相关 hint，置 `dirtyWhileLoading=true`；
- stable 响应且没有更新事件时才提交；
- stale 响应不提交 sessions/revision；
- 请求完成后若 dirty，再 probe；
- 旧请求序号小于当前请求时，不得覆盖新状态；
- project 加载使用同样的 request sequence + dirty guard。

失败保留旧数据、标 stale/error、指数退避；错误文案不再把点击 Refresh 作为唯一恢复方式。

### 8.4 手动刷新

刷新按钮调用 project force + 当前及所有已加载 cwd force。按钮期间显示 busy，部分 cwd 失败时保留各自旧数据并展示可重试状态，不因一个 cwd 失败清空全部结果。

---

## 9. 文件级改动

| 文件 | 改动 |
|---|---|
| `lib/file-identity.ts`（新增） | bigint stat → 可序列化 `FileIdentity`；manifest/projection 共用 |
| `lib/session-paths.ts`（新增） | sessions/meta 路径与 cwd 编码 helper，打断循环依赖 |
| `lib/session-index-watch.ts`（新增） | cwd/project manifest、per-cwd metadata identity、三种 probe、显式失效、watch、SSE subscriber |
| `lib/session-list-cache.ts` | entry 加 stable revision；stale/dirty 时不命中 |
| `lib/session-projection-cache.ts` | schema v2 + `FileIdentity`；旧 schema miss；id→cwd lookup |
| `lib/session-meta-store.ts` | 改用 session-paths；成功写/删后通知 index；冷 id 触发 all-cwds |
| `lib/session-reader.ts` | 改用 session-paths/file-identity；支持 bypass projection；不再私有实现 cwd 编码 |
| `app/api/sessions/route.ts` | fingerprint、fresh snapshot、stale contract、force |
| `app/api/projects/route.ts` | project fingerprint、fresh snapshot、force、默认完整路径包含 sessions |
| `app/api/session-index/events/route.ts`（新增） | cwd/projects/all-cwds invalidate SSE、heartbeat、cleanup |
| `components/SessionSidebar.tsx` | probe 调度、SSE、stable-only commit、request sequence、dirty guard、项目概要正确派生 |
| `app/api/agent/new/route.ts` | create 后 cwd+project bump，prompt 完成后 cwd bump |
| `lib/rpc-manager.ts` | fork cwd+project bump；message_end/compaction 后 cwd bump |
| `app/api/sessions/[id]/route.ts` | rename cwd bump；delete/reparent cwd+project bump |
| `lib/projects.ts` | registry 写成功后 project bump |
| `lib/file-watch.ts` | 可选抽取 watcher 生命周期；不复用文件树 payload |
| `public/running-session-worker.js` | 第一版不改，后续再合并 SSE |

---

## 10. 验证方案

### 10.1 单元测试

`file-identity`：

1. bigint stat 可 JSON.stringify；
2. ns/size/ctime/ino 任一变化改变 identity；
3. manifest 排序稳定。

`session-index-watch`：

1. session 新增/删除/改名改变 cwd revision；
2. 同 cwd metadata 新增/更新/删除改变该 cwd revision，不影响无关 cwd；
3. id→cwd 冷 miss 触发 all-cwds 并清全部 session list cache；
4. project revision只包含 registry + 子目录 manifest；
5. dirty 清 recent probe；
6. cached/fresh/force probe 不错误共用；
7. watcher error 后 poll 仍收敛；
8. 未知目录有界读取 header，半写时延后重试；
9. create/delete 同时产生 cwd/project invalidation；
10. write 失败不广播成功 hint。

projection/list cache：

1. projection v1/缺 identity 自动 miss并惰性升级 v2；
2. identity 相同命中、不同 miss；
3. list cache revision 相同命中、不同/dirty/stale 不命中；
4. stale candidate 不写 cache。

### 10.2 API 测试

- fingerprint 相同 revision 返回 unchanged，且不读 session header；
- dirty 后 cached probe 不复用 recent result；
- full list 的 after probe 必须 fresh；模拟 list 中途变更时返回 stale；
- stale 响应不污染 list cache；下一次稳定请求能恢复；
- project full 也执行 before/list/after；
- force 跳过 recent/list/projection cache；
- `/api/projects` 发现未注册 cwd 的 session-derived project；
- 所有响应 `Cache-Control:no-store`。

### 10.3 前端与端到端

1. stale 响应不覆盖旧 sessions/projects/revision；
2. hint 在请求期间到达时，请求完成后再次 probe；
3. 多请求乱序时旧响应不覆盖新响应；
4. loaded cwd 的 chatCount 使用 sessions.length，lastAccessed 取较新时间；
5. CLI create/fork/delete 自动更新 project chatCount 和 session tree；
6. metadata 更新在 hint 丢失/服务重启后仍由 per-cwd revision 检出；
7. watch 不可用时轮询收敛；
8. SSE 断线后变更，重连 probe 补回；
9. 高频 agent 写入不按 token 刷侧栏；
10. 多 tab 并发不产生旧快照覆盖；
11. 手动 force 部分失败时保留其他稳定结果。

### 10.4 门禁与观测

- `node_modules/.bin/tsc --noEmit`；
- `npm run lint`；
- `node --test lib/*.test.mjs`；
- 记录 cached/fresh/force probe 次数、single-flight 命中、stat 耗时、full list、stale/retry、watch degraded、SSE reconnect；
- 在真实 `/Volumes/...` 挂载验证 directory stat、watch 漏事件和延迟。

---

## 11. 后续方向

第一阶段稳定后再评估：

- 持久化 session index manifest，降低冷启动 stat；
- index SSE 与 running-session SharedWorker 合并；
- pi 提供持久 seq 后再引入结构化事件和补漏；
- 多实例时把 revision/subscriber 迁到共享协调器。

在具备持久事件语义前，不实现客户端 created/changed/deleted 直接 patch。
