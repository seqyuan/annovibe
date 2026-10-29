# AnnoVibe 全面 Review（2026-10-29）

> **排期请以 v2 为准**：[`2026-10-29-comprehensive-review-v2.md`](./2026-10-29-comprehensive-review-v2.md)
> （复审校准了严重度、修正了 `execFile` 示例，并收紧了 P1-2 / P2-1 表述）。
> 本文保留为初审原文。
>
> 审查对象：当前工作区，包含未提交的 large-session 改动（session-tail /
> session-window / markdown-prefix / message cache 等）。
> 代码基线：`0.8.147`，pi SDK `1.4.0`，Next `16.4.3`。
>
> 本文只记录审核结论与建议，**未修改任何实现代码**。行号以本次审查时的工
> 作区为准，后续改动可能漂移。

---

## 0. 验证基线

本次审查实际执行：

| 命令 | 结果 |
|---|---|
| `node_modules/.bin/tsc --noEmit` | ✅ 通过 |
| `npm run lint` | ✅ 通过（0 warning） |
| `npm test` | ✅ **311/311** |
| `npm run bench:session-open` | ✅ 通过 |
| `npm audit --omit=dev --audit-level=low` | ✅ **0 vulnerabilities** |

总体判断：**架构和工程约束质量较高，但存在少量高风险安全边界缺口，以及大会话
尾部缓存的实际内存保留问题。冗余代码以死文件、历史功能残留和复制粘贴工具函数
为主，清理成本低、收益明确。**

---

## 1. 优先修复：安全与正确性

### P0-1. `/api/file-tree/reveal` 命令注入

**位置**：`app/api/file-tree/reveal/route.ts:17-29`

```ts
command = isDir ? `open "${targetPath}"` : `open -R "${targetPath}"`;
exec(command, ...)
```

**问题**：路径通过字符串拼接进入 shell。只要项目内存在文件名包含 `"`、`$()`、
反引号等字符，用户点击 “Reveal” 就可能执行任意命令。路径虽然在允许根目录内，
但仓库内容本身不可信。

**建议**：改用 `execFile` + 参数数组，完全不经过 shell：

```ts
execFile("open", [isDir ? targetPath : "-R", targetPath])
// Windows: execFile("explorer", ["/select,", targetPath])
// Linux:  execFile("xdg-open", [dir])
```

**回归测试**：构造含 `"`、`$()`、反引号的文件名，断言只作为参数传递。

---

### P0-2. 认证配置损坏时 fail-open

**位置**：`proxy.ts:15-22,62-65`；`lib/auth.ts:43-52`

```ts
function getAuthConfig(): AuthConfig | null {
  try {
    // ...
    return JSON.parse(readFileSync(authFile, "utf8")) as AuthConfig;
  } catch {
    return null;
  }
}
```

```ts
const authConfig = getAuthConfig();
if (!isAuthEnabled(authConfig)) return NextResponse.next();
```

**问题**：文件存在但读取失败、JSON 损坏或写到一半时返回 `null`，而
`isAuthEnabled(null) === false`，认证被静默关闭。与 `writePrivateFileAtomicSync`
的防截断设计意图相矛盾。

**建议**：区分三种状态：

| 状态 | 行为 |
|---|---|
| 文件不存在 | 未配置密码，按现有 open-LAN 流程 |
| 文件存在但不可读/不可解析 | **fail closed**（500/503 或强制登录） |
| 文件正常且 `enabled: false` | 明确禁用 |

同时让 `proxy.ts` 与 `lib/auth.ts` 共用同一份 auth config 读取逻辑，避免判断分叉。

---

### P1-1. 同源 SVG/HTML 预览可能造成存储型 XSS

**位置**：
- `app/api/files/[...path]/route.ts`：`image/svg+xml` 走 `streamFile()`，没有
  `Content-Disposition`；`raw=1` 的 HTML 也会内联返回。
- `components/MarkdownRenderer.tsx:418-462`：本地图片会生成
  `<a target="_blank" href="/api/files/...?...&type=read">`。

**问题**：用户点击仓库里的恶意 `.svg` 时，SVG 会作为**同源顶层文档**打开并执行
脚本，从而以当前 Annovibe 会话身份调用 API。普通 `<img>` 加载不受影响。

**建议**：

- 对 `svg` / `html` 的 `raw` 或顶层读取返回 `Content-Disposition: attachment`；或
- 加 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`。

---

### P1-2. 项目内写入/执行接口绕过 file-access 边界

`lib/file-access.ts` 是 `/api/files`、`/api/file-tree/*`、`/api/file-watch`、
`/api/images/upload` 的统一授权层，但以下接口直接使用请求里的 `cwd` / `filePath`：

| 接口 | 行为 | 证据 |
|---|---|---|
| `POST /api/skills/install` | 以任意 `cwd` 为子进程工作目录执行 `npx skills add` | `app/api/skills/install/route.ts:255,263` |
| `PATCH/DELETE /api/im/project` | 在任意目录写 `.annovibe/im.json`、注册项目 | `app/api/im/project/route.ts:58,86` |
| `POST /api/plot-kernels` | 在任意 `cwd` 写 `.pi/warmplot.json` | `app/api/plot-kernels/route.ts:146` |
| `POST /api/memory/promote` | 向任意 `cwd/MEMORY.md` 追加内容，且可能跟随 symlink | `app/api/memory/promote/route.ts:25` |
| `POST /api/apps` | 以任意 `cwd` 启动外部进程 | `app/api/apps/route.ts` + `lib/external-app-manager.ts` |

这不是“未登录可调用”的问题（都受认证保护），而是**写边界不一致**：有的路径走
白名单，有的完全没有。

**建议**：抽一个 `authorizeProjectCwd(cwd)`，至少统一做：

- `getAllowedFileRoots()` + `isExistingFilePathAllowed(cwd)`；
- 对最终写入目标用 `isNewFilePathAllowed()`，防止 symlink 逃逸。

---

### P1-3. Windows 盘根目录会被规范化成非法路径

**位置**：`lib/session-paths.ts:27-35`

```ts
const resolved = resolve(trimmed);
if (resolved.length > 1 && (resolved.endsWith("/") || resolved.endsWith("\\"))) {
  return resolved.slice(0, -1);
}
```

**问题**：Windows 上 `resolve("C:\\")` 仍是 `C:\`，这段会把它变成 `C:`。`C:` 在
Windows 表示“当前盘当前目录”，不是根目录，后续 `isPathWithinRoots`、session 目录
映射、项目注册都会出错。

**建议**：用 `path.parse(resolved).root === resolved` 判断根目录，只对非根路径去掉
尾部分隔符。

---

### P1-4. 尾部读取的 skeleton 缓存会保留几乎整份文件内容

**位置**：`lib/session-tail.ts:25,544-557,1077-1085,1314`

- ≤64KB 的行会被完整 `JSON.parse`，`parsed` 放进 `sk.entry`；
- `rememberSkeleton()` 把这个 skeleton 数组放进缓存；
- 缓存上限是 `MAX_SKELETON_FILES = 16`。

**实测**（15.4MB、3000 条普通消息）：

```text
fileSize:        15440796
withEntry:       3000
retainedApprox:  15437667   # 几乎等于文件大小
```

也就是说，**“尾部读取”只对超长行生效，普通小行仍然整份进入堆并缓存**。浏览 16 个
50MB 会话，可能保留接近 800MB；同一会话 mtime 多次变化还会在 16 个槽位里保留多个
版本。

**建议**：

- `rememberSkeleton()` 前丢掉 `entry`，只保留 id/parent/type/timestamp/role/preview
  等字段；
- 页面正文统一用 `pread` 回读；
- 缓存从“16 个文件”改为**字节预算**，或至少按文件路径替换旧版本；
- `scripts/bench-session-open.mjs` 增加 `retainedSkeletonBytes` 断言，而不只是
  `bodyBytesParsed`。

---

### P2-1. ChatWindow 的事件拦截器实际每帧都会被覆盖

**位置**：`components/ChatWindow.tsx:336-347`、`hooks/useAgentSession.ts:1173`

```ts
// ChatWindow
const origHandler = handleAgentEventRef.current;
useEffect(() => {
  handleAgentEventRef.current = (event) => { ...; origHandler?.(event); };
}, [origHandler, handleAgentEventRef]);
```

```ts
// useAgentSession，每次 render
handleAgentEventRef.current = handleAgentEvent;
```

`useAgentSession` 每次 render 都会把 ref 重新赋值为原始 handler，因此包装函数只活到
下一次 render；`origHandler` 又是原始 handler，effect 不会重跑。结果是 `runStartedAt`
的拦截基本失效。

**建议**：把 `runStartedAt` 的维护放进 `useAgentSession` 的 reducer/effect，或提供稳定
的 `subscribeAgentEvent`，不要让组件直接改 ref。

---

### P2-2. `ws` 不是直接依赖

**位置**：`bin/annovibe-im-gateway.js:22`、`lib/im/wecom.ts:5`

`package.json` 的 dependencies 里没有 `ws`，目前它只是 `@earendil-works/pi-ai` →
`openai` 的传递依赖。`npm` 今天把它提升到顶层，所以能跑；依赖树变化或更严格的安装
方式下，gateway 会在运行时 `Cannot find module 'ws'`。

**建议**：

- 把 `ws` 加入 `dependencies`；
- 同步更新 `scripts/check-npm-pack.mjs` 的 `ALLOWED_RUNTIME_DEPENDENCIES`；
- 如果确认 `lib/im/wecom.ts` 是死代码，直接删除，只保留 gateway 的 JS 实现。

---

### P2-3. 登录 `redirect` 参数可被滥用

**位置**：`app/login/page.tsx:29,50,92`

```ts
const redirect = searchParams.get("redirect") ?? "/";
// 登录成功后
window.location.href = redirect;
```

攻击者可构造 `?redirect=https://evil.com` 甚至 `javascript:`。虽然需要用户完成登录，
但仍是开放重定向/XSS 风险。

**建议**：

```ts
const safeRedirect = redirect.startsWith("/") && !redirect.startsWith("//") ? redirect : "/";
```

---

### P2-4. 其他小问题

- **`/api/search` 全量扫描**：`app/api/search/route.ts:73-81` 对每个会话
  `getSessionEntries()` 完整解析，没有扫描字节/时间预算。622 个会话、51MB 文件时一次
  搜索可能长时间占用事件循环。建议增加 `maxSessions` / `maxBytes` / 时间预算，并返回
  `truncated`。
- **会话列表 messageCount 只统计头部 5KB**：`lib/session-reader.ts:241` 用
  `countMessageMarkers(headText)`，侧栏 `components/SessionTreeItem.tsx:213` 显示的
  “N msgs” 对长会话会严重偏小。可以标注为近似值，或在 projection 中补真实计数。
- **错误信息泄露**：`app/api/agent/[id]/events/route.ts:41` 直接返回
  `Failed to start agent: ${error}`；`app/api/sessions/[id]/auto-name/route.ts:41`
  直接返回 `errorDetail(error)`。与 `api-error` 的策略不一致，建议改用
  `apiErrorResponse`（domain 错误再 `expose: true`）。
- **`/api/internal/runtime` 手写 token 比较**：`app/api/internal/runtime/route.ts`
  用 `===` 比较，建议复用 `hasInternalToken()` 的 constant-time 比较。
- **登录限流可被用来 DoS**：不信任代理头时所有客户端共用 `direct-client` key，5 次
  失败会锁所有人。可接受，但值得意识到。
- **`safeStringify` 的 `close` 任务每次回扫输出数组**：`lib/safe-json.ts:101-118`
  在深树兜底路径上是 O(n²)。可以直接在 task 中带上 `closeToken`，避免回扫。

---

## 2. 冗余代码与设计

### 2.1 明确的死文件 / 死模块

| 文件 | 行数 | 状态 |
|---|---:|---|
| `components/ProjectContext.tsx` | 252 | 无任何引用 |
| `components/ToolPanel.tsx` | 143 | 组件未被渲染，只有 `import type { ToolEntry }` |
| `hooks/useStreamSnapshot.ts` | 32 | 无任何引用 |
| `lib/im/wecom.ts` | 342 | 无任何 import；gateway 已用 JS 重写 |
| `lib/im/reply-clean.ts` | 25 | 无引用；gateway 内有同名实现 |
| `lib/im/cancel-commands.ts` | 33 | 无引用；gateway 内有同名实现 |
| `app/api/default-cwd/route.ts` | 23 | 前端无调用；且它创建 `~/annovibe/workspace`，但 `file-access` 只放行 `~/pi-cwd-*` |
| `app/api/plot-kernels/status/route.ts` + `stop/route.ts` + `lib/plot-kernel-status.ts` | 18 + 41 + 318 | 仓库内无前端消费者，疑似 Workbench 遗留；删除前需确认外部 API 合同 |
| `lib/visualization-harness.md` | — | 被 seed 成 `HARNESS.md`，但 `rpc-manager.ts:1364` 又明确跳过 `isVisualizationHarness` 内容；实际不会进入 prompt |
| `public/next.svg` / `vercel.svg` / `window.svg` | — | 无引用 |
| `tailwind.config.ts` | — | Tailwind v4 未通过 `@config` 加载它，实际未生效 |

`lib/im/wecom.ts` 尤其值得注意：它和 `bin/annovibe-im-gateway.js` 是同一套 WeCom
协议的两份实现，已经出现细微差异。要么删掉 TS 副本，要么把可共享逻辑抽成真正被
gateway 引用的模块，否则以后一定 drift。

### 2.2 死导出

没有仓库内消费者的导出包括：

- `lib/session-reader.ts` `listSessionsByCwds`
- `lib/session-list-cache.ts` `invalidateSessionListCache`（注释自己写了 legacy alias）
- `lib/session-index-watch.ts` `getLatestRevision` / `isWatchDegraded`
- `lib/file-access.ts` `getAdditionalAllowedRoots` / `invalidateAllowedFileRoots` /
  `isFilePathAllowed`
- `lib/projects.ts` `setProjectHidden`（hidden 字段没有 API 可设置）
- `lib/widget-prompt.ts` `hasVisualizationIntent` / `withVisualizationHarness`
- `lib/agent-event-model.ts` `needsCompletedMessage`（hook 里又内联了一份相同判断）
- `lib/auth.ts` `disableAuth`
- `lib/brand.ts` `LEGACY_APP_COMMAND`
- `lib/types.ts` `SessionHeader` / `RpcSessionState`
- `components/ToolCallContent.tsx` `ToolCallExpandedContent`
- `components/file-tree/cache.ts` `indexNodes` / `getParentPath`

建议集中在一次 “dead code removal” PR 清掉，并让 `tsc` / lint 继续守住。

### 2.3 重复实现

| 重复内容 | 位置 | 说明 |
|---|---|---|
| `useIsMobile` ×4 | `AppShell.tsx:78`、`ChatWindow.tsx:65`、`ChatInput.tsx:319`、`MessageViewParts.tsx:83` | 断点语义不一致：`max-width: 768px` / `767px` / `innerWidth <= 768` |
| `Toggle` ×4 | `SettingsDialog.tsx:34`、`SessionsConfig.tsx:39`、`TOTPConfig.tsx:27`、`SkillsConfig.tsx:46` | 前三份几乎逐行相同 |
| `Field` / `EmptyState` / `formatBytes` / `formatDuration` / `shortenPath` / `clamp` | `ModelsConfig`、`PlotKernelsConfig`、`ProjectImPanel`、`ToolsPanel`、`FileExplorer`、`FileViewerParts`、`FilePreviewWindow`、`InteractiveAppModal` | 典型 copy-paste |
| 可拖拽窗口的 drag/resize/maximize | `FilePreviewWindow.tsx` 与 `InteractiveAppModal.tsx` | 各约 120 行近似逻辑，建议抽 `useFloatingWindow` |
| pending 本地消息确认块 | `hooks/useAgentSession.ts:611-634` 与 `845-868` | `loadSession` / `loadContext` 重复约 25 行 |
| 附件/图片/steer/follow-up 处理 | `handleSend` / `handleSteer` / `handleFollowUp` | 文档附录、图片能力判断、pending message 构造重复 |
| `messagesMatch` / `sameMessageValue` / `sameMessageShape` | `agent-event-model.ts:99`、`completion-overlay.ts:32`、`message-identity.ts:36`、`useAgentSession.ts:188` | 四种“消息相等”语义，建议明确分层并复用 |
| skills 安装输出解析 | `app/api/skills/install/route.ts` 与 `app/api/skills/update/route.ts` | `cleanOutput` / `isSuccessfulInstall` / `tailOutput` / ANSI 正则重复 |
| `stableXxxSnapshot` + `retryAfterMs` | `app/api/projects/route.ts` 与 `app/api/sessions/route.ts` | 两个路由近似模板 |
| `sessionIdFromPath` | `app/api/sessions/[id]/route.ts` 与 `lib/session-reader.ts` | 完全相同的正则 |
| `directoryExists` ×4 | `agent/[id]`、`agent/[id]/events`、`agent/[id]/prepare`、`sessions/[id]` | 建议放 `lib/fs-utils.ts` |
| `normalizeProvider` ×3 | `app/api/models/route.ts`、`debug-models/route.ts`、models 相关 | 建议放 `lib/model-scope.ts` 或 provider 工具 |
| `getShikiModule` / 语言别名表 | `lib/shiki-highlighter.ts` 与 `lib/streamdown-shiki-plugin.ts` | 两份 Shiki 初始化 + alias 缓存 |
| atomic write | `lib/atomic-file.ts` vs `session-meta-store` / `session-projection-cache` / `projects.ts` / `im/config.ts` | 后几处自己实现 temp+rename，权限也不一致 |
| `constantTimeEqual` / `isSubsequence` | `api-auth.ts` vs `auth-token.ts`；`file-fuzzy.ts` vs `model-scope.ts` | 目前为了 `node --test` 故意复制，有注释说明；可考虑 `.ts` 扩展名导入或共享无 import 模块 |

### 2.4 设计层面的冗余

- **`lib/stream-session-manager.ts` 与 `lib/streaming-message.ts` 双份流式消息组装**：
  `stream-session-manager` 维护 `accumulatedText` / `toolCalls` / `toolResults` /
  `statusText` / `streamingMessage`，但外部实际只使用 `.phase`
  （`hooks/useAgentSession.ts:1725`），`useStreamSnapshot` 又是死文件。建议把它缩成
  “流存活/重连状态注册表”，渲染统一走 `streaming-message`。
- **`lib/visualization-harness.md` 的 seed/跳过逻辑**：`bin/pi-web.js:980` 会把它复制成
  `HARNESS.md`，`rpc-manager.ts:1364` 又因 `isVisualizationHarness()` 跳过它。新用户会
  得到一个实际不生效的 HARNESS.md，属于遗留设计。
- **`hidden` 项目字段**：注册表、类型、`listProjects` 都支持 hidden，但没有 UI/API
  设置它，`setProjectHidden` 也没人调用。要么补 API，要么删掉字段和逻辑。
- **`/smoke` 页面与 `/api/smoke/prompt-admission` 进入生产构建**：
  `app/smoke/page.tsx` 还硬编码了 `REPO_ROOT = "/Volumes/data/github/seqyuan/annovibe"`。
  CI 需要它们，但发布包也会包含。建议用环境变量开关（如
  `ANNOVIBE_ENABLE_SMOKE=1`）或移到独立测试应用。
- **`@codemirror/language` 直接 import 但未在 package.json 声明**：
  `components/CodeMirrorEditor.tsx:7` 使用它，目前靠 `codemirror` 元包的传递依赖。
  如果删除 `codemirror` 元包，必须显式加入 `@codemirror/language`。

---

## 3. 建议的处理顺序

1. **P0 安全补丁**
   - `reveal` 改 `execFile`
   - auth config fail-closed
   - SVG/HTML raw 响应加 `attachment` / CSP
   - 统一项目写入接口的 file-access 校验

2. **P1 大会话与稳定性**
   - skeleton 缓存去 `entry` + 字节预算
   - `/api/search` 增加扫描预算
   - Windows `canonicalizeCwd` 根目录修复
   - `ws` 直接依赖

3. **死代码清理 PR**
   - `ProjectContext`、`ToolPanel`、`useStreamSnapshot`、
     `lib/im/wecom|reply-clean|cancel-commands`、`default-cwd`、
     `plot-kernels/status|stop`（确认外部调用后）
   - 死导出与 `visualization-harness` seed/跳过路径

4. **重复逻辑收敛**
   - `useMediaQuery` / `Toggle` / `Field` / `formatBytes`
   - `useFloatingWindow`
   - `loadSession` / `loadContext` 的 pending 确认逻辑
   - Shiki 初始化、atomic write、skills 输出解析

5. **补回归测试**
   - auth config 损坏 → 拒绝
   - Windows 盘根 `canonicalizeCwd`
   - tail skeleton 缓存保留字节上限
   - login redirect 白名单
   - `reveal` 的路径含 `"` / `$()` 时不进入 shell

---

## 4. 值得保留的部分

- `lib/api-auth.ts` + `proxy.ts` 的路径分类思路（public / internal / gateway /
  memory / session）是正确的，ADR-0004 也解释得清楚。
- `lib/agent-event-model.ts` 把事件决策与副作用分离，纯函数可测试；`stream-delta-batcher`
  的 I1/I2/I3 约束写得明确。
- 大会话方向（turn 对齐窗口、projected tree、deferThinking/deferMedia、message
  identity reuse、markdown 前缀冻结）是对的，问题主要集中在缓存保留和少量实现细节。
- 311 个单测、CI 的 tsc/lint/build/browser smoke、API 凭据矩阵测试、benchmark
  脚本，都是这个项目明显优于同类项目的地方。

---

## 5. 备注

- 当前工作区有未提交改动（`docs/superpowers/`、`.cursor/` 及 large-session 相关
  文件）。本文的代码引用以审查时的工作区为准。
- `plot-kernels/status|stop`、`lib/im/wecom.ts` 等“无仓库内消费者”的模块，删除前
  应确认是否有仓库外脚本/文档依赖；如果它们是对外 API，请改为显式标记并在
  `docs/` 中登记，而不是留成看似可用的死代码。
