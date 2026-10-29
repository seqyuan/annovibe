# AnnoVibe 全面 Review v2（2026-10-29）

> **v1**：`docs/plans/2026-10-29-comprehensive-review.md`（初审，未改代码）  
> **v2**：在 v1 事实基础上做复审裁决——校准严重度、修正建议细节、明确处理顺序。  
> 审查对象：当前工作区（含未提交的 large-session 改动）。  
> 代码基线：`0.8.147`，pi SDK `1.4.0`，Next `16.4.3`。  
> 行号以审查时工作区为准，后续改动可能漂移。

---

## 0. 验证基线与总判

### 0.1 初审查过的门禁

| 命令 | 结果 |
|---|---|
| `node_modules/.bin/tsc --noEmit` | ✅ 通过 |
| `npm run lint` | ✅ 通过（0 warning） |
| `npm test` | ✅ **311/311** |
| `npm run bench:session-open` | ✅ 通过 |
| `npm audit --omit=dev --audit-level=low` | ✅ **0 vulnerabilities** |

### 0.2 总判（v2）

架构与工程约束质量较高；门禁健康。真正该先动刀的是：

1. **少量高风险安全边界缺口**（reveal 注入、auth 损坏 fail-open、SVG 同源打开、login 开放重定向）；
2. **大会话 skeleton 缓存几乎整文件进堆**——尾读对超长行有效，对普通小行名不副实；
3. **已认证会话下的项目写边界不统一**（P1，不要和未登录漏洞混谈）。

冗余以死文件、历史功能残留和复制粘贴工具函数为主，适合单独清理 PR，不挡安全补丁。

### 0.3 相对 v1 的裁决摘要

| v1 项 | v2 裁决 |
|---|---|
| P0-1 reveal `exec` | **维持 P0**；Darwin `execFile` 示例修正（见下） |
| P0-2 auth fail-open | **维持 P0**；强调原子写已降低「截断」概率，损坏/不可读仍应 fail-closed |
| P1-1 SVG/HTML | **维持 P1**（安全，建议与 P0 同批或紧随） |
| P1-2 写边界不一致 | **维持 P1，收紧表述**：不是「未登录可打」，是已认证下与 `file-access` 不一致 |
| P1-3 Windows `C:\` | **维持 P1** |
| P1-4 skeleton 内存 | **维持 P1，抬高紧迫度**：与大会话目标直接相关，排在「稳定性」里最前 |
| P2-1 ChatWindow 拦截器 | **维持 P2**；补充：`agentRunning` effect 仍会设 `runStartedAt`，计时不会完全死掉 |
| P2-2 `ws` / P2-3 redirect / P2-4 | **维持**；redirect 建议与安全补丁同批 |
| §2 死代码与重复 | **成立**；单独 PR，不与安全捆 |

---

## 1. 优先修复：安全与正确性

### P0-1. `/api/file-tree/reveal` 命令注入

**位置**：`app/api/file-tree/reveal/route.ts:17-29`

```ts
command = isDir ? `open "${targetPath}"` : `open -R "${targetPath}"`;
exec(command, ...)
```

**问题**：路径经字符串拼接进 shell。项目内文件名含 `"`、`$()`、反引号时，点 “Reveal” 可执行任意命令。路径虽在允许根内，仓库内容本身不可信。

**建议**：`execFile` + 参数数组，不经 shell：

```ts
// Darwin
if (isDir) execFile("open", [targetPath], cb);
else execFile("open", ["-R", targetPath], cb);

// Windows
execFile("explorer", ["/select,", targetPath], cb);

// Linux：打开所在目录
execFile("xdg-open", [dir], cb);
```

> **v2 注**：v1 示例 `execFile("open", [isDir ? targetPath : "-R", targetPath])` 在目录时会变成 `[path, path]`，已改正。

**回归**：文件名含 `"` / `$()` / 反引号时，断言只作为 argv 传递、不经 shell。

---

### P0-2. 认证配置损坏时 fail-open

**位置**：`proxy.ts:15-22,62-65`；`lib/auth.ts:43-52`（两套 `getAuthConfig`）

```ts
} catch {
  return null; // → isAuthEnabled(null) === false → 放行
}
```

**问题**：文件存在但读失败、JSON 损坏时返回 `null`，认证被静默关闭。`saveAuthConfig` 注释写明原子写是为防截断静默关认证——与 catch-all → open 矛盾。

**v2 注**：`writePrivateFileAtomicSync` 已使「写到一半截断」少见；现实触发更多是手工改坏、权限错误、非原子遗留文件。仍应 fail-closed。

**建议**：

| 状态 | 行为 |
|---|---|
| 文件不存在 | 未配置密码，现有 open-LAN |
| 文件存在但不可读/不可解析 | **fail closed**（503 或强制登录页 + 明确错误） |
| 正常且 `enabled: false` | 明确禁用 |

`proxy.ts` 与 `lib/auth.ts` 共用同一套读取逻辑，避免分叉。

---

### P1-1. 同源 SVG/HTML 预览 → 存储型 XSS

**位置**：
- `app/api/files/[...path]/route.ts`：`image/svg+xml` 走 `streamFile()`，无 `Content-Disposition`；`raw=1` 的 HTML 也会内联。
- `components/MarkdownRenderer.tsx`：本地图链到 `/api/files/...?type=read`，可 `target="_blank"` 顶层打开。

**问题**：恶意 `.svg` 作为**同源顶层文档**打开并执行脚本，可盗用当前会话 cookie 调 API。普通 `<img>` 加载不受影响。

**建议**：
- 对 `svg` / `html` 的 raw / 顶层读取加 `Content-Disposition: attachment`；或
- 响应头加 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`。

**v2**：与 P0 同批或紧随；改动面小、收益大。

---

### P1-2. 项目写入/执行接口绕过 `file-access`（写边界不一致）

`lib/file-access.ts` 统一守卫 `/api/files`、`/api/file-tree/*`、`/api/file-watch`、`/api/images/upload`，但下列接口直接用请求里的 `cwd` / `filePath`：

| 接口 | 行为 |
|---|---|
| `POST /api/skills/install` | 任意 `cwd` 作子进程工作目录跑 `npx skills add` |
| `PATCH/DELETE /api/im/project` | 任意目录写 `.annovibe/im.json`、注册项目 |
| `POST /api/plot-kernels` | 任意 `cwd` 写 `.pi/warmplot.json` |
| `POST /api/memory/promote` | 向任意 `cwd/MEMORY.md` 追加（可能跟 symlink） |
| `POST /api/apps` | 任意 `cwd` 起外部进程 |

**v2 收紧**：这不是「未登录可调用」（均受 session/cookie 等认证保护），而是**已登录操作者对任意 cwd 的写/执行边界与文件 API 不一致**。标 P1 合理，**不要与 P0-1/P0-2 同级排期**。

**建议**：`authorizeProjectCwd(cwd)` 至少：
- `getAllowedFileRoots()` + `isExistingFilePathAllowed(cwd)`；
- 最终写入目标用 `isNewFilePathAllowed()`，防 symlink 逃逸。

---

### P1-3. Windows 盘根被规范化成非法路径

**位置**：`lib/session-paths.ts:27-35`

```ts
if (resolved.length > 1 && (resolved.endsWith("/") || resolved.endsWith("\\"))) {
  return resolved.slice(0, -1);
}
```

**问题**：`resolve("C:\\")` → `C:\`，再 slice → `C:`（当前盘当前目录，不是根）。后续 `isPathWithinRoots`、session 目录、项目注册都会错。

**建议**：`path.parse(resolved).root === resolved` 时保留根；只对非根去尾部分隔符。

---

### P1-4. 尾读 skeleton 缓存保留几乎整份文件（大会话真问题）

**位置**：`lib/session-tail.ts`（`skeletonFromParsed` 的 `entry: parsed`、`rememberSkeleton`、`MAX_SKELETON_FILES = 16`）

- ≤64KB 行完整 `JSON.parse`，`parsed` 放进 `sk.entry`；
- `rememberSkeleton()` 缓存整棵 skeleton 数组；
- 上限 16 个文件键（mtime 变还会占多槽）。

**实测**（v1，15.4MB / 3000 条普通消息）：

```text
fileSize:        15440796
withEntry:       3000
retainedApprox:  15437667   # ≈ 文件大小
```

**含义**：「尾部读取」主要对**超长行**省堆；普通小行仍整份进堆并缓存。16 × 50MB ≈ 800MB 量级风险。

**v2**：这是 large-session 方向上比「若干死导出」更值得先修的正确性/资源问题；处理顺序里排在安全补丁之后的第一位。

**建议**：
- `rememberSkeleton` 前丢掉 `entry`，只留 id/parent/type/timestamp/role 等；
- 页正文统一 `pread` 回填；
- 缓存改为**字节预算**，或至少按文件路径替换旧 mtime 版本；
- `bench-session-open` 增加 `retainedSkeletonBytes` 断言，不只看 `bodyBytesParsed`。

---

### P2-1. ChatWindow 事件拦截器几乎无效

**位置**：`components/ChatWindow.tsx`（包装 `handleAgentEventRef`）；`hooks/useAgentSession.ts`（每 render `handleAgentEventRef.current = handleAgentEvent`）

**问题**：hook 每帧把 ref 写回原始 handler，包装只活到下次 render；`origHandler` 稳定则 effect 不重跑 → `agent_start` / `agent_end` 上对 `runStartedAt` 的拦截基本失效。

**v2 补充**：同文件另有 `agentRunning` → `setRunStartedAt` 的 effect，计时**不会完全死掉**；坏的是事件级精确起停。属 P2/可靠性，不是正确性 P0。

**建议**：把 `runStartedAt` 放进 `useAgentSession`，或提供稳定的 `subscribeAgentEvent`；组件不要直接改该 ref。

---

### P2-2. `ws` 不是直接依赖

**位置**：`bin/annovibe-im-gateway.js`；`lib/im/wecom.ts`

`package.json` 无 `ws`，现靠 `@earendil-works/pi-ai` → `openai` 提升。依赖树收紧后 gateway 可能 `Cannot find module 'ws'`。

**建议**：`ws` 进 `dependencies`；更新 `scripts/check-npm-pack.mjs` 的 `ALLOWED_RUNTIME_DEPENDENCIES`。若确认 `lib/im/wecom.ts` 死代码则删除，只留 gateway JS。

---

### P2-3. 登录 `redirect` 可被滥用

**位置**：`app/login/page.tsx`

```ts
const redirect = searchParams.get("redirect") ?? "/";
window.location.href = redirect; // 成功后
```

**问题**：`?redirect=https://evil.com` 或 `javascript:` → 开放重定向 / XSS。需用户完成登录，仍应修。

**建议**：

```ts
const safeRedirect =
  redirect.startsWith("/") && !redirect.startsWith("//") ? redirect : "/";
```

**v2**：与 P0 安全补丁同批即可。

---

### P2-4. 其他小问题

- **`/api/search` 全量扫描**：每会话 `getSessionEntries()`，无字节/时间预算；大会话多时堵事件循环。加 `maxSessions` / `maxBytes` / 时间预算 + `truncated`。
- **侧栏 messageCount 只扫头 5KB**：长会话「N msgs」严重偏小。标近似值，或 projection 补真实计数。
- **错误信息泄露**：`agent/[id]/events` 直接 `Failed to start agent: ${error}`；`auto-name` 直接 `errorDetail`。改 `apiErrorResponse`（domain 再 `expose: true`）。
- **`/api/internal/runtime` 手写 `===`**：改用 `hasInternalToken()` 的 constant-time。
- **登录限流**：不信代理头时共用 `direct-client` key，可锁全员——可接受，需知情。
- **`safeStringify` close 回扫**：深树兜底 O(n²)；task 带 `closeToken` 可避回扫。

---

## 2. 冗余代码与设计

（内容与 v1 §2 一致；复审抽查 `ProjectContext`、`useStreamSnapshot`、`lib/im/wecom` 等，**仓库内无引用结论成立**。）

### 2.1 明确的死文件 / 死模块

| 文件 | 行数 | 状态 |
|---|---:|---|
| `components/ProjectContext.tsx` | 252 | 无引用 |
| `components/ToolPanel.tsx` | 143 | 组件未渲染，仅 `import type { ToolEntry }` |
| `hooks/useStreamSnapshot.ts` | 32 | 无引用 |
| `lib/im/wecom.ts` | 342 | 无 import；gateway 已用 JS |
| `lib/im/reply-clean.ts` | 25 | 无引用；gateway 内有同名实现 |
| `lib/im/cancel-commands.ts` | 33 | 无引用；gateway 内有同名实现 |
| `app/api/default-cwd/route.ts` | 23 | 前端无调用；且创建 `~/annovibe/workspace`，`file-access` 只放行 `~/pi-cwd-*` |
| `app/api/plot-kernels/status|stop` + `lib/plot-kernel-status.ts` | — | 无前端消费者；删前确认外部 API 合同 |
| `lib/visualization-harness.md` | — | seed 成 `HARNESS.md`，但 `rpc-manager` 跳过 `isVisualizationHarness` |
| `public/next.svg` / `vercel.svg` / `window.svg` | — | 无引用 |
| `tailwind.config.ts` | — | Tailwind v4 未 `@config` 加载，未生效 |

`lib/im/wecom.ts` 与 gateway 已出现协议 drift 风险：删 TS 副本，或抽真正被 gateway 引用的共享模块。

### 2.2 死导出（节选）

`listSessionsByCwds`、`invalidateSessionListCache`、`getLatestRevision` / `isWatchDegraded`、`getAdditionalAllowedRoots` / `invalidateAllowedFileRoots` / `isFilePathAllowed`、`setProjectHidden`、`hasVisualizationIntent` / `withVisualizationHarness`、`needsCompletedMessage`、`disableAuth`、`LEGACY_APP_COMMAND`、`SessionHeader` / `RpcSessionState`、`ToolCallExpandedContent`、`indexNodes` / `getParentPath` 等。

集中一次 dead-code PR；靠 `tsc` / lint 守住。

### 2.3 重复实现（节选）

| 重复 | 位置 | 说明 |
|---|---|---|
| `useIsMobile` ×4 | AppShell / ChatWindow / ChatInput / MessageViewParts | 断点 768 / 767 / `innerWidth` 不一致 |
| `Toggle` ×4 | Settings / Sessions / TOTP / Skills | 前三份几乎逐行相同 |
| Field / EmptyState / formatBytes / … | 多配置面板与文件 UI | 典型 copy-paste |
| 可拖拽窗口 | FilePreviewWindow / InteractiveAppModal | 建议 `useFloatingWindow` |
| pending 确认块 | `useAgentSession` loadSession / loadContext | ~25 行重复 |
| 消息相等四种语义 | agent-event-model / completion-overlay / message-identity / useAgentSession | 明确分层 |
| skills 输出解析 | install / update 两路由 | cleanOutput 等重复 |
| atomic write | `atomic-file.ts` vs 多处自写 temp+rename | 权限也不一致 |
| `constantTimeEqual` / `isSubsequence` | 为 `node --test` 故意复制 | 可共享无 import 模块 |

### 2.4 设计层面冗余

- **`stream-session-manager` vs `streaming-message`**：外部几乎只用 `.phase`；可缩成存活/重连注册表，渲染统一走 `streaming-message`。
- **visualization harness seed 后又跳过**：新用户得到无效 `HARNESS.md`。
- **`hidden` 项目字段**：无 UI/API 设置；补 API 或删字段。
- **`/smoke` 与 prompt-admission 进生产包**：`app/smoke/page.tsx` 还硬编码本机 `REPO_ROOT`。建议 `ANNOVIBE_ENABLE_SMOKE=1` 或独立测试应用。
- **`@codemirror/language` 未直声明**：靠 `codemirror` 元包传递；删元包前需显式加入。

---

## 3. 建议处理顺序（v2）

1. **安全补丁（可同一 PR）**
   - P0-1 reveal → `execFile`（注意 Darwin argv）
   - P0-2 auth 损坏 fail-closed + 统一读配置
   - P1-1 SVG/HTML `attachment` 或 CSP sandbox
   - P2-3 login redirect 白名单

2. **大会话资源（下一 PR，优先于死代码）**
   - P1-4 skeleton 去 `entry` + 字节预算 + bench 断言
   - （可选同批）`/api/search` 扫描预算

3. **边界与平台**
   - P1-2 `authorizeProjectCwd` 统一项目写接口
   - P1-3 Windows `canonicalizeCwd` 盘根
   - P2-2 `ws` 直接依赖；P2-4 错误响应 / internal token

4. **死代码清理 PR**（确认外部合同后）
   - ProjectContext、ToolPanel、useStreamSnapshot、im TS 副本、default-cwd、plot-kernels status/stop 等

5. **重复逻辑收敛**（不挡发布）
   - useMediaQuery / Toggle / Field / useFloatingWindow / pending 确认 / Shiki / atomic write

6. **补回归测试**
   - auth 损坏 → 拒绝
   - Windows 盘根 `canonicalizeCwd`
   - skeleton `retainedSkeletonBytes` 上限
   - login redirect 白名单
   - reveal 特殊字符文件名不进 shell

**刻意不同批**：P1-2 与 P0 混排；ChatWindow 拦截器抬到 P0；把死导出清理当成合并 large-session 的前置。

---

## 4. 值得保留

- `lib/api-auth.ts` + `proxy.ts` 路径分类（public / internal / gateway / memory / session）与 ADR-0004。
- `lib/agent-event-model.ts` 决策与副作用分离；`stream-delta-batcher` I1/I2/I3。
- 大会话方向（turn 对齐窗口、projected tree、deferThinking/deferMedia、message identity、markdown 前缀冻结）正确；主要缺口在 skeleton 缓存保留。
- 单测体量、CI（tsc/lint/build/browser smoke）、API 凭据矩阵、bench 脚本是明显优势。

---

## 5. 备注

- 工作区若仍有未提交 large-session / docs 改动，行号以当时为准。
- 删 `plot-kernels/status|stop`、`lib/im/wecom.ts` 前确认仓库外脚本/文档；对外 API 应显式登记，而不是留成看似可用的死代码。
- 原稿：`docs/plans/2026-10-29-comprehensive-review.md`。本文件为融合复审意见后的 **v2**，作为后续修复排期的 source of truth。
