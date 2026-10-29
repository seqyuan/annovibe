# AnnoVibe 全面 Review v3：修复施工方案（2026-10-29）

> **v1**：`docs/plans/2026-10-29-comprehensive-review.md`（初审，未改代码）
> **v2**：`docs/plans/2026-10-29-comprehensive-review-v2.md`（审稿人复审裁决）
> **v3**：本文。把 v1 的问题清单和 v2 的严重度裁决落成**可执行的施工图**：
> 工作包、文件级步骤、代码方向、测试、验收、回滚与 PR 顺序。
>
> 审查对象：当前工作区（含未提交的 large-session 改动）。
> 代码基线：`0.8.147`，pi SDK `1.4.0`，Next `16.4.3`。
> 行号以审查时工作区为准，后续改动可能漂移。
> 本文只给方案，**不要求本次会话直接改实现代码**。

---

## 0. 决策、范围与原则

### 0.1 本文采用 v2 的裁决

| 项目 | 采用的严重度 / 结论 |
|---|---|
| `reveal` 命令注入 | **P0**，先修 |
| auth 配置损坏 fail-open | **P0**，先修 |
| SVG/HTML 同源打开 | **P1**，与 P0 同批或紧随 |
| 项目写边界不一致 | **P1**，但**不与 P0 混排**；是已认证操作者下的边界一致性问题 |
| Windows `C:\` | **P1** |
| skeleton 缓存整文件进堆 | **P1**，large-session 方向第一优先 |
| ChatWindow 事件拦截器 | **P2**，计时不会完全死掉，坏的是事件级精确起停 |
| `ws` 直接依赖 / login redirect / 其他 | **P2**，redirect 可搭安全补丁车 |
| 死代码、重复实现 | 成立，但**单独 PR**，不挡安全补丁，也不作为 large-session 合并前置 |

### 0.2 范围

**做**：

- 安全边界修复：reveal、auth、SVG/HTML、login redirect。
- 大会话资源：skeleton 缓存字节预算、bench 断言；可选 search 扫描预算。
- 写边界统一：`authorizeProjectCwd` 与五个项目写/执行入口。
- Windows `canonicalizeCwd`。
- P2 可靠性：`ws` 依赖、ChatWindow 计时、错误响应、`safeStringify`、messageCount 标注。
- 死代码清理与重复逻辑收敛（分批）。

**不做 / 不在本计划内**：

- 不重写 SSE 协议、`entryIds` 对齐、Fork/Continue 语义。
- 不引入虚拟滚动、turn 折叠、新的 markdown parser。
- 不把 project 写边界问题升级成 P0，也不把它与安全补丁捆在一批。
- 不把死导出清理作为 large-session 改动合并的前置条件。
- 不删除 `plot-kernels/status|stop` 或 `lib/im/wecom.ts` 之前，必须先确认仓库外调用合同。
- 日常开发不跑 `next build`；生产构建只在发布/CI 冒烟前跑。

### 0.3 工作包与依赖

```
W0 基线冻结
  │
  ├─ W1 安全热修（P0/P1）──────────────┐
  │                                   │
  ├─ W2 大会话资源（P1）                │
  │                                   │
  ├─ W3 写边界（P1）                    │
  ├─ W4 Windows cwd（P1）               │
  │                                   │
  ├─ W5 P2 可靠性 ─────────────────────┤
  │                                   │
  └─ W6 死代码（独立）                  │
      W7 重复收敛（独立，不挡发布）      │
                                      ▼
                               W8 测试/CI 汇总
                                      │
                                      ▼
                               W9 发布前校验
```

**PR 顺序**（与 v2 一致）：

1. `fix(security): reveal + auth fail-closed + svg/html + redirect`
2. `perf(session): bound tail skeleton cache + search budget`
3. `fix(boundary): authorize project cwd + windows root + ws + errors`
4. `chore(dead-code): remove unused modules/exports`
5. `refactor(shared): media query / controls / floating window / pending messages`
6. `chore(smoke): gate smoke routes`（可并入 4 或单独）

---

## 1. W0：基线冻结与执行约束

### 1.1 先处理当前未提交改动

当前工作区有 large-session 未提交改动（`session-tail.ts`、`session-window.ts`、
`useAgentSession.ts`、`sessions/[id]/route.ts` 等）。建议：

1. 先在当前分支完成 large-session 的收尾提交，或至少建立一个临时分支作为基线；
2. 记录 `git rev-parse HEAD` 与 `git status --short` 到本文附录；
3. 后续每个工作包从该基线开独立分支，避免安全补丁和 large-session 改动混在一起。

### 1.2 每个 PR 的固定门禁

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

涉及 API 的 PR 再加：

```bash
npm run build                      # 仅在需要跑 API/UI smoke 时
npm run test:api
npm run smoke:ui
```

涉及 session 尾部/大会话的 PR 再加：

```bash
npm run bench:session-open
npm run bench:sessions -- --agent-dir <fixture> --cwd <cwd> --cold
```

### 1.3 提交粒度

- 每个工作包一个 commit/PR；安全补丁内部可按 task 分 commit。
- 测试与实现同 commit，避免“先删测试再修”。
- 不在安全 PR 里顺手重构 UI，不放大 review 面。

---

## 2. W1：安全热修（P0/P1）

### 2.1 Task 1.1 — `reveal` 命令注入（P0）

**文件**：

- `app/api/file-tree/reveal/route.ts`
- 新增 `lib/reveal-command.ts`（纯函数，便于单测）
- 新增 `lib/reveal-command.test.mjs`

**实现方向**：

把平台命令构造抽成纯函数：

```ts
export interface RevealInvocation {
  command: string;
  args: string[];
}

export function buildRevealInvocation(
  platform: NodeJS.Platform,
  targetPath: string,
  isDir: boolean,
): RevealInvocation {
  if (platform === "darwin") {
    return isDir
      ? { command: "open", args: [targetPath] }
      : { command: "open", args: ["-R", targetPath] };
  }
  if (platform === "win32") {
    // explorer.exe /select,<path>；路径含空格时由 argv 保持为单参数
    return { command: "explorer", args: ["/select,", targetPath] };
  }
  // Linux：打开所在目录
  return { command: "xdg-open", args: [isDir ? targetPath : dirname(targetPath)] };
}
```

路由改为：

```ts
import { execFile } from "child_process";
import { promisify } from "util";
const execFileAsync = promisify(execFile);

const { command, args } = buildRevealInvocation(process.platform, targetPath, isDir);
await execFileAsync(command, args);
```

**关键点**：

- 删除 `exec`、删除所有 shell 字符串拼接；
- `dirname` 只用于 Linux 的目录打开，不把路径拼进命令；
- 保留现有 `existsSync` + `isExistingFilePathAllowed` 校验；
- Windows 的 `explorer` 行为需在真实 Windows 上验证一次（W0 备注）。

**测试**：

- `buildRevealInvocation("darwin", "/tmp/a b.rds", false)` → `{open, ["-R", "/tmp/a b.rds"]}`；
- 目录 → `{open, ["/tmp/a b"]}`；
- 文件名含 `"`、`$()`、反引号、`; rm -rf /` 时，这些字符只出现在 `args`，`command` 不变；
- `win32` / `linux` 映射；
- 断言路由文件不再出现 `exec(`（可用 grep 作为 CI 检查，或在测试里读源码，不强制）。

**验收**：

- `rg 'exec\(' app/api/file-tree/reveal/route.ts` 无结果；
- 单测通过；
- 手动：含引号文件名的 Reveal 不产生额外命令。

**回滚**：单文件；直接 revert。

---

### 2.2 Task 1.2 — auth 配置 fail-closed（P0）

**文件**：

- 新增 `lib/agent-dir.ts`（可选，见 W7）
- 新增 `lib/auth-config.ts`
- `proxy.ts`
- `lib/auth.ts`
- 新增 `lib/auth-config.test.mjs`

**状态模型**：

```ts
export type AuthConfigState =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; config: AuthConfig; enabled: boolean; passwordHash?: string };

export function readAuthConfigState(agentDir?: string): AuthConfigState;
```

规则：

| 状态 | proxy 行为 |
|---|---|
| `missing` | 未配置密码，按现有 open-LAN 流程放行 |
| `invalid` | **fail closed**：API 返回 503 JSON，页面返回 503 文本；日志记录具体错误 |
| `ok` + `enabled: false` | 明确禁用，放行 |
| `ok` + `enabled: true` + hash | 正常 cookie 校验 |

**实现细节**：

- `readAuthConfigState` 只在 `JSON.parse`/`readFileSync` 失败时返回 `invalid`；
- `proxy.ts` 删除本地 `getAuthConfig`，改用 `readAuthConfigState`；
- `lib/auth.ts` 删除本地 `getAuthConfig`，统一调用；
- `isAuthEnabled()` 只在 `ok && enabled` 时返回 true；
- `/api/auth/status` 返回：

```json
{ "authEnabled": true, "authConfigError": false }
```

`invalid` 时 `authEnabled: true`、`authConfigError: true`（避免 UI 误以为可以无密码进入）；
登录接口会因 `verifyPassword()` 返回 false 而拒绝。

**注意**：

- `writePrivateFileAtomicSync` 已大幅降低“截断”概率；本修复主要覆盖手工改坏、权限错误、
  旧版本遗留文件；
- 匿名公开路径（`/api/auth/status`、`/api/auth/login`）仍可按 `classifyApiPath` 放行；
  但 `invalid` 时登录应直接 503 或 401，不要给“密码错误”的误导信息。

**测试**：

- 临时 `agentDir` 写入坏 JSON → `invalid`；
- 目录不可读（chmod 000，仅 POSIX，测试可跳过）→ `invalid`；
- 不存在 → `missing`；
- `enabled:false` → `ok` 且 `enabled:false`；
- `enabled:true` + hash → `ok` 且 `enabled:true`。

**验收**：

- 把 `web-auth.json` 写成 `{`，请求 `/api/sessions` 返回 503/401，而不是 200；
- 缺失文件仍保持现有 open-LAN 行为；
- `tsc`/lint/test 通过。

**回滚**：新增模块 + 两个调用点；可单独 revert。

---

### 2.3 Task 1.3 — SVG/HTML 同源文档安全响应（P1）

**文件**：

- `app/api/files/[...path]/route.ts`
- 新增 `lib/file-response-security.ts`
- 新增 `lib/file-response-security.test.mjs`

**问题回顾**：`/api/files` 对 `image/svg+xml` 走 `streamFile`，SVG 作为同源顶层
文档打开时可执行脚本；`raw=1` 的 HTML 同理。

**实现方向**：

```ts
export function needsDocumentSandbox(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return lower.startsWith("image/svg+xml")
    || lower.startsWith("text/html")
    || lower.startsWith("application/xhtml+xml");
}

export function applyDocumentSandbox(headers: Headers, contentType: string): void {
  if (!needsDocumentSandbox(contentType)) return;
  headers.set(
    "Content-Security-Policy",
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  );
  headers.set("X-Content-Type-Options", "nosniff");
}
```

在 `streamFile()` 返回前对需要的内容类型应用；对 `raw=1` 的 svg/html 额外加：

```ts
headers.set("Content-Disposition", "attachment");
```

**注意**：

- `type=read` 的 SVG 仍要能作为 `<img>` 显示；CSP 对子资源通常不生效，但不要加
  `attachment`，否则可能影响图片预览；
- `raw=1` 是“下载/裸看”语义，`attachment` 合理；
- 不要加全局 `default-src 'none'` 到 `next.config.ts`（会破坏 widget/theme，见 AGENTS）；
  只在这个路由的文档响应上加。

**测试**：

- 纯函数：`image/svg+xml`、`text/html`、`text/plain`、`image/png` 的
  `needsDocumentSandbox`；
- API smoke/手动：`curl -I '/api/files/.../x.svg?type=read'` 含 CSP sandbox；
  `...&raw=1` 含 `Content-Disposition: attachment`；
- UI smoke：文件树里的 SVG 预览仍正常（`<img>`）。

**验收**：

- 顶层打开 SVG 不执行脚本（可在 smoke fixture 放一个写 `document.title` 的 SVG，
  断言标题不变）；
- PNG/PDF/文本预览不受影响。

**回滚**：单文件 + 纯函数；可 revert。

---

### 2.4 Task 1.4 — login redirect 白名单（P2，搭车）

**文件**：

- `app/login/page.tsx`
- 新增 `lib/safe-redirect.ts`
- 新增 `lib/safe-redirect.test.mjs`

```ts
export function safeRedirectTarget(value: string | null | undefined, fallback = "/"): string {
  if (!value) return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (value.includes("\\")) return fallback;
  return value;
}
```

登录页两处 `window.location.href = redirect` 改为 `safeRedirectTarget(redirect)`。

**测试**：

| 输入 | 输出 |
|---|---|
| `/` | `/` |
| `/session?x=1` | `/session?x=1` |
| `//evil.com` | `/` |
| `https://evil.com` | `/` |
| `javascript:alert(1)` | `/` |
| `\\evil.com` | `/` |

**验收**：手工打开 `/login?redirect=//example.com`，登录后停留站内。

---

## 3. W2：大会话资源（P1，安全之后第一优先）

### 3.1 Task 2.1 — skeleton 缓存去 `entry` + 字节预算

**文件**：

- `lib/session-tail.ts`
- `lib/session-tail.test.mjs`
- `scripts/bench-session-open.mjs`

**现状**：

- `skeletonFromParsed()` 把完整 `parsed` 放进 `sk.entry`；
- `rememberSkeleton()` 缓存整个 skeleton 数组；
- `MAX_SKELETON_FILES = 16`；
- 实测 15.4MB / 3000 条普通消息，`retainedApprox ≈ fileSize`。

**推荐实现（低风险版）**：

1. `EntrySkeleton` 增加 `preview?: string` 与 `retainedBytes?: number`（或统一在缓存
   层计算）。
2. 新增 `previewFromEntry(entry)`，只取消息前 160 个字符（复用/抽取
   `lib/project-tree.ts` 的 `previewFor` 逻辑，避免两份）。
3. **缓存前裁剪**：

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

function rememberSkeleton(key: string, item: SkeletonCacheItem): void {
  const skeletons = item.skeletons.map(stripSkeletonForCache);
  const retainedBytes = skeletons.reduce((sum, sk) => sum + estimateSkeletonBytes(sk), 0);
  // 入缓存
}
```

4. `skeletonsToSdkEntries()` 在 `sk.entry` 不存在时，用 `sk.preview` 作为消息
   content 的占位（仅用于树/预览/计数，不用于真正渲染页面正文）：

```ts
if (sk.type === "message") {
  const role = sk.role ?? "user";
  const content = role === "assistant" || role === "toolResult"
    ? (sk.preview ? [{ type: "text", text: sk.preview }] : [])
    : (sk.preview ?? "");
  // ...
}
```

5. `assembleSkeletonPage()` 对 `source === "skeleton-cache"` 已经 `preadPage=true`；
   确认所有页面正文都从磁盘回填，不依赖缓存里的 `entry`。
   另外，`firstMessage` 的首条 user 消息若不在当前页，回退顺序改为
   `loaded entry → sk.preview → "(message)"`，避免缓存裁剪后侧栏预览退化。
6. 缓存预算：

```ts
const MAX_SKELETON_BYTES = 8 * 1024 * 1024; // 起始值，按实测调
while (cache.size > MAX_SKELETON_FILES || totalBytes > MAX_SKELETON_BYTES) {
  // 淘汰最旧
}
```

按 `path` 替换旧 mtime 版本：同一文件更新时，先删掉该路径的旧 key，避免 16 个槽位里
堆多个版本。

**备选实现（更彻底但改动大）**：

- `readSessionSkeleton()` 一开始就不保留 `entry`，所有页面正文统一 `pread`；
- `firstMessage` 也通过单独的头部/预览字段获得；
- 需要改 `assembleSkeletonPage` 的 `preadPage` 分支与更多测试。
- 如果时间紧，先用推荐实现；后续再评估。

**测试**：

1. `session-tail.test.mjs` 新增：
   - 构造 3000 条 ≤64KB 消息，`resolveSessionTailPage` 后从缓存取出 skeleton，
     断言没有任何 `entry` 字段；
   - 断言缓存 retained bytes 小于文件大小的 20%（或小于固定预算）；
   - 同一文件 mtime/size 变化后，缓存中该路径只有一个版本；
   - 页面消息内容仍与磁盘一致（`pread` 回填）。
2. `bench-session-open.mjs`：
   - 输出并断言 `retainedSkeletonBytes`；
   - 不只断言 `bodyBytesParsed` / `maxRetainedBytes`。
3. 现有 huge line 测试保持通过。

**验收**：

- 15.4MB 测试文件缓存 retained bytes 从 ~15.4MB 降到 < 1MB（目标）；
- 冷打开 + Load earlier + 分支树仍正确；
- `bench:session-open` 通过。

**回滚**：改动集中在 `session-tail.ts` + 测试；若树预览退化，可先恢复 `entry` 缓存但
保留字节预算，分两步走。

---

### 3.2 Task 2.2 — `/api/search` 扫描预算（P2，可与 W2 同批）

**文件**：

- `app/api/search/route.ts`
- 新增 `lib/search-budget.ts`
- 新增 `lib/search-budget.test.mjs`

**现状**：遍历所有 session，每个 `getSessionEntries()` 全量解析，无预算。

**实现**：

- `MAX_SEARCH_SESSIONS = 200`（只搜最近 200 个；`scope=current` 时不限当前 cwd 的会话数，
  但仍受时间预算）；
- `MAX_SEARCH_MS = 2000`；
- `MAX_SEARCH_FILE_BYTES = 20 * 1024 * 1024`：超过则跳过（除非 `scope=current`），
  返回 `skippedLarge`；
- 每轮检查 `Date.now() - startedAt`，超时 `truncated = true` 并跳出；
- 响应增加 `scannedSessions`、`skippedLarge`、`truncated`。

**测试**：

- 纯函数 `shouldStopSearch({ startedAt, now, scannedSessions, maxMs, maxSessions })`；
- 手工：大会话夹具体下，稀有 query 应在 ~2s 内返回并标记 truncated。

**验收**：不会因为一次搜索长时间占满事件循环；搜索结果按最新优先，截断有提示。

**回滚**：单文件 + 纯函数。

---

## 4. W3：项目写/执行边界（P1）

### 4.1 统一授权入口

**文件**：`lib/file-access.ts`

新增：

```ts
export async function isProjectCwdAllowed(cwd: string): Promise<boolean> {
  if (!cwd) return false;
  const roots = await getAllowedFileRoots();
  return isExistingFilePathAllowed(cwd, roots);
}

export async function assertProjectWriteAllowed(
  cwd: string,
  targetPaths: string[] = [],
): Promise<void> {
  if (!(await isProjectCwdAllowed(cwd))) {
    throw new ProjectAccessDeniedError(cwd);
  }
  for (const target of targetPaths) {
    const exists = existsSync(target);
    const ok = exists
      ? isExistingFilePathAllowed(target, await getAllowedFileRoots())
      : isNewFilePathAllowed(target, await getAllowedFileRoots());
    if (!ok) throw new ProjectAccessDeniedError(target);
  }
}
```

用一个明确的错误类型，让路由统一返回 403，而不是 500。

### 4.2 逐路由接入

| 路由 | 需要校验 | 备注 |
|---|---|---|
| `POST /api/skills/install` | `scope === "project"` 时的 `cwd` | 必须在 `spawnNpx` 之前；global scope 不校验 |
| `GET/PATCH/DELETE /api/im/project` | `cwd`；写 `.annovibe/im.json` 前用 `isNewFilePathAllowed`/`isExisting...` | GET 也校验，避免读取任意目录的 pairing code/botId |
| `GET/POST /api/plot-kernels` | `cwd`；`.pi/warmplot.json` 目标 | GET 只读配置，但同样不应跨根读取 |
| `POST /api/memory/promote` | `cwd`；`cwd/MEMORY.md` 目标 | 防 symlink 逃逸；`dismiss` 只写 agent dir，可不动 |
| `POST /api/apps`（start） | `cwd` 与 `filePath` | `assertProjectFile` 已保证 file 在 cwd 内，补 cwd 根校验 |

**统一错误**：

```ts
if (error instanceof ProjectAccessDeniedError) {
  return NextResponse.json({ error: "Access denied" }, { status: 403 });
}
```

### 4.3 测试

在 `scripts/api-smoke.mjs` 增加（使用临时不在 roots 的目录，例如 `mkdtemp`）：

1. `POST /api/skills/install` `{scope:"project", cwd: outside, package:"..."}` → 403，
   且**没有**启动 npx（可通过响应时间/无 stdout 断言，或先校验再 spawn 的代码路径）；
2. `PATCH /api/im/project` outside → 403；
3. `POST /api/plot-kernels` outside → 403；
4. `POST /api/memory/promote` outside → 403；
5. `POST /api/apps` start outside → 403；
6. 正常已注册项目/会话 cwd 的上述操作仍可用（至少 GET/轻量写路径）。

**注意**：

- `POST /api/projects` / `/api/projects/browse` 仍允许用户选择任意目录并注册，这是设计；
  校验发生在“已经注册/已允许”的根上；
- 不要用 `startsWith` 手写检查，统一走 `lib/file-access.ts`。

**验收**：五个入口 outside root 全部 403；正常项目流程不回归。

---

## 5. W4：Windows 盘根修复（P1）

### 5.1 实现

**文件**：`lib/session-paths.ts`、新增 `lib/session-paths.test.mjs`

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

**测试**：

- `stripTrailingSeparators("/", "/")` → `/`
- `stripTrailingSeparators("/a/", "/")` → `/a`
- `stripTrailingSeparators("C:\\", "C:\\")` → `C:\`
- `stripTrailingSeparators("C:\\a\\", "C:\\")` → `C:\a`
- `stripTrailingSeparators("\\\\server\\share\\", "\\\\server\\share\\")` → 保留根

> 由于 CI 跑 Linux，`canonicalizeCwd` 的 Windows 分支无法直接通过 `resolve` 触发；
> 用 `stripTrailingSeparators` 纯函数覆盖盘根语义，并在 Windows 本地做一次手工验证
> （`C:\`、`D:\`、含空格路径）。

### 5.2 影响面检查

- `getSessionDirForCwd` 对 `C:\` 的编码：修复后仍走同一 lossy 规则，只需确认不产生
  空 key；
- `isPathWithinRoots` 的 Windows 分支已有 `path.win32`，会因根保持 `C:\` 而正确；
- 项目注册/会话列表/文件权限在 Windows 上做一次冒烟。

**验收**：`C:\` 不再变成 `C:`；POSIX 根 `/` 不变；现有 path-security 测试通过。

---

## 6. W5：P2 可靠性与小修复

### 6.1 `ws` 直接依赖

**文件**：`package.json`、`package-lock.json`、`scripts/check-npm-pack.mjs`

- `npm install ws@^8.22.0 --save`（版本以当前 lock 为准）；
- 在 `ALLOWED_RUNTIME_DEPENDENCIES` 加 `ws`；
- 若 W6 删除 `lib/im/wecom.ts`，确认 `@types/ws` 是否还需要；gateway 是 JS，不需要类型，
  可移到 devDependencies 或删除；
- `npm run pack:check` 只在生产构建后跑（发版校验）。

**验收**：`npm ls ws` 显示为顶层依赖；`check-npm-pack` 不再因 `ws` 报 unexpected。

### 6.2 ChatWindow 计时修复

**文件**：`hooks/useAgentSession.ts`、`components/ChatWindow.tsx`

**方案 A（推荐，低风险）**：

- 在 `useAgentSession` 增加 `runStartedAt` state；
- 在 `handleAgentEvent` 顶部按事件维护：

```ts
if (event.type === "prompt_admitted" || event.type === "agent_start") setRunStartedAt(Date.now());
if ((event.type === "agent_end" && event.willRetry !== true) || event.type === "agent_settled") {
  setRunStartedAt(null);
}
```

- `return { runStartedAt, ... }`；
- ChatWindow 删除本地 `runStartedAt` state、`origHandler` 包装 effect，改用 hook 返回值。

**方案 B（最小改动）**：

- 直接删除 ChatWindow 的包装 effect，保留 `agentRunning` effect；
- 接受事件级精确起停的损失（P2），文档记录。

**测试**：现有 `agent-event-model` 测试补一组纯函数 `runTimingFromEvent`（如果抽纯函数）；
UI 冒烟确认运行计时仍显示。

### 6.3 错误响应统一

**文件**：

- `app/api/agent/[id]/events/route.ts`
- `app/api/sessions/[id]/auto-name/route.ts`

- events 路由在启动失败时返回 `apiErrorResponse(error, { context, status: 500 })`，
  不再拼原始 error；如果是流已开始后的错误，按现有 SSE error 事件处理。
- auto-name 用 `apiErrorResponse`；对“session closed” 409 可 `expose: true`，
  其他 500 只给通用消息。
- `/api/internal/runtime` 改用 `hasInternalToken()`（constant-time），不要手写 `===`。

**验收**：500 响应不含绝对路径/模块名；`ANNOVIBE_VERBOSE_ERRORS=1` 时才出现 detail。

### 6.4 `safeStringify` 关闭标记优化

**文件**：`lib/safe-json.ts`、新增/更新测试

- `Task` 增加 `close: "]" | "}"`，`close` 任务直接 push，不再从 `out` 回扫找配对；
- 深树测试（2000+ 层）仍通过，并加一个性能/复杂度回归（例如 5000 层在合理时间内）。

**验收**：深树序列化不再 O(n²) 回扫；输出与 `JSON.stringify` 对普通对象一致。

### 6.5 messageCount 近似标注

**文件**：`lib/types.ts`、`lib/session-reader.ts`、`components/SessionTreeItem.tsx`

- `SessionInfo` 增加 `messageCountApproximate?: boolean`；
- `listSessionsFast` 从 head 计数时设为 true；
- 侧栏显示 `~N msgs` 或 tooltip “approximate for large sessions”；
- 如果后续从 skeleton/entries 得到精确值，再设为 false。

**验收**：长会话不再显示严重偏小的精确数字。

### 6.6 pending 缓存去重小修

**文件**：`lib/session-message-cache.ts`

`prependCachedMessages` 当前只对 `existingIds` 去重，不把新加入的 `eid` 写回集合；
补 `existingIds.add(eid)`，并加单测覆盖同页重复 id。

---

## 7. W6：死代码清理（独立 PR）

### 7.1 删除前检查流程

对每个候选：

```bash
rg -n "ModuleName|module-file" --glob '!node_modules' --glob '!.next' .
```

确认：

1. 没有静态 import / 动态 import / 字符串 require；
2. 没有 scripts、docs、CI、外部 README 引用；
3. 如果是对外 API，先确认合同，再决定“保留并标记 deprecated”还是删除。

### 7.2 第一批（仓库内确认无引用）

| 文件/符号 | 行数 | 处理 |
|---|---:|---|
| `components/ProjectContext.tsx` | 252 | 删除 |
| `components/ToolPanel.tsx` | 143 | 删除组件；把 `ToolEntry` 移到 `lib/types.ts` 或 `lib/tool-presets.ts`，更新 `useAgentSession` 的 `import type` |
| `hooks/useStreamSnapshot.ts` | 32 | 删除 |
| `lib/im/wecom.ts` | 342 | 删除 TS 副本；gateway 保留 |
| `lib/im/reply-clean.ts` | 25 | 删除 |
| `lib/im/cancel-commands.ts` | 33 | 删除；gateway 保留 |
| `app/api/default-cwd/route.ts` | 23 | 删除；`file-access` 的 `~/pi-cwd-*` 兼容逻辑可保留 |
| 死导出（见 7.3） | — | 删除并在 `tsc` 下确认 |

### 7.3 死导出清单

- `lib/session-reader.ts` `listSessionsByCwds`
- `lib/session-list-cache.ts` `invalidateSessionListCache`
- `lib/session-index-watch.ts` `getLatestRevision` / `isWatchDegraded`
- `lib/file-access.ts` `getAdditionalAllowedRoots` / `invalidateAllowedFileRoots` /
  `isFilePathAllowed`
- `lib/projects.ts` `setProjectHidden`
- `lib/widget-prompt.ts` `hasVisualizationIntent` / `withVisualizationHarness`
- `lib/agent-event-model.ts` `needsCompletedMessage`
- `lib/auth.ts` `disableAuth`
- `lib/brand.ts` `LEGACY_APP_COMMAND`
- `lib/types.ts` `SessionHeader` / `RpcSessionState`
- `components/ToolCallContent.tsx` `ToolCallExpandedContent`
- `components/file-tree/cache.ts` `indexNodes` / `getParentPath`

> 删除 `needsCompletedMessage` 前，先决定是否让 `useAgentSession.acceptCompletedMessage`
> 改用它（当前是重复逻辑）。如果保留该纯函数用于测试，则把 hook 改成真正调用它，
> 不要留“测试有、生产不用”的双实现。

### 7.4 第二批（需确认外部合同）

- `app/api/plot-kernels/status/route.ts` + `stop/route.ts` + `lib/plot-kernel-status.ts`
- `lib/visualization-harness.md` 的 seed/打包逻辑
- `public/next.svg` / `vercel.svg` / `window.svg`
- `tailwind.config.ts`

处理建议：

- **plot-kernels**：仓库内无前端消费者；`kernel-lite-core` 已负责 idle timeout。若确认没有
  外部监控/脚本调用，删除路由和 lib；若有，保留但标记 deprecated 并在 docs 登记。
- **visualization-harness**：停止在 `bin/pi-web.js` seed；保留 `isVisualizationHarness`
  跳过逻辑以兼容老用户的 HARNESS.md；从 `package.json` `files` 和
  `scripts/check-npm-pack.mjs` 的 REQUIRED_FILES 中移除该文件。
- **public svg**：`file.svg` / `globe.svg` 被 `app/smoke/page.tsx` 使用；若 W6.5 gating
  保留 smoke，则保留；`next/vercel/window` 删除。
- **tailwind.config.ts**：Tailwind v4 没有 `@config` 引用，删除后用生产构建验证样式。

### 7.5 `/smoke` 生产包收敛

**文件**：

- 新增 `app/smoke/layout.tsx`（server component，检查 env 后 `notFound()`）
- `app/api/smoke/prompt-admission/route.ts`（env 检查）
- `.github/workflows/release-preflight.yml`
- `scripts/ui-smoke.mjs` / `scripts/api-smoke.mjs`（如需）

方案：

```ts
// app/smoke/layout.tsx
import { notFound } from "next/navigation";
export default function SmokeLayout({ children }: { children: React.ReactNode }) {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") notFound();
  return children;
}
```

CI 启动 smoke server 时设置 `ANNOVIBE_ENABLE_SMOKE=1`；生产用户默认 404。
同时把 `app/smoke/page.tsx` 里的 `REPO_ROOT = "/Volumes/data/github/seqyuan/annovibe"`
改为 `process.env.ANNOVIBE_SMOKE_REPO_ROOT ?? process.cwd()`，避免硬编码本机路径进入构建产物。

### 7.6 清理验收

- 删除后 `tsc` / lint / `npm test` 全绿；
- 生产构建后 `npm run pack:check` 通过；
- 手动走一遍：会话列表、文件树、模型配置、Skills、IM 面板、plot kernels 配置；
- 不把删除 `plot-kernels/status|stop` 与安全补丁放同一 PR。

---

## 8. W7：重复逻辑收敛（不挡发布）

> 这一组按“一个内聚单元一个 PR”做，参考 `docs/component-split-plan.md` 的拆分原则：
> 状态互斥、单入口、公开 API 不变、每步可回归。

### 8.1 `useMediaQuery` / `useIsMobile`

**新增** `hooks/useMediaQuery.ts`：

```ts
export function useMediaQuery(query: string): boolean;
export function useIsMobile(): boolean; // 固定 "(max-width: 768px)"
```

替换：

- `components/AppShell.tsx:78` 的 `innerWidth <= 768`
- `components/ChatWindow.tsx:65` 的 `max-width: 767px`
- `components/ChatInput.tsx:319` 的 `max-width: 768px`
- `components/MessageViewParts.tsx:83` 的 `max-width: 768px`

统一断点为 `max-width: 768px`（与 AppShell / ChatInput 现状一致），并在 PR 描述里说明
ChatWindow 从 767 调整到 768 的一像素行为变化。

### 8.2 配置面板 UI primitives

新增 `components/ui/SettingsPrimitives.tsx`（或 `components/SettingsPrimitives.tsx`）：

- `Toggle({ checked, onChange, disabled?, title? })`
- `Field({ label, children })`
- `EmptyState({ label })`
- `formatBytes` / `formatDuration` / `shortenPath` / `clamp` 放 `lib/format.ts`

替换：

- `SettingsDialog` / `SessionsConfig` / `TOTPConfig` / `SkillsConfig` 的 Toggle；
- `ModelsConfig` / `PlotKernelsConfig` / `ProjectImPanel` 的 Field；
- `ProjectImPanel` / `ToolsPanel` 的 EmptyState；
- `FileExplorer` / `InteractiveAppModal` / `ToolsPanel` / `FileViewerParts` 的字节格式化。

**注意**：现有各处的 `formatBytes` 语义不完全一致（K/M/G vs KB/MB）。先统一到一个
`formatBytes(bytes, { unit: "compact" | "binary" })`，避免视觉回归。

### 8.3 `useFloatingWindow`

新增 `hooks/useFloatingWindow.ts`，从 `FilePreviewWindow` / `InteractiveAppModal` 抽出：

- `bounds`（left/top/width/height/maximized）
- `beginDrag` / `drag` / `endDrag`
- `beginResize` / `resize` / `endResize`
- `toggleMaximized`
- viewport resize clamp
- `clamp` 逻辑

两个组件保留各自的 header/关闭/状态逻辑，只共享窗口几何。**这一步收益是可读性，
放最后；如果时间不够可以不做。**

### 8.4 `useAgentSession` 抽取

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

把 `loadSession` 与 `loadContext` 中重复的确认/过期/展示逻辑收进纯函数，并加单测。
再抽 `buildDocumentAppendix` / `buildOutgoingUserMessage`，让 `handleSend` /
`handleSteer` / `handleFollowUp` 共用附件与图片能力判断。

**注意**：`handleSteer` / `handleFollowUp` 目前乐观消息内容是 `[steer] ...`，而
`confirmKey` 用原始文本；先做一次真实会话验证 pi 持久化格式，再决定是统一前缀还是
改用不同的确认键。不要凭猜测改确认语义。

### 8.5 消息相等语义

- `messagesMatch` 只有一份：放到 `lib/agent-event-model.ts` 或 `lib/message-equality.ts`；
  `useAgentSession` 与 `completion-overlay` 复用。
- `sameMessageShape` 保持独立（身份复用，不是内容相等）。
- `completionOverlayKey` 保持独立（时间戳键）。
- 删除 `needsCompletedMessage` 或让 hook 真正使用它。

### 8.6 skills 输出解析

新增 `lib/skill-install-output.ts`：

- `cleanAnsi`
- `tailOutput`
- `isSuccessfulInstall`
- `formatInstallFailure`
- `progressEvents`（可选，安装流使用）

`app/api/skills/install/route.ts` 与 `update/route.ts` 复用；加单测覆盖 ANSI、quota、
timeout、success 文案。

### 8.7 Shiki runtime

新增 `lib/shiki-runtime.ts`：

- `getShikiModule()`
- `normalizeLanguage()` / alias 表
- 必要的类型

`lib/shiki-highlighter.ts` 与 `lib/streamdown-shiki-plugin.ts` 复用，避免两份
`bundledLanguages` 遍历与 alias 缓存。

### 8.8 atomic write 统一

扩展 `lib/atomic-file.ts`：

```ts
export function writeFileAtomicSync(path: string, contents: string, options?: { mode?: number }): void;
```

替换：

- `lib/session-meta-store.ts` 的 temp+rename
- `lib/session-projection-cache.ts` 的 index 写入
- `lib/projects.ts` 的 registry 写入
- `lib/annovibe-settings.ts` 的 settings 写入

权限：

- 凭据/密钥继续 0600（现有 `writePrivateFileAtomicSync`）；
- session meta/projection/settings 可用 0644/默认，但必须原子；
- 目录创建保持 `mode: 0o700` 的私有目录策略按现有语义。

### 8.9 其他小合并

- `app/api/soul` 与 `app/api/harness`：抽 `lib/context-file-route.ts` 的读写 helper，
  两个 route 只保留路径差异。
- `directoryExists` → `lib/fs-utils.ts`。
- `normalizeProvider` → `lib/model-scope.ts` 或 `lib/provider-listing.ts`。
- `sessionIdFromPath` → `lib/session-paths.ts`。
- `retryAfterMs` / stable snapshot 模板：先抽 `retryAfterMs`，更大的 `stable*Snapshot`
  合并可延后，避免动索引正确性。

---

## 9. W8：测试与 CI 增补

### 9.1 新增单测

| 测试 | 覆盖 |
|---|---|
| `lib/reveal-command.test.mjs` | 平台映射、特殊字符只进 argv |
| `lib/auth-config.test.mjs` | missing / invalid / disabled / enabled |
| `lib/safe-redirect.test.mjs` | 开放重定向/XSS 输入 |
| `lib/file-response-security.test.mjs` | SVG/HTML 识别与 header 策略 |
| `lib/session-paths.test.mjs` | `C:\`、`/`、UNC 根 |
| `lib/session-tail.test.mjs` | 缓存无 `entry`、retained bytes、同路径单版本 |
| `lib/search-budget.test.mjs` | 时间/会话数预算 |
| `lib/safe-json.test.mjs` | 深树 + close token |
| `lib/session-message-cache.test.mjs` | prepend 同页去重 |
| `lib/pending-local-messages.test.mjs` | 确认、过期、展示 |
| `lib/skill-install-output.test.mjs` | ANSI/quota/timeout/success |
| `lib/message-equality.test.mjs`（如新建） | 与现有 reducer 一致 |

### 9.2 API smoke 增补

`scripts/api-smoke.mjs`：

- outside-root 五个写/执行入口 → 403（见 W3）；
- SVG `type=read` / `raw=1` 的 header 断言；
- auth 损坏场景建议单独起一个临时 agent dir 的 server（或单测覆盖，避免影响主 smoke）；
- `/api/internal/runtime` 无 token / 错误 token → 403，正确 token → 200。

### 9.3 UI smoke 增补

`scripts/ui-smoke.mjs`：

- 文件树预览 SVG 仍显示（`<img>`）；
- 若 W6.5 gating smoke routes，确认 CI 设置 `ANNOVIBE_ENABLE_SMOKE=1` 后 `/smoke` 可访问；
- 若做 login redirect 修复，可加一个静态断言或单测替代浏览器测试。

### 9.4 bench 增补

`scripts/bench-session-open.mjs`：

- `retainedSkeletonBytes`；
- 同路径多 mtime 只保留一个版本；
- 缓存淘汰后总保留字节不超过预算。

---

## 10. W9：发布前校验顺序

只在所有工作包完成后执行，日常开发不跑 `next build`：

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

如果 CI 的 `build-and-smoke` 已覆盖 build/API/UI，可本地只做 `tsc`/lint/test/bench，
把生产构建留给 CI 或发版前一次性执行。

发版仍遵循 `AGENTS.md` 的 Release Rules：bump `package.json` + `package-lock.json`、
更新 `CHANGELOG.md`、打 annotated tag、push main + tag。**本方案本身不包含发版动作。**

---

## 11. 最终验收矩阵

| 编号 | 验收证据 | 命令/手工 |
|---|---|---|
| A1 | reveal 无 shell 注入 | 单测 + `rg 'exec\('` |
| A2 | auth 损坏不放行 | 单测 + 手工改坏 `web-auth.json` |
| A3 | SVG/HTML 顶层不执行脚本 | API header 断言 + smoke fixture |
| A4 | login redirect 只允许站内 | 单测 + 手工 `?redirect=//` |
| A5 | skeleton 缓存 < 预算 | `retainedSkeletonBytes` 单测/bench |
| A6 | search 有上限 | 单测 + 大会话手工 |
| A7 | 五个写入口 outside 403 | `npm run test:api` |
| A8 | Windows `C:\` 保持根 | 纯函数单测 + Windows 手测 |
| A9 | `ws` 顶层依赖 | `npm ls ws` / `pack:check` |
| A10 | ChatWindow 计时正常 | 手工运行 + UI smoke |
| A11 | 500 错误不泄露路径 | 手工 curl + `ANNOVIBE_VERBOSE_ERRORS` |
| A12 | 死代码删除后全绿 | `tsc` / lint / test / pack:check |
| A13 | 重复收敛无视觉回归 | UI smoke + 手测设置面板 |

---

## 12. 明确不要做的事

- 不要为了“顺手”在安全 PR 里重构 `useAgentSession` 或删除死代码。
- 不要把 P1-2 的写边界问题说成“未登录漏洞”；它是已认证操作者下的边界不一致。
- 不要把 ChatWindow 拦截器提升到 P0；`agentRunning` effect 仍能保证计时可用，坏的是
  事件级精确起停。
- 不要在 `next.config.ts` 加全局 `default-src` / `script-src`（会破坏 widget 与主题，
  见 AGENTS 的 CSP-lite 说明）。
- 不要删除 `plot-kernels/status|stop`、`lib/im/wecom.ts` 之前跳过外部合同检查。
- 不要在未跑 `tsc`/lint/test 的情况下把 large-session 与安全修复混在一个提交里。
- 不要改 SSE 的 delta-only 线格式、`entryIds` 对齐规则或 `:extra:` 语义；这些是现有
  invariant，和本次 review 的问题无关。

---

## 13. 备注

- 当前工作区仍有未提交改动；本文的代码引用以审查时工作区为准。
- v2 是审稿人的裁决版本，本文在其基础上补全施工细节；如两者冲突，以 v2 的严重度和
  排序裁决为准，以本文的具体步骤为准。
- `plot-kernels/status|stop`、`lib/im/wecom.ts` 等“无仓库内消费者”的模块，删除前应
  确认仓库外脚本/文档依赖；如果它们是对外 API，请改为显式标记并在 `docs/` 中登记，
  而不是留成看似可用的死代码。
