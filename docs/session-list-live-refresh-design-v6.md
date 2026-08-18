# 会话/项目列表实时刷新设计 v6

> 基于 `session-list-live-refresh-design-v5.md` 的复审修订版。
> 关联文档：`session-architecture-upgrade-plan.md`（总览 §1.2）、`message-completion-truncation-fix-plan.md`。
> 对比对象：`/Volumes/process/tmp/agents/deepseek-harness`（dsh）。
> 日期：2026-08-18

---

## 0. v6 修订记录

v5 的 metadata 直 stat、probe target 隔离、精确清 recent probe、可序列化 identity、指数退避和孤儿 metadata 处理方向成立。v6 进一步修正以下实现级 correctness 问题：

| # | v5 问题 | v6 修正 |
|---|---|---|
| 1 | probe key 包含 target，但 bump 发生在 probe 执行期间时，旧 probe 仍可能在失效后写回 recent result、latest revision并清 dirty | 每个 target 增加 **invalidation generation**；probe 捕获 generation，完成时若已变化则返回 stale，禁止提交；single-flight key 也包含 generation |
| 2 | 同 generation 下 cached/fresh probe 可并行，较早启动的旧 probe 仍可能晚完成并覆盖较新 probe | 每 target 增加单调 `probeAttempt`；较大 attempt 已成功提交后，较小 attempt 不得反向覆盖 latest/recent |
| 3 | `scope:target:mode` 字符串可能受 cwd 中分隔符影响，且未定义 cwd 规范化 | 所有入口使用同一个 lexical canonical cwd；key 用嵌套 Map 或 `JSON.stringify([target,mode,generation])`，禁止拼接后再反解析 |
| 4 | session 目录编码不可逆且可能碰撞，但状态仍是 `Map<dir,cwd>`；碰撞时 watch 会漏失效，完整列表也可能混入另一 cwd | 改为 `Map<dir,Set<cwd>>`；watch 失效所有已知 cwd；full list 必须按 header/projection 的 canonical cwd 精确过滤；fingerprint 可保守地多刷新 |
| 5 | cwd manifest 可使用未验证的 projection id；反向 id→cwd 也可能命中已被替换/删除文件的旧 projection | projection 仅在当前 `FileIdentity` 相等时可用；反向 lookup 必须 stat+identity 验证，无法验证时走 all-cwds |
| 6 | stable request 通过 before/after 后，仍可能晚于更新请求写入旧 list cache | cache 写入增加 compare-and-set：candidate revision/generation 必须仍等于 index 的 latest stable snapshot；旧请求不得覆盖新 cache |
| 7 | `ENOENT`、权限错误、readdir/stat 中途删除等未分类，容易把不完整 manifest 当稳定空列表 | 只有明确的“目标目录不存在”和 metadata 文件 `ENOENT` 可作稳定 missing/null；EACCES/EIO 及 session 文件在扫描中消失都返回 stale并重试 |
| 8 | `POST/PATCH/DELETE /api/projects` 当前返回 projects，客户端直接 `setProjects`，绕过 GET 的 before/list/after 契约 | mutation 只返回 ack/必要单项结果；客户端收到成功后走 project probe/full GET，不能提交 mutation 响应中的列表 |
| 9 | v5 的 FileIdentity fallback 把未知字段写成 `"0"`，会把“不支持”与真实 0 混为一谈，并过度承诺仍能检测变化 | timestamp 使用带单位的 `ns:/ms:` identity，其他未知字段用 `unknown` sentinel；加入 `dev`；明确降级后不保证检测所有同 size 改写 |
| 10 | deterministic stale retry 在多 tab 下会同步惊群；watch 只说“watch 根目录”，未说明非递归平台如何覆盖子目录 | retry 增加 full jitter；watch 在支持时 recursive，否则 root + 动态 child watcher，失败时明确降级到 poll |
| 11 | after probe 虽绕过 recent result，却可能 join 一个在本次 list 完成前已启动的 fresh probe，因此并非真正的“after” | list 完成后记录 target 当前 I/O attempt 作为 `afterBarrier`；after 只可 join `attempt > afterBarrier` 的 probe，否则创建新的 verification I/O |
| 12 | 当前 project registry 解析失败会被当作空 registry，且写入不是 atomic；可能提交空项目列表或由 mutation 覆盖损坏文件 | stable path 使用 strict read：只有 ENOENT 等于空，malformed/invalid 等于 stale/error；registry 写改为 temp+rename atomic replace |
| 13 | project revision hash 整个 registry identity，而当前每次项目/session 选择都会 touch `lastAccessed`；这会把每次点击放大成全项目/session 重算 | project revision 改为 strict parse 后的结构字段 digest，排除 advisory `lastAccessed`；touch 按写前/写后 digest分类，只有真正的 lastAccessed-only 更新才 unchanged |
| 14 | force 绕过 list/projection cache，但当前 session metadata 还有 `cachedAllMeta` 聚合缓存；人工刷新仍可能返回旧 sidecar 内容 | force 同时 bypass/清 metadata aggregate cache，并从相关 sidecar重读；project force扫描全部 session时同样适用 |

仍保留以下原则：SSE 只发 invalidate hint；客户端不按结构化事件直接 patch session tree；服务端稳定快照是列表唯一真值。

---

## 1. 决策摘要

目标：侧栏项目列表与会话列表自动保持新鲜，刷新按钮只作为人工强制重同步和诊断入口。

方案：

1. **文件系统快照 + opaque revision**：cwd revision 由 session manifest 与该 cwd 对应 metadata identity 派生；project revision 由 normalized registry 结构 digest 与 session 子目录 manifest 派生。
2. **generation-safe invalidation**：显式写路径与 watcher 先递增 target generation，再清缓存并广播；失效期间运行的旧 probe/list 不能重新提交。
3. **invalidate hint + 条件拉取**：SSE 不携带可直接应用的列表真值；客户端收到 hint 后 probe，revision 变化后才 full load。
4. **轮询兜底**：cwd probe 为 O(该候选目录 session 数)，project probe 为 O(cwds)；不宣称 O(1)。
5. **revision-aware + CAS cache**：projection 以文件 identity 校验；session list cache 以 stable revision/generation 命中并作提交时 compare-and-set。
6. **稳定快照才可提交**：before/list/after 不稳定、probe generation 变化或文件扫描异常时返回 stale；客户端和 server cache 均保留上一稳定值。

---

## 2. 目标、非目标与新鲜度契约

### 2.1 目标

- CLI 新建、修改、fork、删除 session 后，侧栏在 SSE 延迟或正常轮询周期内收敛。
- 项目 registry 的新增、改名、隐藏、置顶、排序自动反映。
- 当前和已加载项目不再每 30 秒无条件读取全部 session header。
- watcher 不可用、SSE 断线、Next.js 重启或外部 CLI 绕过显式 bump 时，仍可由 fingerprint 轮询收敛。
- metadata hint 丢失或进程重启后，仍可从相关 sidecar identity 发现变化。
- 旧 probe、旧 full load、旧 mutation response 和旧 cache writer 均不能覆盖较新稳定状态。
- cwd 编码碰撞只允许带来保守的额外刷新，不允许 session 跨项目泄漏或 watch 漏失效。

### 2.2 非目标

- 不保证所有可用 identity 字段均保持不变的异常同 size 原地改写可被发现；该级保证需要内容 hash。
- 不做 pi session seq 存储、完整事件日志、SSE replay 或跨进程持久事件总线。
- 不在客户端按单事件维护 session tree。
- 折叠且未加载项目只保证项目身份、registry 结构字段与 session 增删导致的 chatCount 收敛；已有 session 内容增长产生的 recency 可延迟。
- 第一版不解决多 Next.js 实例间的内存 generation/SSE 协调；文件 probe 仍负责最终收敛。

### 2.3 新鲜度契约

revision 是确定性、不透明 token。客户端只比较相等，不比较大小，也不依赖编码格式。

只有 stable full list 响应才能安装一个新的客户端 revision，并且必须满足：

- `stale !== true`；
- probe 所捕获的 target generation 在提交时未变化；
- full load 的 before/after revision 和 generation 一致；
- 读取期间没有不可归类为稳定 missing 的文件系统错误。

fingerprint 的 `unchanged:true` 只确认客户端已有 revision 仍有效；`unchanged:false` 只触发 full load，客户端不得提前把 fingerprint 返回的 token 写入稳定 revision。

SSE 的 `invalidationId` 与 revision 职责不同：前者只用于同一进程事件去重，后者才代表文件快照。

---

## 3. 基础类型、canonical cwd 与依赖边界

### 3.1 可序列化 FileIdentity

新增 `lib/file-identity.ts`，manifest 与 projection 共用：

```ts
export interface FileIdentity {
  size: string;
  mtime: string; // "ns:<value>" | "ms:<value>" | "unknown"
  ctime: string; // "ns:<value>" | "ms:<value>" | "unknown"
  ino: string;   // decimal or "unknown"
  dev: string;   // decimal or "unknown"
}
```

实现约束：

- 优先 `stat(path, { bigint: true })`；
- timestamp 有 ns 时写 `ns:<decimal>`，否则使用可用的 ms 字段写 `ms:<decimal>`；
- `size/ino/dev` 的 bigint 或安全 integer 转十进制字符串；字段不可用时写 `unknown`，不伪装为真实 `0`；
- `0` 是合法值，必须保留为 `"0"`；
- manifest 与 projection 必须调用同一个 helper；
- `ENOENT` 是否可转 missing 由调用方上下文决定，identity helper 本身不吞错误。

加入 `dev` 可减少 inode 在不同设备间碰撞。降级到 ms、`ino/dev=unknown` 时仍可工作，但检测维度减少，不能宣称一定发现所有同 size 写入。

### 3.2 canonical cwd

新增统一 helper：

```ts
canonicalizeCwd(input: string): string
```

规则：trim 后使用 `path.resolve` 做 lexical normalization，去掉多余尾分隔符；不调用 `realpath`，避免把合法 symlink cwd 无条件合并；不擅自做大小写折叠。

以下位置一律使用 canonical cwd：

- index target；
- session list cache key；
- `cwdRevisions/generations`；
- SSE cwd payload；
- watcher directory→cwd 映射；
- API query 解析后；
- header/projection cwd 归属比较。

### 3.3 路径 helper 与循环依赖

新增 `lib/session-paths.ts`，只依赖 Node path 与 pi 的 `getAgentDir()`，导出：

```ts
getSessionsDir(): string
getSessionDirForCwd(canonicalCwd: string): string
getSessionMetaDir(): string
getSessionMetaPath(sessionId: string): string
canonicalizeCwd(input: string): string
```

依赖方向：

```text
session-paths / file-identity
        ↑
projection-cache / session-meta-store / session-index-watch
        ↑
session-reader / rpc-manager / API routes
```

`session-index-watch.ts` 不得导入 `session-reader.ts`；index watcher 不得反向导入 meta store。metadata writer 可以在落盘后调用 index watcher。

---

## 4. Index 状态、generation 与 probe 提交

### 4.1 target 与 generation

不要用可反解析的拼接字符串表达 target：

```ts
interface CwdTarget {
  kind: "cwd";
  cwd: string; // canonical
}

interface ProjectTarget {
  kind: "projects";
}

type IndexTarget = CwdTarget | ProjectTarget;
type ProbeMode = "cached" | "fresh" | "force";
```

实现可以使用嵌套 Map，或以 `JSON.stringify([kind, canonicalCwd])` 作为只生成、不拆解的 target key。

```ts
interface ProbeStamp {
  generation: string; // cwd: <globalCwdGeneration>:<perCwdGeneration>; project: <projectGeneration>
  attempt: number;    // target 内单调递增
}

interface ProbeResult {
  revision: string | null;
  stamp: ProbeStamp;
  stale: boolean;
  error?: string;
}

interface StableSnapshot {
  revision: string;
  stamp: ProbeStamp;
}
```

进程级状态至少包含：

```ts
interface SessionIndexState {
  stateVersion: 1;
  processEpoch: string;
  invalidationCounter: number;

  globalCwdGeneration: number;
  cwdGenerations: Map<string, number>;
  projectGeneration: number;
  probeAttempts: Map<string, number>;

  latestStable: Map<string, StableSnapshot>;
  probeLocks: Map<string, Set<{ attempt: number; promise: Promise<ProbeResult> }>>;
  recentProbes: Map<string, { generation: string; result: ProbeResult; expiresAt: number }>;

  cwdsBySessionDir: Map<string, Set<string>>;
  listeners: Set<(event: SessionIndexEvent) => void>;
}
```

状态置于 `globalThis`。初始化时必须校验 `stateVersion`；热更新遗留的旧 shape 不兼容时重建状态并触发一次全量同步提示，不能对旧对象做未经验证的类型断言。cwd generation 由全局 epoch 与 per-cwd counter 组成，因此 `bumpAllSessionIndexes()` 能使尚未登记的 cwd 旧 snapshot 也立即失效。

### 4.2 generation-safe probe

每次 probe：

1. canonicalize target并捕获当前 generation，同时接收可选 `afterBarrier`（target 在 list 完成时的最大已分配 I/O attempt；未提供时按 `-1` 处理）；
2. cached 模式且没有 barrier 时，先检查 generation-matched recent result，命中则直接返回，不分配 attempt；
3. 查找同 target/mode/generation 的 in-flight probe；只有其 `attempt > afterBarrier` 时才可 join，且 join 不分配新 attempt；
4. 没有满足 barrier 的 lock 时，为 target 分配递增 attempt并登记新的 I/O probe；该 attempt 必然大于刚捕获的 barrier，旧 lock 可以并行完成；
5. 扫描 manifest并计算 revision；
6. 提交前再次读取 generation；
7. generation 已变：返回 `stale:true`，不更新 latest/recent，不清任何 dirty 状态；
8. generation 未变，但 latest stable 已有同 generation、且 attempt 更大的成功结果：当前结果不得反向覆盖 latest/recent，标记 stale；
9. 其他情况下可以提交 stable snapshot；之后更大的成功 attempt 可正常覆盖它。

这里比较的是“已成功提交”的 attempt，而不是“已启动”的 attempt。较新的 probe 若失败，不应使一个本可用的较早稳定结果永久无法提交；generation 与下一轮 poll仍负责最终收敛。

`dirty` 不必作为容易竞态的独立布尔真值；可定义为“latestStable 的 generation 与 target 当前 generation 不相等”。若实现仍保留 dirty set，也只能在 generation 相同且 attempt 可提交时清除。

### 4.3 probe key

- recent probe 只服务 fingerprint cached 模式；entry 必须记录 generation，带 `afterBarrier` 的调用不得命中 recent；
- lock 分组至少包含 target、mode、generation；同一分组可能因不同 barrier 暂时存在多个 I/O probe；
- key 使用 nested Map 或 canonical JSON tuple，不能用 `cwd:<cwd>:*` 再靠字符串通配解析；
- join 前比较 lock attempt 与调用方 `afterBarrier`；barrier 是 target-local I/O 序号，不使用 wall clock；
- bump 通过 target key 精确删除 recent entry；all-cwds 清所有 cwd recent entry；
- old-generation/old-barrier lock 可自然完成，但不符合 generation/attempt 提交条件时不得更新 latest/recent；清理 lock 时用 promise identity 删除对应 set entry。

---

## 5. Manifest 与归属

### 5.1 cwd manifest

对 canonical cwd：

1. 计算候选 session 目录；
2. `readdir` 并保留 `.jsonl`；
3. 为每个文件读取 `FileIdentity`；
4. 从标准文件名提取 UUID；若需使用 projection，只接受 identity 与当前 session 文件完全相等的 projection；
5. 对已知 sessionId 直接 stat `session-meta/<id>.json`；`ENOENT` 记录 `null`，不 readdir 全部 metadata 目录；
6. 按文件名排序，以 canonical JSON 序列化后用 SHA-256（base64url 或 hex）生成 revision。

```ts
interface CwdManifestEntry {
  fileName: string;
  session: FileIdentity;
  sessionId: string | null;
  metadata: FileIdentity | null;
}
```

孤儿 metadata 文件不参与任何 cwd manifest。无法从标准文件名或 identity-matched projection 得到 id 的 orphan session 仍以 session identity 参与 manifest，但不关联 metadata。

### 5.2 目录编码碰撞

`getSessionDirForCwd()` 的编码不可逆且可能碰撞，因此：

- session 目录只是候选扫描范围，不是 cwd 所有权证明；
- `cwdsBySessionDir` 必须为一对多映射；
- 一个目录的 watch event 要 bump 该目录下所有已登记 cwd；
- fingerprint 可把碰撞目录中的全部文件纳入两个 cwd manifest，从而产生 false-positive refresh；这是可接受的保守行为；
- full list 必须在 header/projection 解析后按 canonical `SessionInfo.cwd === requestedCwd` 过滤，不能返回碰撞目录中另一 cwd 的 session；
- project/full session 扫描发现新的 header cwd 时，将其加入该目录的 cwd set。

false positive 可接受，跨 cwd false negative 或数据混入不可接受。

### 5.3 project manifest

project revision hash：

- strict parse `annovibe-projects.json` 后的 normalized structural registry：schema `version`、`manualOrder`，以及按 canonical cwd 排序的 `cwd/name/hidden/pinned/sortOrder/addedAt`；
- registry `lastAccessed` 明确排除在 structural digest 外；registry 不存在使用 missing/empty sentinel；
- sessions 根目录下的子目录名 + 目录 `FileIdentity`，按名称排序。

读取并规范化 registry 为 O(projects)，与子目录 stat 的 O(cwds) 同阶，且只读一个小 JSON。创建/删除 session 文件通常更新父目录 mtime/ctime，因此可发现项目集合与 chatCount 变化。已有 session 内容增长和 registry-only `lastAccessed` touch 不改变 project revision；未加载项目的 recency 延迟是明确接受的 advisory 权衡。

完整项目列表必须使用 `includeSessions=true`，用于发现未登记和目录碰撞下的 session-derived cwd。`sessions=false` 只能作为明确的 registry-only 内部接口，不能用于侧栏首次加载或 project stable snapshot。

### 5.4 文件系统错误分类

- 目标 cwd 的候选 session 目录整体 `ENOENT`：可作为稳定 empty/missing manifest；
- metadata 文件 `ENOENT`：可记录 `null`；
- registry 文件 `ENOENT`：可记录 project registry missing sentinel；
- registry 存在但 JSON malformed、schema 不合法或读取失败：project probe/list 返回 stale/error，不能调用宽松 fallback把它当空 registry；
- 已存在的 metadata sidecar JSON malformed、schema 不合法或读取失败：session list 返回 stale/error，不能静默当作 metadata null；
- session 文件或 project 子目录在 readdir 后 stat 时 `ENOENT`：表示扫描中目录变化，本次 probe stale，不静默跳过；
- `EACCES`、`EPERM`、`EIO`、无法读取目录、未知 stat 错误：返回 stale/error，不生成空 revision；
- manifest probe 可对瞬态扫描变化内部重试一次；仍不稳定则交给 API/client 退避。

---

## 6. 显式失效、metadata 路由与 watch

### 6.1 显式失效 API

```ts
bumpSessionIndex(cwd: string, reason?: string): void
bumpAllSessionIndexes(reason?: string): void
bumpProjectIndex(reason?: string): void
bumpSessionIndexBySessionId(sessionId: string, reason?: string): Promise<void>
subscribeIndexChanges(listener: (event: SessionIndexEvent) => void): () => void
```

顺序：

1. 先递增对应 generation；
2. 清对应 list cache；
3. 清对应 recent probe；
4. 递增 invalidation counter；
5. 广播 hint。

精确范围：

- cwd bump：递增该 canonical cwd counter，清该 cwd cache/recent；
- all-cwds：递增 global cwd generation，清全部 cwd list cache/recent；
- project：递增 project generation，清 project recent；若后续增加 project list cache也必须清除。

### 6.2 metadata 写路径

优先让 metadata API 接收已知 cwd：

```ts
setSessionMeta(sessionId, meta, { cwd? })
updateSessionMeta(sessionId, patch, { cwd? })
removeSessionMeta(sessionId, { cwd? })
```

- 调用方知道 cwd 时，落盘成功后直接 `bumpSessionIndex(cwd)`；
- 不知道 cwd 时，`bumpSessionIndexBySessionId()` 可从 projection 找候选 path，但必须重新 stat 并验证 projection identity；
- path 不存在、identity 不匹配或 projection miss 时，安全降级为 all-cwds；
- 不允许使用未验证的持久 projection 定向失效；
- migration 可在全部文件迁移完成后合并发送一次 all-cwds，不逐文件广播。

atomic write/rename/unlink 成功后才 bump。失败写入不得发成功 hint。

### 6.3 调用点及影响范围

| 写操作 | cwd invalidation | project invalidation |
|---|---:|---:|
| session create / fork | 是 | 是 |
| session delete（含 child reparent） | 是 | 是 |
| session rename / message end / compaction | 是 | 否 |
| session metadata set/update/delete | 是；未知 cwd 时 validated lookup / all-cwds | 否 |
| project upsert/rename/hidden/pinned/reorder/remove | 否 | 是 |
| project touch，before/after structural digest 不同（新建/unhide/补 sortOrder 等） | 否 | 是 |
| project touch，before/after structural digest 相同（仅 `lastAccessed`） | 否 | 否（advisory；registry watcher preflight应 unchanged） |

调用点：

- `/api/agent/new`：session 文件首次可见后 bump cwd/project；首次 prompt 完成后 bump cwd；
- `rpc-manager.ts`：fork 成功后 bump cwd/project；`message_end`/compaction 完成后 bump cwd；
- `/api/sessions/[id]`：rename bump cwd；delete/reparent 完成后 bump cwd/project；
- `session-meta-store.ts`：成功写/删后按 §6.2 bump；
- `lib/projects.ts`：strict read registry；写入使用同目录 temp file + rename 原子替换；所有 mutation 比较写前/写后 normalized structural digest，不同则 bump project；touch 仅在 digest相同（确实只改 `lastAccessed`）时跳过 bump；malformed registry 时 mutation失败并保留原文件。

### 6.4 fs.watch 覆盖

- macOS/支持 recursive 的运行时：可用一个 sessions root recursive watcher；
- 不支持 recursive：watch sessions root 发现子目录增删，并为已发现 session 子目录维护进程级 child watcher；
- child watcher 必须按目录而非浏览器连接创建，目录删除时释放；
- registry 所在目录单独 watch，不能只 watch atomic replace 的旧文件 inode；
- registry watcher 事件先做 strict structural preflight probe；digest 与 latest 相同（例如只有 `lastAccessed` touch）时不 bump generation、不广播；digest 变化时才 bump project并发送 hint；
- create/delete debounce 200–500ms；流式 change 使用约 1s trailing debounce；
- 目录事件根据 `Set<cwd>` 失效全部已知映射；未知目录先 bump project，再异步有界读 header 建立映射；
- 未知目录最多读取候选 JSONL 的前 4KB，只在包含完整首行时解析 session header；超长首行、缺换行、半写或 JSON 失败均标记待重试，不整文件读取、不猜 cwd；
- watch error 标记 degraded并释放失效 watcher；不假设自动恢复，周期性尝试重建；正确性由 poll 保证。

可复用 `lib/file-watch.ts` 的生命周期模式，但不复用其文件树 payload。

---

## 7. Probe 模式、projection 与 list cache

### 7.1 三种 probe 模式

- **cached**：fingerprint 使用；可复用 1–2s recent result，但 generation 必须相同；
- **fresh**：full list 的 before 使用；绕过 recent result；
- **force**：人工刷新使用；绕过 recent、session list、projection 与 metadata aggregate cache。

full list 的 after 仍调用 fresh/force probe，但必须携带 list 完成后读取的 target-local `afterBarrier`。不同 target/mode/generation 不共享普通 lock；即使 tuple 相同，也不能 join `attempt <= afterBarrier` 的旧 I/O。

### 7.2 projection schema v2

```ts
interface ProjectionIndexV2 {
  version: 2;
  entries: Record<string, SessionProjectionV2>;
}

interface SessionProjectionV2 {
  identity: FileIdentity;
  id: string;
  cwd: string; // canonical
  created: string;
  parentSession?: string;
  title?: string;
  messageCount: number;
  firstMessage: string;
}
```

规则：

- v1、缺 identity、identity shape 不完整的 entry 视为 miss并惰性重建；
- `getCachedProjection(path, currentIdentity)` 只有完全相等才命中；
- reverse id lookup 只返回候选，使用前必须验证文件仍存在且 identity 相等；
- stale projection 最多导致额外 header read，不能决定错误 cwd 归属或定向失效；
- projection 写入携带 identity，旧异步 writer 即使覆盖新 entry，也会因 identity 不匹配而 miss；reverse lookup仍必须验证。

### 7.3 session list cache 与 CAS

```ts
interface SessionListCacheEntry {
  revision: string;
  generation: string;
  sessions: SessionInfo[];
  cachedAt: number;
}
```

命中要求：entry revision/generation 等于本次 stable before snapshot。

写入不得是无条件 `set`：

```ts
setCachedSessionListIfCurrent(cwd, candidateSnapshot, sessions): boolean
```

提交时检查：

- target 当前 generation 仍等于 candidate generation；
- index latest stable revision 仍等于 candidate revision；
- candidate 不是 stale。

任一失败则丢弃 cache write。这样较早请求即使在较新请求之后恢复执行，也不能用旧 revision 覆盖新 cache。stale candidate 永远不写 cache。

第一版不必新增 project list cache；若以后增加，必须使用同一 CAS 契约。

---

## 8. API 与快照一致性

### 8.1 fingerprint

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

内部 generation/attempt 不作为跨请求客户端协议；它们只防止服务端旧工作提交。probe 失败返回 5xx 或 `{stale:true,error}`，不能把失败当空 manifest。`unchanged:false` 的 revision 是 full load 的候选/诊断 token，不能直接安装到客户端 stable state；只有后续 stable list 响应可以安装。

### 8.2 完整 session 快照

```text
GET /api/sessions?cwd=<encoded>
```

流程：

1. fresh probe 得到 before；
2. 按 before revision/generation命中 cache，或生成并按 requested canonical cwd 过滤列表；
3. list/cache read 完成后读取 `afterBarrier = probeAttempts[target]`；
4. fresh probe 携带该 barrier；只能 join attempt 更大的 lock，否则新建 probe，保证 after I/O 晚于 list；
5. before/after revision 与 generation 都一致且非 stale：形成 candidate；
6. 通过 §7.3 CAS 后写 cache并返回稳定结果；
7. 不一致时整个流程重试一次；
8. 仍不一致返回 `stale:true`、候选 sessions与 `retryAfterMs`，但不提交 cache。

稳定响应：

```json
{
  "revision": "...",
  "sessions": [],
  "runningSessionIds": [],
  "stale": false
}
```

stale 响应的 revision/sessions仅用于诊断。客户端不得提交候选 sessions/revision。

### 8.3 完整 project 快照

```text
GET /api/projects
```

同样执行 fresh before/list/after，且列表必须 `includeSessions=true`。稳定契约覆盖 registry 结构字段、项目集合和 session 增删产生的 chatCount；`lastAccessed` 不在 project revision 中，未加载 cwd 的内容/registry recency均是 advisory。

稳定响应至少包含：

```json
{ "revision": "...", "projects": [], "stale": false }
```

第一版不缓存完整 project list；若扫描期间 revision/generation 变化，重试一次后返回 stale，并提供与 session API 相同语义的 `retryAfterMs`。

### 8.4 project mutation

`POST/PATCH/DELETE /api/projects` 不得把一次未经 before/list/after 验证的 `projects[]` 作为客户端可提交真值。

固定协议：

```json
{ "ok": true, "project": { "cwd": "..." } }
```

mutation 落盘并 bump 后只返回 ack/必要单项标识，不返回 `projects[]`。客户端随后执行 project probe；revision 变化后走完整 GET。可以对按钮 busy 状态和 `lastAccessed` advisory 字段做局部 optimistic feedback，但不能从 mutation response 提交项目列表。

### 8.5 force 与兼容分支

```text
GET /api/sessions?cwd=<encoded>&force=1
GET /api/projects?force=1
```

force 跳过 recent、session list cache、projection cache与 `session-meta-store` 的 aggregate metadata cache，重新读取目标相关 header/sidecar；project force扫描全部 session时同样 bypass metadata cache。force 仍遵守 generation-safe before/list/after。

现有 `/api/sessions?cwds=...` 没有内部调用方，且逗号分隔无法可靠表达包含逗号的 cwd；第一阶段移除该分支并返回 `410 Gone`，提示调用方改用单 cwd stable API。无 cwd 的 `/api/sessions` 保留为兼容/诊断读取：不被 Sidebar 使用、不命中 session list cache，并明确不提供多 cwd 原子快照保证。

所有 fingerprint/list/mutation 响应使用 `Cache-Control: no-store`。

---

## 9. SSE 协议

新增 `GET /api/session-index/events`：

```ts
export type SessionIndexScope = "cwd" | "projects" | "all-cwds";

export interface SessionIndexEvent {
  type: "index-invalidated";
  scope: SessionIndexScope;
  cwd?: string;           // canonical；scope === "cwd" 时必填
  invalidationId: string; // <processEpoch>:<counter>
  revision?: string;      // 仅诊断，客户端不得提交
}
```

要求：

- 先注册 listener，再通过该连接的 writer 直接发送一条 projects 与一条 all-cwds 初始 invalidate；两条事件使用各自的 invalidationId，但不得经全局 listeners 广播、不得递增任何 index generation，避免新 tab 连接导致其他 tab惊群；
- cwd hint → probe canonical cwd；projects hint → probe project；all-cwds → probe所有已加载 cwd；
- invalidationId 只做同 processEpoch 去重，不作全局顺序；
- 不 replay；重连/页面重新 visible 后 probe project + 当前/已加载 cwd；
- 30s heartbeat；abort 时清 listener/timer；
- event 不能直接修改 session/project list；
- 第一版每页一个 EventSource，后续按连接数再评估合并 running-session SharedWorker。

---

## 10. SessionSidebar 消费逻辑

### 10.1 加载与 probe

- 首次项目加载使用完整 `/api/projects`，不再使用 `sessions=false`；
- 当前和已加载可见 cwd：约 10s ±20% jitter；
- project：约 30s ±20% jitter；
- SSE hint、SSE reconnect、hidden→visible：立即或短 debounce 后 probe；
- project revision变化：完整刷新 projects，然后 probe已加载 cwd；
- cwd revision变化：完整刷新该 cwd；
- 折叠且未加载 cwd 不拉 session，展开时首次 full load。

### 10.2 项目概要派生

```ts
const effectiveChatCount = state?.loaded
  ? state.sessions.length
  : project.chatCount;

const effectiveLastAccessed = maxIso(
  project.lastAccessed,
  state?.loaded ? state.sessions[0]?.modified : null,
);
```

修改当前旧值优先逻辑：

- loaded cwd 的 chatCount 使用 `sessions.length`，而不是 `project.chatCount ?? sessions.length`；
- lastAccessed 取 server/session 两个稳定 snapshot 中较新者，不用 `a || b`。

这是两个稳定快照的视图合并，不是事件 patch。

### 10.3 in-flight 防竞态

```ts
interface ClientCwdState {
  revision: string | null; // 最近稳定 revision
  requestSeq: number;
  dirtyWhileLoading: boolean;
  loadPromise?: Promise<void>;
  retryAttempt: number;
}
```

规则：

- 请求期间收到相关 hint，置 dirty；
- 只有最新 requestSeq 的非 stale 响应可提交；
- stale 响应不提交 sessions/projects/revision；
- 请求结束后若 dirty，再 probe；
- project 使用相同 sequence/dirty guard；
- mutation ack 后走 probe/full GET，不提交 mutation response list；
- 失败保留旧数据并标 stale/error。

### 10.4 retry 与惊群控制

指数 backoff 基值：250ms、500ms、1s、2s封顶。实际延迟使用 full jitter，例如 `random(0, baseDelay)`，或至少 ±20% jitter；同一 scope 只保留一个 retry timer。

- fingerprint `unchanged:false` 进入 full load，但不更新 stable revision；
- stable full load success 后 retryAttempt 清零并安装新 revision；
- 新 SSE hint 可触发一次短 debounce probe，但不能与已有请求形成并行 storm；
- 页面不可见时取消主动 retry；重新 visible 后重置 backoff并立即 probe；
- 多 tab 各自 jitter，服务端 probe single-flight 进一步合并并发。

### 10.5 手动刷新

刷新按钮执行 project force + 当前及所有已加载 cwd force。部分失败时保留各 scope 的旧稳定数据，不因一个 cwd 失败清空其他项目。

---

## 11. 文件级改动

| 文件 | 改动 |
|---|---|
| `lib/file-identity.ts`（新增） | tagged ns/ms timestamp、size/ino/dev、unknown sentinel |
| `lib/session-paths.ts`（新增） | canonical cwd、sessions/meta 路径和 cwd 编码 helper |
| `lib/session-index-watch.ts`（新增） | generation/attempt-safe probe、manifest、watch、one-to-many cwd mapping、subscriber |
| `lib/session-list-cache.ts` | revision+generation entry、conditional CAS write |
| `lib/session-projection-cache.ts` | schema v2、identity-matched lookup、validated reverse lookup候选 |
| `lib/session-meta-store.ts` | optional cwd；落盘后定向 bump；unknown cwd 安全 all-cwds fallback；支持 force bypass aggregate cache |
| `lib/session-reader.ts` | canonical cwd；碰撞目录 full list精确过滤；支持 bypass projection |
| `app/api/sessions/route.ts` | fingerprint、stable helper、afterBarrier、CAS、stale/force；`cwds` 返回 410，global 分支仅诊断 |
| `app/api/projects/route.ts` | structural project fingerprint、stable GET；mutation ack 后由客户端重拉；no-store |
| `app/api/session-index/events/route.ts`（新增） | invalidate SSE、heartbeat、cleanup |
| `components/SessionSidebar.tsx` | revision state、SSE/probe、sequence/dirty guard、jitter retry、mutation后重拉、概要派生 |
| `app/api/agent/new/route.ts` | create 后 cwd+project bump；prompt完成后 cwd bump |
| `lib/rpc-manager.ts` | fork cwd+project bump；message_end/compaction后 cwd bump；metadata传 cwd |
| `app/api/sessions/[id]/route.ts` | rename cwd bump；delete/reparent cwd+project bump；metadata传 cwd |
| `lib/projects.ts` | strict registry read、structural digest、temp+rename atomic write；结构写后 bump，touch排除；malformed时拒绝覆盖 |
| `lib/file-watch.ts` | 可抽取 watcher lifecycle；不复用文件树 payload |
| `public/running-session-worker.js` | 第一版不改 |

---

## 12. 验证方案

### 12.1 FileIdentity / manifest

1. identity 可 JSON.stringify，ns/ms tag 与 unknown sentinel稳定；
2. size/time/ino/dev 任一变化改变 identity；
3. `0` 与 `unknown` 不混淆；
4. manifest canonical JSON 排序稳定；
5. session 文件扫描中消失返回 stale，不生成临时“少一个 session”的稳定 revision；
6. EACCES/EIO 不退化为空列表；metadata ENOENT 才记录 null。

### 12.2 generation 与 probe race

1. probe 运行期间 cwd bump：旧 probe 不写 latest/recent，不清 dirty；
2. all-cwds bump 使已知和随后访问的 cwd 旧 snapshot失效；
3. old-generation lock 不阻塞/覆盖 new-generation lock；
4. cached old probe 与 fresh new probe并行时，较大 attempt 已提交后较小 attempt不能覆盖；
5. join 现有 single-flight 不分配新 attempt；old promise finally 只删除自己的 set entry；
6. different cwd/mode/generation 不串 single-flight；相同 tuple 仅在 lock attempt 大于 afterBarrier 时合并；
7. after 遇到 barrier 前 lock 时新建 I/O，两个 promise按 attempt规则提交；
8. cwd 中含 `:`、反斜线或编码字符时 key仍隔离。

### 12.3 归属、metadata 与 projection

1. 两个 cwd 映射到同一候选 session dir时，watch bump 两者；
2. fingerprint false-positive可接受，但 full list不混入另一 cwd session；
3. projection identity不匹配时不能提供 id/cwd；
4. reverse id lookup path删除/替换时退化 all-cwds；
5. metadata 直接 stat相关 id，不 readdir全 meta目录；
6. 已存在但 malformed 的 metadata sidecar 不被静默降级为 null；
7. metadata hint丢失/重启后仍改变对应 cwd revision；
8. 孤儿 metadata不影响任何 cwd；migration只发合并失效。

### 12.4 cache 与 API

1. list cache只在 revision+generation匹配时命中；
2. 新 revision已缓存后，旧请求的 CAS write被拒绝；
3. full session/project after probe必须携带 list 完成时的 target-local attempt barrier，不能 join `attempt <= barrier` 的 fresh probe；
4. before/after generation变化即 stale，即使 revision字符串相同；
5. stale candidate不写 cache且客户端不提交；
6. force绕过 recent/list/projection/metadata aggregate cache并重读 sidecar，但仍做一致性检查；
7. project mutation response不被直接 `setProjects`；成功后 stable GET收敛；
8. `/api/projects` 首次加载发现 session-only cwd；
9. registry ENOENT按空处理，malformed/invalid registry 返回 stale/error且 mutation不覆盖原文件；atomic rename前后的 watch/probe可收敛；
10. touch existing normal record且仅改 `lastAccessed` 时 structural revision不变，watcher preflight不 bump；touch 未登记/hidden/缺 sortOrder record时 structural digest变化并正常 bump；name/pin/order变化也必须 bump；
11. legacy `cwds` 分支返回 410；无 cwd 兼容分支不命中 per-cwd list cache；
12. project stable 响应含 revision/stale，mutation ack 不含可直接提交的 projects list；
13. 所有响应 `Cache-Control:no-store`。

### 12.5 前端与端到端

1. fingerprint `unchanged:false` 不覆盖 stable revision，只触发 full load；
2. hint 在 load期间到达，load后再次 probe；
3. 旧 requestSeq响应不能覆盖新状态；
4. stale/error保留旧 sessions/projects/revision；
5. retry按指数+jitter，hidden时停止，visible时恢复；
6. loaded cwd 的 chatCount与 lastAccessed派生正确；
7. CLI create/fork/delete自动更新项目和 session tree；
8. watch不可用时 poll收敛；
9. SSE断线期间变更在重连后补回；
10. 高频 agent token写入不按 token刷新；
11. 多 tab没有同步 retry storm；
12. 手动 force部分失败时保留其他稳定结果。

### 12.6 门禁与观测

- `node_modules/.bin/tsc --noEmit`；
- `npm run lint`；
- `node --test lib/*.test.mjs`；
- 记录 probe mode、target、generation discard、attempt discard、single-flight命中、manifest耗时、stale原因、CAS拒绝、watch degraded、SSE reconnect；
- 在真实 `/Volumes/...` 挂载验证 directory stat、recursive watch支持与漏事件；
- 测试 session 数较多时 direct metadata stat的有界并发与 fd峰值。

---

## 13. 后续方向

第一阶段稳定后再评估：

- 持久化 manifest以降低冷启动 stat；
- index SSE 与 running-session SharedWorker合并；
- pi 提供持久 seq 后再引入结构化事件补漏；
- 多实例时将 generation/subscriber迁到共享协调器；
- 若 stat probe仍过重，再评估内容索引或增量目录数据库。

在具备持久事件语义前，不实现客户端 created/changed/deleted 直接 patch。
