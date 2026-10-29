# AnnoVibe v0.8.149+ 剩余问题施工计划（2026-10-29）

> **基线**：v0.8.148 已发布（`main` = `caf1fb1`，tag `v0.8.148`）。
> **待集成分支**：`perf/large-session-followup` = `9bf9ce9`（large-session 尾窗 +
> markdown 前缀），**尚未包含 v0.8.148 安全修复**。
> **已合并**：`fix/security-w1` = `714ee94` 已进入 v0.8.148。
> **来源**：`docs/plans/2026-10-29-comprehensive-review.md`（v1）、
> `...-v2.md`（审稿裁决）、`...-v3.md`（施工方案）以及 v0.8.148 发布复核。
>
> 本文是 **v0.8.149 及后续清理的排期与施工图**。行号/分支以本文写作时为准。

### 审定修订（执行前锁定）

1. **W1 选定方案 A**：`enabled: true` 且无非空 `passwordHash` → `invalid`（fail-closed）。
2. **W2 禁止**把 `preview` 写入 `skeletonsToSdkEntries` 的 message `content`。
   缓存命中路径用 `preadPage=true` 回填正文；`preview` 只服务 `firstMessage` / 树预览。
3. **本轮执行范围**：W0–W9（目标 0.8.149 行为修复）。W10–W12 / W11 留给 0.8.150，
   不在本轮混进同一批 commit。
4. **W14 发版**：本轮可 bump + CHANGELOG + 本地门禁；**push main/tag 须用户确认**
   （仓库约定：未明确要求不 push）。
5. 旧 w2/w3/w4 worktree 停在 `9bf9ce9` 且无后续 commit → W0 后作废重建，勿在旧树上继续改。

---

## 0. 目标与完成定义

### 0.1 目标

把 review 中尚未解决的剩余问题按风险拆成可独立回归的工作包：

1. 先把 v0.8.148 安全修复合并进 large-session 分支，消除分支分叉。
2. 解决 large-session 的真实资源问题（skeleton 缓存整文件进堆）。
3. 统一项目写/执行边界（已认证操作者下与 `file-access` 不一致）。
4. 修复 Windows 盘根、`ws` 打包依赖、search 扫描预算、ChatWindow 计时。
5. 统一错误响应、`safeStringify`、messageCount、pending 缓存去重。
6. 清理死代码、历史功能残留、重复实现。
7. 以可回滚的 patch release 发布。

### 0.2 完成定义（DoD）

- 每个工作包有独立 commit/PR，测试与实现同 commit。
- `tsc --noEmit`、`npm run lint`、`npm test`、`npm audit --omit=dev` 全绿。
- 涉及 API 的包：`npm run build`、`npm run test:api`、`npm run smoke:ui` 通过。
- 涉及 session 尾部的包：`npm run bench:session-open` 通过，并新增
  `retainedSkeletonBytes` 断言。
- 涉及发布：`package.json` + `package-lock.json` 同版本、`CHANGELOG.md` 顶部有新条目、
  annotated tag、`main` 与 tag 已推送、GitHub `npm-publish` 成功。
- 不把安全修复、large-session、死代码、UI 重构混在同一个 PR。

### 0.3 不建议在本计划中做的事

- 不重写 SSE delta-only 协议、`entryIds` 对齐、`:extra:` 语义。
- 不引入虚拟滚动、turn 折叠、新 markdown parser。
- 不把 project 写边界提升为“未登录漏洞”；它是已认证操作者下的边界一致性问题。
- 不在安全补丁里顺手做 UI 重构。
- 日常开发不跑 `next build`；只在集成/发布前用独立 worktree 跑生产构建。

---

## 1. 工作包总览

| 包 | 内容 | 优先级 | 目标版本 | 依赖 |
|---|---|---|---|---|
| **W0** | 合并 v0.8.148 到 large-session 分支，重建 w2/w3/w4 worktree | 必须先做 | 0.8.149 | — |
| **W1** | auth 语义收紧：`enabled:true` 无 hash → **invalid（方案 A）** | P2 | 0.8.149 | W0 |
| **W2** | skeleton 缓存去 `entry` + 字节预算 | P1 | 0.8.149 | W0 |
| **W3** | 项目写/执行边界统一 | P1 | 0.8.149 | W0 |
| **W4** | Windows `C:\` canonicalize | P1 | 0.8.149 | W0 |
| **W5** | `ws` 直接依赖 + pack allowlist | P2 | 0.8.149 | W0 |
| **W6** | `/api/search` 扫描预算 | P2 | 0.8.149 | W0 |
| **W7** | ChatWindow 事件级计时 | P2 | 0.8.149 | W0 |
| **W8** | 错误响应 / internal token / safeStringify | P2 | 0.8.149 | W0 |
| **W9** | messageCount 近似标注 / pending 缓存去重 | P2 | 0.8.149 | W0 |
| **W10** | 死代码与历史功能清理 | 清理 | 0.8.150 | W0 |
| **W11** | 重复逻辑收敛 | 重构 | 0.8.150+ | W0 |
| **W12** | `/smoke` gating 与遗留资源清理 | 清理 | 0.8.150 | W0 |
| **W13** | 测试 / CI / benchmark 汇总 | 随包 | 全程 | 各包 |
| **W14** | 发布 0.8.149 / 0.8.150 | 发布 | — | 全部 |

**建议发布切分**：

- **0.8.149**：W0–W9（行为修复 + 资源/边界/平台/打包），含 W1 方案 A
- **0.8.150**：W10–W12（死代码、重复收敛、smoke gating）

---

## 2. W0：集成 v0.8.148 到 large-session 分支（必须先做）

### 2.1 现状

- `main`：`caf1fb1`（v0.8.148 安全修复）
- `perf/large-session-followup`：`9bf9ce9`（缺少安全修复）
- `perf/skeleton-cache-budget`、`fix/project-cwd-boundary`、`fix/windows-cwd-root`
  三个 worktree 都停在 `9bf9ce9`，是**旧基线**。
- `fix/security-w1` 已合并进 main，可删除对应 worktree。

### 2.2 步骤

1. 在主仓库或独立 worktree 创建集成分支：

```bash
git worktree add /tmp/annovibe-0.8.149 perf/large-session-followup
cd /tmp/annovibe-0.8.149
ln -s /Volumes/data/github/seqyuan/annovibe/node_modules node_modules
git merge main
```

> 已在临时 worktree 验证：`main` 合入 `9bf9ce9` **无冲突**；合并后测试数应为 **336**。

2. 跑集成门禁：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
npm run bench:session-open
```

3. 跑生产构建 + API/UI 冒烟（独立 worktree，不污染主 `.next`）：

```bash
npm run build
npm run test:api
npm run smoke:ui
npm run pack:check
```

4. 合并后：
   - 删除 `fix/security-w1` worktree（历史保留在 main）；
   - 用集成后的分支重建 `w2-skeleton` / `w3-boundary` / `w4-windows` worktree，
     避免继续在 `9bf9ce9` 上开发；
   - 记录新的基线 commit 到本文件或 handoff。

### 2.3 验收

- 合并后的分支同时包含 v0.8.148 的 `lib/auth-config.ts`、`lib/reveal-command.ts`、
  `lib/file-response-security.ts`、`lib/safe-redirect.ts`；
- `npm test` = **336**；
- 构建/API/UI/pack 全绿。

---

## 3. W1：auth 语义收紧（P2 决策项）

### 3.1 现状

`lib/auth-config.ts` 当前逻辑：

```ts
const enabled = parsed.enabled !== false && !!passwordHash;
```

因此 `{"enabled": true}`（无 `passwordHash`）会被视为 `ok` + `enabled: false`，
最终走 open-LAN。`lib/auth-config.test.mjs` 里有一项测试明确锁定了这个行为：

```ts
test("enabled true without a hash does not enforce auth", ...)
```

### 3.2 决策（已锁定：方案 A）

- `enabled === true` 且没有非空 `passwordHash` → `kind: "invalid"`；
- 受保护路由 503；`public` 路径（`/login`、`/api/auth/login`、`/api/auth/status`）仍可达；
- `/api/auth/status` 返回 `authConfigError: true`；
- 登录页提示“配置不完整，请修复或删除 web-auth.json”；
- 更新测试：把原来的“open”测试改成“invalid”。

> `setPassword` 永远写 hash；只有 `enabled:true` 的文件只可能是手工/损坏，
> fail-closed 比 open 更符合 v0.8.148 的安全意图。

### 3.3 测试

- `{"enabled":true}` → invalid；
- `{"enabled":true,"passwordHash":""}` → invalid；
- `{"enabled":true,"passwordHash":"hash"}` → require-cookie；
- `{"enabled":false,"passwordHash":"hash"}` → allow（明确禁用）；
- `{"passwordHash":"hash"}` → require-cookie（现有兼容）。

### 3.4 验收

- 坏配置下 `/api/sessions` 503；
- `/api/auth/status` 返回 `authConfigError: true`；
- 现有 v0.8.148 的 auth 测试按新语义更新。

---

## 4. W2：skeleton 缓存内存（0.8.149 核心）

### 4.1 现状

`lib/session-tail.ts`：

- `skeletonFromParsed()` 把完整 `parsed` 放进 `sk.entry`；
- `rememberSkeleton()` 缓存整个 skeleton 数组；
- `MAX_SKELETON_FILES = 16`；
- 实测 15.4MB / 3000 条普通消息，缓存保留 ≈ 文件大小。

### 4.2 目标

缓存不再保留消息正文；页面正文统一从磁盘 `pread` 回填。

### 4.3 实现步骤

1. `EntrySkeleton` 增加：

```ts
preview?: string;       // 仅用于树/侧栏预览，最多 160 字符
retainedBytes?: number; // 缓存层预算用，可选
```

2. 抽取 `previewFromEntry(entry)`（复用/抽取 `lib/project-tree.ts` 的 `previewFor`），
   只取消息前 160 字符，不保留完整 content。

3. 新增缓存裁剪：

```ts
function stripSkeletonForCache(sk: EntrySkeleton): EntrySkeleton {
  if (!sk.entry) return sk;
  return {
    ...sk,
    entry: undefined,
    deferredBody: true,
    preview: previewFromEntry(sk.entry) ?? sk.preview,
  };
}
```

4. `rememberSkeleton()` 只存裁剪后的数组；当前这次请求仍可用原始
   `read.skeletons` 组装页面（低风险版）：

```ts
const cacheSkeletons = read.skeletons.map(stripSkeletonForCache);
rememberSkeleton(key, { skeletons: cacheSkeletons, ... });
return assembleSkeletonPage(read.skeletons, ...);
```

5. `skeletonsToSdkEntries()` 在 `sk.entry` 缺失时：**保持空 content / 现有 deferred
   占位**，**不要**把 `sk.preview` 写进 message `content`（避免污染
   `buildContextEntries` / compaction 投影）。`preview` 只给 firstMessage / 树预览用。

6. `assembleSkeletonPage()`：

- `source === "skeleton-cache"` 已 `preadPage`，确认页面正文全部从磁盘回填；
- `firstMessage` 回退顺序改为 `loaded entry → sk.preview → "(message)"`；
- 树预览需要文案时读 `sk.preview`，不要伪造 SDK entry 正文。

7. 缓存预算：

```ts
const MAX_SKELETON_BYTES = 8 * 1024 * 1024; // 起始值，按实测调
```

- 同一 `filePath` 新 mtime/size 入缓存时，先删除该路径的旧 key，避免 16 个槽位里
  堆多个版本；
- 淘汰按总 retained bytes + 数量双重限制。

### 4.4 测试

`lib/session-tail.test.mjs` 新增：

1. 3000 条 ≤64KB 消息 → 从缓存取出的 skeleton 中没有任何 `entry`；
2. 缓存 retained bytes < 文件大小 20%（或 < 固定预算）；
3. 同一文件 mtime/size 变化后，缓存中该路径只有一个版本；
4. 页面正文与磁盘内容一致（pread 回填）；
5. `firstMessage` / branch preview 仍然可用。

`scripts/bench-session-open.mjs`：

- 输出并断言 `retainedSkeletonBytes`；
- 不只断言 `bodyBytesParsed` / `maxRetainedBytes`；
- 现有 huge line 测试保持。

### 4.5 验收

- 15.4MB 测试文件缓存 retained bytes 从 ≈15.4MB 降到 **< 1MB**（目标）；
- 冷打开 + Load earlier + 分支树仍正确；
- `npm run bench:session-open` 通过。

### 4.6 回滚

改动集中在 `session-tail.ts` + 测试/bench。若树预览退化，可先恢复 `entry` 缓存但保留
字节预算，分两步走。

---

## 5. W3：项目写/执行边界统一（P1）

### 5.1 现状

`lib/file-access.ts` 守卫 `/api/files`、`/api/file-tree/*`、`/api/file-watch`、
`/api/images/upload`，但以下接口直接使用请求里的 `cwd` / `filePath`：

| 接口 | 行为 |
|---|---|
| `POST /api/skills/install` | 项目 scope 下任意 `cwd` 跑 `npx skills add` |
| `GET/PATCH/DELETE /api/im/project` | 任意目录读写 `.annovibe/im.json`、注册项目 |
| `GET/POST /api/plot-kernels` | 任意 `cwd` 读写 `.pi/warmplot.json` |
| `POST /api/memory/promote` | 向任意 `cwd/MEMORY.md` 追加（可能 symlink） |
| `POST /api/apps`（start） | 任意 `cwd` 启动外部进程 |

### 5.2 统一入口

在 `lib/file-access.ts` 新增：

```ts
export class ProjectAccessDeniedError extends Error {
  readonly code = "PROJECT_ACCESS_DENIED";
}

export async function isProjectCwdAllowed(cwd: string): Promise<boolean> {
  if (!cwd) return false;
  const roots = await getAllowedFileRoots();
  return isExistingFilePathAllowed(cwd, roots);
}

export async function assertProjectWriteAllowed(
  cwd: string,
  targetPaths: string[] = [],
): Promise<void> {
  const roots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, roots)) {
    throw new ProjectAccessDeniedError(cwd);
  }
  for (const target of targetPaths) {
    const exists = existsSync(target);
    const allowed = exists
      ? isExistingFilePathAllowed(target, roots)
      : isNewFilePathAllowed(target, roots);
    if (!allowed) throw new ProjectAccessDeniedError(target);
  }
}
```

> 只取一次 roots，避免每个 target 重复 `listAllSessions()`。

### 5.3 路由接入

| 路由 | 改动 |
|---|---|
| `app/api/skills/install/route.ts` | `scope === "project"` 时，在 `spawnNpx` 之前校验 cwd；global 不校验 |
| `app/api/im/project/route.ts` | GET/PATCH/DELETE 都校验 cwd；写 `.annovibe/im.json` 时校验目标 |
| `app/api/plot-kernels/route.ts` | GET/POST 校验 cwd；写 `.pi/warmplot.json` 时校验目标 |
| `app/api/memory/promote/route.ts` | 校验 cwd 与 `MEMORY.md` 目标（existing/new 分别判断） |
| `app/api/apps/route.ts` | start 前校验 cwd；`assertProjectFile` 继续保证 file 在 cwd 内 |

统一错误：

```ts
if (error instanceof ProjectAccessDeniedError) {
  return NextResponse.json({ error: "Access denied" }, { status: 403 });
}
```

### 5.4 测试

`scripts/api-smoke.mjs` 增加（使用 `mkdtemp` 且不注册的目录）：

1. `POST /api/skills/install` `{scope:"project", cwd: outside, package:"..."}` → 403，
   且不启动 npx；
2. `PATCH /api/im/project` outside → 403；
3. `POST /api/plot-kernels` outside → 403；
4. `POST /api/memory/promote` outside → 403；
5. `POST /api/apps` start outside → 403；
6. 正常已注册项目 cwd 的轻量 GET/写路径仍可用。

### 5.5 验收

- 五个入口 outside root 全部 403；
- 正常项目流程不回归；
- 不使用 `startsWith` 手写检查。

### 5.6 备注

`POST /api/projects` / `/api/projects/browse` 仍允许用户选择任意目录并注册，这是设计；
校验发生在“已注册/已允许”的根上。

---

## 6. W4：Windows `C:\` 盘根修复（P1）

### 6.1 实现

`lib/session-paths.ts` 当前：

```ts
const resolved = resolve(trimmed);
if (resolved.length > 1 && (resolved.endsWith("/") || resolved.endsWith("\\"))) {
  return resolved.slice(0, -1);
}
```

改为：

```ts
import { parse, resolve } from "path";

export function stripTrailingSeparators(resolved: string, root: string): string {
  if (resolved === root) return resolved;
  return resolved.replace(/[/\\]+$/, "");
}

export function canonicalizeCwd(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  const resolved = resolve(trimmed);
  return stripTrailingSeparators(resolved, parse(resolved).root);
}
```

### 6.2 测试

新增 `lib/session-paths.test.mjs`：

- `stripTrailingSeparators("/", "/")` → `/`
- `stripTrailingSeparators("/a/", "/")` → `/a`
- `stripTrailingSeparators("C:\\", "C:\\")` → `C:\`
- `stripTrailingSeparators("C:\\a\\", "C:\\")` → `C:\a`
- `stripTrailingSeparators("\\\\server\\share\\", "\\\\server\\share\\")` → 保留根

> CI 跑 Linux，`canonicalizeCwd` 的 Windows 分支不能直接触发；用纯函数覆盖盘根语义，
> 并在 Windows 本地做一次手工验证（`C:\`、`D:\`、含空格路径）。

### 6.3 验收

- `C:\` 不再变成 `C:`；
- POSIX `/` 不变；
- 现有 path-security 测试通过；
- Windows 项目注册/会话列表/文件权限冒烟一次。

---

## 7. W5：`ws` 直接依赖（P2）

### 7.1 现状

`bin/annovibe-im-gateway.js` 与 `lib/im/wecom.ts` 使用 `ws`，但 `package.json` 没有
直接依赖；目前靠 `@earendil-works/pi-ai` → `openai` 的传递提升。

### 7.2 步骤

1. `npm install ws@^8.22.0 --save`（版本以当前 lock 为准）；
2. `scripts/check-npm-pack.mjs` 的 `ALLOWED_RUNTIME_DEPENDENCIES` 加 `"ws"`；
3. 如 W10 删除 `lib/im/wecom.ts`，确认 `@types/ws` 是否还需要（gateway 是 JS，
   不需要类型）；若不需要则从 devDependencies 删除；
4. 在 `package-lock.json` 中确认 `node_modules/ws` 仍是顶层依赖。

### 7.3 验收

- `npm ls ws` 显示为顶层依赖；
- `npm run build` + `npm run pack:check` 通过；
- gateway 在干净 `npm install` 后可启动（至少本地 fixture 验证）。

---

## 8. W6：`/api/search` 扫描预算（P2）

### 8.1 现状

`app/api/search/route.ts` 遍历所有 session，每个 `getSessionEntries()` 全量解析；
无字节/时间预算，622 个会话时可能长时间占用事件循环。

### 8.2 实现

新增 `lib/search-budget.ts`：

```ts
export const MAX_SEARCH_SESSIONS = 200;
export const MAX_SEARCH_MS = 2000;
export const MAX_SEARCH_FILE_BYTES = 20 * 1024 * 1024;

export function shouldStopSearch(input: {
  startedAt: number;
  now: number;
  scannedSessions: number;
  maxMs?: number;
  maxSessions?: number;
}): boolean;
```

`app/api/search/route.ts`：

- `scope=current` 时仍限制当前 cwd 的会话数（或至少时间预算）；
- 每轮检查时间；超时 `truncated = true`；
- 文件 `stat.size > MAX_SEARCH_FILE_BYTES` 时跳过（`scope=current` 可放宽，但仍受时间）；
- 响应增加：

```json
{
  "results": [],
  "totalMatches": 0,
  "truncated": true,
  "scannedSessions": 200,
  "skippedLarge": 3
}
```

### 8.3 测试

- `lib/search-budget.test.mjs`：时间/会话数边界；
- 手工：大会话 fixture 下稀有 query 应在 ~2s 内返回并标记 `truncated`；
- UI `ConversationSearch` 展示截断提示（如已存在）。

### 8.4 验收

- 一次搜索不会长时间占满事件循环；
- 结果按最新优先，截断有提示。

---

## 9. W7：ChatWindow 事件级计时（P2）

### 9.1 现状

`components/ChatWindow.tsx` 包装 `handleAgentEventRef`，但
`hooks/useAgentSession.ts` 每次 render 都把 ref 写回原始 handler；包装函数只活到
下一次 render。`agentRunning` effect 仍能设 `runStartedAt`，所以计时不完全死，
但事件级精确起停失效。

### 9.2 实现（推荐）

把 `runStartedAt` 收进 `useAgentSession`：

```ts
const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
```

在 `handleAgentEvent` 顶部（或 `reduceAgentEvent` 的 effect）维护：

```ts
if (event.type === "prompt_admitted" || event.type === "agent_start") {
  setRunStartedAt(Date.now());
}
if ((event.type === "agent_end" && event.willRetry !== true) || event.type === "agent_settled") {
  setRunStartedAt(null);
}
```

返回 `runStartedAt`；`ChatWindow` 删除本地 state、`origHandler` 包装 effect，改用 hook 值。

### 9.3 备选

最小改动：删除 ChatWindow 包装 effect，保留 `agentRunning` effect；接受事件级精确
起停的损失，并在注释中记录。

### 9.4 验收

- StreamingStatusBar 计时在运行/结束/retry/settled 时正确；
- 不再有 ref 被每帧覆盖的隐式失效；
- UI 冒烟无 pageerror。

---

## 10. W8：错误响应与安全一致性（P2）

### 10.1 `/api/agent/[id]/events`

启动失败时不再返回：

```ts
return new Response(`Failed to start agent: ${error}`, { status: 500 });
```

改为 `apiErrorResponse(error, { context: "GET /api/agent/[id]/events" })`；如果流已开始，
继续用 SSE error 事件。

### 10.2 `/api/sessions/[id]/auto-name`

`errorDetail(error)` 直接返回 500，改为：

```ts
return apiErrorResponse(error, { context: "POST /api/sessions/[id]/auto-name" });
```

“session closed” 409 可 `expose: true`；其他 500 只给通用消息。

### 10.3 `/api/internal/runtime`

手写 `===` 改为 `hasInternalToken(request)`（constant-time），并复用
`api-error.ts` 的 401/403 语义。

### 10.4 `safeStringify` 关闭标记

`lib/safe-json.ts` 的 `close` 任务目前从 `out` 数组回扫找配对括号，深树兜底路径是
O(n²)。改为：

```ts
type Task =
  | { t: "val"; v: unknown }
  | { t: "sep" }
  | { t: "key"; k: string }
  | { t: "close"; token: "]" | "}" };
```

入栈时带上 `closeToken`，`close` 直接 `out.push(task.token)`，不再回扫。

### 10.5 测试

- 深树（2000/5000 层）序列化输出与 `JSON.stringify` 一致；
- 500 响应不含路径/模块名；
- `ANNOVIBE_VERBOSE_ERRORS=1` 时才出现 `detail`；
- internal runtime 无 token / 错误 token / 正确 token。

---

## 11. W9：messageCount 与 pending 缓存（P2）

### 11.1 messageCount 近似标注

`lib/session-reader.ts` 的 `listSessionsFast` 只统计头部 5KB（`countMessageMarkers(headText)`），
长会话侧栏 “N msgs” 会严重偏小。

实现：

- `SessionInfo` 增加 `messageCountApproximate?: boolean`；
- 从 head 计数时设为 `true`；
- `components/SessionTreeItem.tsx` 显示 `~N msgs` 或 tooltip；
- 如果后续从 skeleton/entries 得到精确值，再设为 `false`。

### 11.2 pending 缓存去重

`lib/session-message-cache.ts` 的 `prependCachedMessages` 只对 `existingIds` 去重，
不把新加入的 `eid` 写回集合。补：

```ts
if (eid && !existingIds.has(eid)) {
  existingIds.add(eid);
  newMessages.push(...);
  newEntryIds.push(eid);
}
```

并加单测覆盖同页重复 id。

### 11.3 验收

- 长会话显示近似值，不再伪装成精确数字；
- 同页重复 entryId 不会让缓存计数膨胀；
- 现有 session-window 测试通过。

---

## 12. W10：死代码与历史功能清理（0.8.150，独立 PR）

### 12.1 删除前检查

每个候选：

```bash
rg -n "ModuleName|module-file" --glob '!node_modules' --glob '!.next' .
```

确认无静态/动态/字符串 import，无 scripts/docs/CI 引用；对外 API 先确认合同。

### 12.2 第一批（仓库内确认无引用）

| 文件/符号 | 行数 | 处理 |
|---|---:|---|
| `components/ProjectContext.tsx` | 252 | 删除 |
| `components/ToolPanel.tsx` | 143 | 删除组件；`ToolEntry` 移到 `lib/types.ts` 或 `lib/tool-presets.ts`，更新 `useAgentSession` 的 `import type` |
| `hooks/useStreamSnapshot.ts` | 32 | 删除 |
| `lib/im/wecom.ts` | 342 | 删除 TS 副本；gateway JS 保留 |
| `lib/im/reply-clean.ts` | 25 | 删除；gateway 保留 |
| `lib/im/cancel-commands.ts` | 33 | 删除；gateway 保留 |
| `app/api/default-cwd/route.ts` | 23 | 删除；`~/pi-cwd-*` 兼容逻辑保留（旧目录） |
| `lib/projects.ts` `setProjectHidden` | — | 删除 setter；`hidden` 字段保留只读兼容，或补 API |
| `lib/widget-prompt.ts` `hasVisualizationIntent` / `withVisualizationHarness` | — | 删除 |
| `lib/agent-event-model.ts` `needsCompletedMessage` | — | 或让 hook 真正使用；不要留测试专用双实现 |
| `lib/session-reader.ts` `listSessionsByCwds` | — | 删除 |
| `lib/session-list-cache.ts` `invalidateSessionListCache` | — | 删除 legacy alias |
| `lib/session-index-watch.ts` `getLatestRevision` / `isWatchDegraded` | — | 删除或暴露诊断 |
| `lib/file-access.ts` `getAdditionalAllowedRoots` / `invalidateAllowedFileRoots` / `isFilePathAllowed` | — | 删除未使用；`allowFileRoot` 保留 |
| `lib/auth.ts` `disableAuth` | — | 删除或接 CLI |
| `lib/brand.ts` `LEGACY_APP_COMMAND` | — | 删除 |
| `lib/types.ts` `SessionHeader` / `RpcSessionState` | — | 删除 |
| `components/ToolCallContent.tsx` `ToolCallExpandedContent` | — | 删除或接 UI |
| `components/file-tree/cache.ts` `indexNodes` / `getParentPath` | — | 删除 |

### 12.3 第二批（需确认外部合同）

- `app/api/plot-kernels/status/route.ts` + `stop/route.ts` + `lib/plot-kernel-status.ts`
- `lib/visualization-harness.md` seed/打包
- `public/next.svg` / `vercel.svg` / `window.svg`
- `tailwind.config.ts`

处理建议：

- **plot-kernels**：仓库内无前端消费者；`kernel-lite-core` 已负责 idle timeout。若确认
  没有外部监控/脚本调用，删除路由和 lib；若有，保留并标记 deprecated，在 docs 登记。
- **visualization-harness**：停止在 `bin/pi-web.js` seed；保留
  `isVisualizationHarness` 跳过逻辑以兼容老用户 HARNESS.md；从 `package.json` `files`
  和 `scripts/check-npm-pack.mjs` 的 REQUIRED_FILES 移除。
- **public svg**：`file.svg` / `globe.svg` 被 `app/smoke/page.tsx` 使用；若 W12 保留
  smoke，则保留；`next/vercel/window` 删除。
- **tailwind.config.ts**：Tailwind v4 没有 `@config` 引用，删除后用生产构建验证样式。

### 12.4 验收

- `tsc` / lint / `npm test` 全绿；
- 生产构建 + `pack:check` 通过；
- 手测：会话列表、文件树、模型配置、Skills、IM、plot kernels 配置；
- 不把删除 `plot-kernels/status|stop` 与安全补丁放同一 PR。

---

## 13. W11：重复逻辑收敛（0.8.150+，可分批）

> 按 `docs/component-split-plan.md` 的原则：状态互斥、单入口、公开 API 不变、每步可回归。

### 13.1 `useMediaQuery` / `useIsMobile`

新增 `hooks/useMediaQuery.ts`，统一断点 `max-width: 768px`：

- 替换 `AppShell` / `ChatWindow` / `ChatInput` / `MessageViewParts` 四处实现；
- ChatWindow 从 767 调到 768 的一像素行为变化在 PR 描述注明。

### 13.2 配置面板 primitives

新增 `components/ui/SettingsPrimitives.tsx`：

- `Toggle` / `Field` / `EmptyState`；
- `lib/format.ts`：`formatBytes` / `formatDuration` / `shortenPath` / `clamp`；
- 替换 `SettingsDialog`、`SessionsConfig`、`TOTPConfig`、`SkillsConfig`、
  `ModelsConfig`、`PlotKernelsConfig`、`ProjectImPanel`、`ToolsPanel`、`FileExplorer`、
  `FileViewerParts` 等重复实现。

### 13.3 `useFloatingWindow`

新增 `hooks/useFloatingWindow.ts`，从 `FilePreviewWindow` / `InteractiveAppModal` 抽：

- bounds / drag / resize / maximize / viewport clamp；
- 两个组件保留各自的 header/关闭/状态逻辑。

### 13.4 `useAgentSession` 抽取

新增 `lib/pending-local-messages.ts`：

```ts
export function reconcilePendingLocalMessages(input: {
  messages: AgentMessage[];
  pending: Map<string, PendingLocalMessage>;
  sessionId: string;
  entryIds: string[];
  now: number;
}): { displayMessages: AgentMessage[]; persistedCounts: Map<string, number> };
```

把 `loadSession` / `loadContext` 中重复的确认/过期/展示逻辑收进纯函数；再抽
`buildDocumentAppendix` / `buildOutgoingUserMessage`，让 `handleSend` / `handleSteer` /
`handleFollowUp` 共用。

> `handleSteer` / `handleFollowUp` 的 `[steer]` 前缀与 confirmKey 语义先做真实会话验证，
> 不要凭猜测改确认逻辑。

### 13.5 消息相等语义

- `messagesMatch` 只保留一份（`lib/agent-event-model.ts` 或 `lib/message-equality.ts`）；
- `useAgentSession` / `completion-overlay` 复用；
- `sameMessageShape` 保持独立（身份复用）；
- `completionOverlayKey` 保持独立；
- 删除 `needsCompletedMessage` 或让 hook 真正使用。

### 13.6 skills 输出解析

新增 `lib/skill-install-output.ts`：`cleanAnsi` / `tailOutput` /
`isSuccessfulInstall` / `formatInstallFailure` / 可选 `progressEvents`；
`install` 与 `update` 路由复用，加单测覆盖 ANSI/quota/timeout/success。

### 13.7 Shiki runtime

新增 `lib/shiki-runtime.ts`：`getShikiModule` / `normalizeLanguage` / alias 表；
`lib/shiki-highlighter.ts` 与 `lib/streamdown-shiki-plugin.ts` 复用，去掉两份
`bundledLanguages` 遍历与 alias 缓存。

### 13.8 atomic write 统一

扩展 `lib/atomic-file.ts`：

```ts
export function writeFileAtomicSync(path: string, contents: string, options?: { mode?: number }): void;
```

替换 `session-meta-store` / `session-projection-cache` / `projects` / `annovibe-settings`
的自写 temp+rename；凭据继续 0600。

### 13.9 小合并

- `/api/soul` 与 `/api/harness` → `lib/context-file-route.ts` helper；
- `directoryExists` → `lib/fs-utils.ts`；
- `normalizeProvider` → `lib/model-scope.ts` / provider 工具；
- `sessionIdFromPath` → `lib/session-paths.ts`；
- 先抽 `retryAfterMs`，更大的 `stable*Snapshot` 合并延后。

### 13.10 验收

- 每个子项独立 PR，`tsc` / lint / test / UI smoke 通过；
- 不改变公开 API / 视觉行为（除明确的断点 1px）。

---

## 14. W12：`/smoke` gating 与遗留资源（0.8.150）

### 14.1 gating

新增 `app/smoke/layout.tsx`：

```ts
import { notFound } from "next/navigation";
export default function SmokeLayout({ children }: { children: React.ReactNode }) {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") notFound();
  return children;
}
```

`app/api/smoke/prompt-admission/route.ts` 同样检查 env，未启用返回 404。

CI 启动 smoke server 时设置：

```yaml
env:
  ANNOVIBE_ENABLE_SMOKE: "1"
```

同时把 `app/smoke/page.tsx` 里的
`REPO_ROOT = "/Volumes/data/github/seqyuan/annovibe"` 改为：

```ts
const REPO_ROOT = process.env.ANNOVIBE_SMOKE_REPO_ROOT ?? process.cwd();
```

### 14.2 验收

- 生产用户访问 `/smoke` → 404；
- CI 设置 env 后 33/33 smoke 继续通过；
- 构建产物不再硬编码本机路径。

---

## 15. W13：测试 / CI / benchmark 汇总

### 15.1 新增单测

| 测试 | 覆盖 |
|---|---|
| `lib/session-tail.test.mjs` | 缓存无 entry、retained bytes、同路径单版本 |
| `lib/session-paths.test.mjs` | `C:\`、`/`、UNC 根 |
| `lib/search-budget.test.mjs` | 时间/会话数预算 |
| `lib/safe-json.test.mjs` | 深树 + close token |
| `lib/session-message-cache.test.mjs` | prepend 同页去重 |
| `lib/pending-local-messages.test.mjs` | 确认、过期、展示 |
| `lib/skill-install-output.test.mjs` | ANSI/quota/timeout/success |
| `lib/auth-config.test.mjs` | `enabled:true` 无 hash 的新语义（若 W1 选 A） |
| `lib/format.test.mjs` | 字节/时长格式化 |

### 15.2 API smoke

`scripts/api-smoke.mjs`：

- 五个 outside-root 写/执行入口 → 403；
- SVG `type=read` / `raw=1` header 断言（若尚未加）；
- `/api/internal/runtime` token 三态；
- 如 W1 选 A：坏 `enabled:true` 配置 → 503。

### 15.3 UI smoke

`scripts/ui-smoke.mjs`：

- 文件树 SVG 预览仍显示（`<img>`）；
- smoke gating 后的 CI env；
- 设置面板 primitives 替换后无视觉回归（现有检查覆盖）。

### 15.4 bench

`scripts/bench-session-open.mjs`：

- `retainedSkeletonBytes`；
- 同路径多 mtime 只保留一个版本；
- 缓存淘汰后总保留字节不超过预算。

---

## 16. W14：发布 0.8.149 / 0.8.150

### 16.1 0.8.149（行为修复）

包含：W0 + W1（若选 A）+ W2 + W3 + W4 + W5 + W6 + W7 + W8 + W9。

步骤：

1. 在集成分支（已合入 main）完成所有改动；
2. `tsc` / lint / test / audit；
3. 生产构建 + `test:api` + `smoke:ui` + `bench:session-open` + `pack:check`；
4. 合并到 `main`（tag commit 必须是 origin/main 祖先）；
5. 更新 `CHANGELOG.md` 顶部：
   - skeleton 缓存去正文 + 字节预算
   - 项目写边界统一
   - Windows 盘根
   - `ws` 直接依赖
   - search 预算
   - ChatWindow 计时
   - 错误响应 / safeStringify / messageCount / pending 去重
   - 测试数（预计 336 + 新增）
6. bump `package.json` / `package-lock.json` 到 `0.8.149`；
7. 用 release 流程提交、打 annotated tag、push main + tag；
8. 等 `release-preflight` / `npm-publish` 成功，确认 `npm view @seqyuan/annovibe dist-tags` 为 0.8.149。

### 16.2 0.8.150（清理/收敛）

包含：W10 + W11 + W12（+ W1 若延后）。

步骤同上；changelog 只写“删除未使用模块、统一重复实现、smoke gating”，不要与 0.8.149
的行为修复混写。

### 16.3 发布前门禁

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
npm audit --omit=dev --audit-level=low

npm run build
npm run pack:check
npm run test:api
npm run smoke:ui
npm run bench:session-open
```

> 只在独立 worktree 跑生产构建，避免污染主工作区的 `.next/dev`。
> 发布后检查 `npm dist-tags`；多 tag 推送时按 AGENTS 的规则串行处理。

---

## 17. 分支与 worktree 清理

- `main`：`caf1fb1`（v0.8.148）
- `fix/security-w1`：已合并，worktree 可删除
- `perf/large-session-followup`：先合并 main，再作为 0.8.149 基线
- `perf/skeleton-cache-budget` / `fix/project-cwd-boundary` / `fix/windows-cwd-root`：
  目前都在 `9bf9ce9`，**旧基线**；W0 后重建或 rebase
- `.cursor/` 是本地未跟踪目录，不要提交

建议 W0 完成后：

```bash
# 删除已合并的 security worktree
git worktree remove /Volumes/data/github/seqyuan/annovibe-w1-security

# 用集成后的分支重建 w2/w3/w4
git worktree remove /Volumes/data/github/seqyuan/annovibe-w2-skeleton
git worktree add /Volumes/data/github/seqyuan/annovibe-w2-skeleton perf/skeleton-cache-budget
# 同上 w3/w4
```

---

## 18. 明确不要做的事

- 不在安全补丁 PR 里顺手重构 `useAgentSession` 或删除死代码。
- 不把 W3 写边界说成“未登录漏洞”。
- 不把 ChatWindow 计时提升到 P0；`agentRunning` effect 仍能保证基本计时。
- 不在 `next.config.ts` 加全局 `default-src` / `script-src`（会破坏 widget/theme）。
- 不删除 `plot-kernels/status|stop` 或 `lib/im/wecom.ts` 之前跳过外部合同检查。
- 不改变 SSE delta-only、`entryIds` 对齐、`:extra:` 语义。
- 不用 `npm run release`；发版走 tag-triggered workflow + release 流程。

---

## 19. 交付清单（可直接勾选）

- [x] W0 合并 v0.8.148 到 large-session 分支（`017e48f`）；`tsc`/lint/test=336 绿（build/API/UI/pack 留给发版）
- [x] W1 auth 方案 A（`83f6218`）
- [x] W2 skeleton 缓存 `entry` 裁剪 + 字节预算 + bench（`c65dba1`；~15.5MB → ~1.06MB retained）
- [x] W3 `authorizeProjectCwd` 接入五个写/执行入口（`7e77538`；outside-root api-smoke 待 build）
- [x] W4 Windows 盘根修复 + 纯函数测试（`16d2f97`）
- [x] W5 `ws` 直接依赖 + pack allowlist（`aabd4f6`）
- [x] W6 search 扫描预算 + 响应字段（`b156d6b`）
- [x] W7 ChatWindow `runStartedAt` 收进 hook（`e058c57`）
- [x] W8 events/auto-name/internal token/safeStringify（`56e7f4f`）
- [x] W9 messageCount 近似 + pending 去重（`e1a31ae`）
- [ ] W10 死代码第一批删除；第二批外部合同确认（→ 0.8.150）
- [ ] W11 useMediaQuery / primitives / floating window / pending / Shiki / atomic（→ 0.8.150）
- [ ] W12 smoke gating + legacy seed 清理（→ 0.8.150）
- [x] W13 发版前补：`npm run build` + `test:api` 26/26 + `smoke:ui` 33/33 + `pack:check`（outside-root 403 未进 api-smoke，属已知缺口）
- [x] W14 发布 **0.8.149**（`main` = `e8cbd71`，tag `v0.8.149`，npm `latest`）；0.8.150 清理版仍待做
