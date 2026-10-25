# 方案：API 认证边界加固与安全修复（v0.8.138）

> 状态：executed（Phase 0–4 已完成并验证；Phase 5 待 push 确认）
> 日期：2026-10-25
> 基线：`main@7915e1a`（v0.8.137）
> 触发来源：2026-10-25 项目 review（P0 认证绕过链已实测复现）

---

## 1. 目标与非目标

### 目标

1. 关闭「由请求头推导本地信任」造成的**远程无认证 agent 执行链**。
2. 把 IM / memory / internal 三类「sidecar」凭据从 **Host/XFF 推断**改为**显式密钥**。
3. 让 `PATCH /api/skills` 重新落回 ADR-0001 规定的单一文件边界。
4. 修复 review 中确认的认证/凭据类缺陷（`web-auth.json` 权限、token 无过期、
   TOTP 死代码、`/api/debug-models` 公开、`/api/internal/runtime` 在开启密码后不可用）。
5. 升级 Next.js 到已修复安全公告的版本。
6. 把这次事故的约束写进 `AGENTS.md` + 新增 ADR，避免回退。

### 非目标（本批次明确不做）

- 不重写 `useAgentSession` / 拆巨型组件。
- 不补全 71 处 `String(error)` 的对外错误脱敏（单独批次，见 §9）。
- 不做 git 历史重写（只在当前 HEAD 解除跟踪 + 轮换凭证）。
- 不处理 pi SDK 内置 `undici` 的传递漏洞（需 SDK major 升级，见 §8）。
- 不改动业务功能、交互、样式。

---

## 2. 威胁模型与不变量

攻击者能力假设：能访问被绑定到 LAN 的端口（README 支持的部署形态），
**不能**读取服务器文件系统，能任意设置请求头（`Host`、`X-Forwarded-For`、
`Origin`、`Sec-Fetch-Site`、`Authorization`）。

### 不变量（本次修复后必须成立，后续变更不得破坏）

| 编号 | 不变量 |
|---|---|
| I1 | 任何 `/api/*` 的可变操作只接受三种凭据：**session cookie**、**gateway bearer token**、**internal token**。绝不由 `Host` / `X-Forwarded-For` / 请求 URL 的 hostname 推导信任。 |
| I2 | 文件写路径只能经 `lib/file-access.ts` 校验，或经「服务端已生成的白名单集合成员」校验。不存在第三种。 |
| I3 | 含凭据/密钥的文件（`web-auth.json`、`im/gateway.json`、`im-secrets/*.json`）必须以 `0600` 原子写入。 |
| I4 | 本次变更不得降低既有能力：Host allowlist、Origin same-origin、登录限流、TOTP、项目信任。 |
| I5 | 「无密码模式」（`auth.enabled === false`）行为不变：仍受 Host/Origin 校验保护，但不引入新的凭据要求。 |

---

## 3. 现状证据（可复现）

在仓库代码上启动临时实例（`PI_CODING_AGENT_DIR=/tmp/... next dev -p 30142 -H 0.0.0.0`，
写入 `web-auth.json` 使 `authEnabled=true`），从 **LAN IP** 访问：

| 请求 | 结果 | 期望 |
|---|---|---|
| `GET /api/sessions`（无 cookie） | `401` | 401 ✅ |
| `GET /api/im/gateway-token`（无 cookie，无 Host 伪造） | `401` | 401 ✅ |
| `GET /api/im/gateway-token`（`Host: localhost`） | **`200` + 返回 token** | 401 ❌ |
| `POST /api/im/turn`（`Host: localhost` + 配对码） | **`{"ok":true,"paired":true}`，白名单被写入 `attacker-1`** | 401 ❌ |
| `POST /api/im/turn`（不伪造 Host） | `401` | 401 ✅ |
| `PATCH /api/skills`（已登录，`filePath=/tmp/av-outside.txt`） | **`{"success":true}`，文件被改写** | 403 ❌ |
| `GET /api/internal/runtime`（`x-annovibe-internal-token`） | **`401`**（CLI 拿不到运行状态） | 200 ❌ |

根因位置：

- `proxy.ts:34-47,71` —— `isLocalHostRequest()` 只看 `nextUrl.hostname`/`Host` 头；
  `isLocalSidecarApiPath()` 对 `/api/im/*`、`/api/memory/*` 整体豁免。
- `lib/im/gateway-auth.ts` —— `isLocalHostRequest()` 还信任 `X-Forwarded-For: 127.0.0.1`；
  `verifyGatewayToken()` 在「未配置 token」时回退到上述判断。
- `app/api/im/gateway-token/route.ts` —— 自身在豁免路径内，且只做同一个可伪造判断。
- `app/api/im/project/route.ts` —— **完全没有** token 校验（GET/PATCH/DELETE），
  且响应体里回传 `gatewayToken`；PATCH 还会 `upsertProject(cwd)`（等于扩张文件 allow-list 根）。
- `app/api/skills/route.ts:23-57` —— 只 `existsSync` 就写。
- `proxy.ts:25-32` —— `/api/debug-models` 在 public 列表内，且每次 `ModelRuntime.create()` 无缓存。
- `proxy.ts` 未给 `/api/internal/*` 任何通道，路由自身校验永远走不到（先被 401）。

---

## 4. 设计决策

### 4.1 凭据通道（替代 Host 推断）

新增 `lib/api-auth.ts`，只做纯函数事（**不含** HMAC 校验，那份逻辑留在 `auth-token.ts`）：

```ts
export type ApiAccessClass = "public" | "internal" | "gateway" | "memory" | "session";
export function classifyApiPath(pathname: string): ApiAccessClass;  // 唯一的路由分类真相（含 public 列表）
export function hasBearerCredential(req: Request): boolean;          // Authorization: Bearer <非空>
export function hasInternalToken(req: Request): boolean;             // x-annovibe-internal-token === env（timing-safe，长度不等直接 false）
```

把 `proxy.ts` 现有的 `isPublicPath()` 一并搬进 `classifyApiPath()`：proxy 里只剩「分类 +
分支」，分类表本身可被单测直接锁定（这是本次漏洞的核心可回归点）。

**实现约束（容易踩坑）**：
- `classifyApiPath()` 只接受 `pathname`，**仅对 `/api` 路径有意义**；页面路径的重定向逻辑仍留在
  proxy（`isApiRequest = pathname === "/api" || pathname.startsWith("/api/")`）。
- 匹配前先去掉尾部 `/`（`/api/im/turn/` 必须与 `/api/im/turn` 同档）；gateway 集合用
  **精确集合**，不得用前缀，避免 `/api/im/turn-anything` 蹭到通道。
- 未知 API 路径默认 `session`（fail-closed）。
- `lib/api-auth.ts` 必须保持 edge 兼容：不引 `node:fs` / `node:crypto`。
  常数时间比较复用 `lib/auth-token.ts` 导出的 `constantTimeEqual`（纯 JS，且 proxy 已 import 该模块）。

`proxy.ts` 的新判定顺序（`classifyApiPath` 的结果决定走哪一支）：

```
1. Host / Origin 校验（不变，且必须保持在最前 —— 它也是 Bearer 通道的 CSRF 防线）
2. auth 未启用 → 放行（I5）
3. class = public   → 放行
4. class = internal → hasInternalToken 放行，否则落入 cookie 校验
5. class = gateway  → hasBearerCredential 放行（路由内 verifyGatewayToken 再验签），否则回落 cookie 校验
6. class = memory   → hasInternalToken 放行，否则回落 cookie 校验
7. session cookie 校验（含 Host 已校验）→ 放行 / API 返回 401 / 页面重定向 /login
```

注意第 5 支的 `Bearer` 只证明「调用方自认为 sidecar」，**真正的鉴权在路由内**
（`/api/im/turn|cancel|projects` 三个路由都已调用 `verifyGatewayToken`，已核对）。

**为什么 proxy 只检查「有没有 Bearer」而不验签**：token 在进程内的
`readGatewayState()` 中，proxy 属于 Edge/Node 中间件层，读文件不划算；路由已经调用
`verifyGatewayToken()`。proxy 的职责只是「不要用 cookie 把合法 sidecar 拦掉」。
风险：任何 Bearer 字串都能穿过 proxy —— 因此**该集合必须精确**，且集合内每个路由
都必须自己验签（§4.3 有强制校验清单 + 测试）。

**被否决的方案**：
- (a) 保留 Host 判断但增加「socket remoteAddress 必须是 loopback」——
  通过 `--hostname 0.0.0.0` 绑定时所有连接都来自 LAN 地址，仍要额外拿 socket，
  Next middleware 拿不到稳定值；且在反代后进一步失真。放弃。
- (b) 让 gateway 也带 session cookie —— 需要把用户密码派生密钥交给子进程，扩大暴露面。放弃。
- (c) 只删 `/api/im/gateway-token`、保留 Host 豁免 —— 不成立：`/api/im/project` 仍可无认证改写配置并回传 token。放弃。

### 4.2 gateway token 的引导（不再依赖 HTTP 端点）

事实核对（决定了改动范围）：

- gateway 每次请求都调 `getToken()`，而它是 `process.env.ANNOVIBE_GATEWAY_TOKEN || readGatewayToken()`，
  `readGatewayToken()` **每次读文件**；启动时若无 token 会自己生成并写 `gateway.json`。
- 服务端 `ensureImGatewayToken()` 也是「有则读、无则生成并写」。
- 两者写入同一个 `~/.pi/agent/im/gateway.json`，语义幂等。

因此：**删除 `GET /api/im/gateway-token` 与 gateway 的 `syncGatewayTokenFromServer()`**，
让两侧都走 `gateway.json`。已核对 `ImGateway.start()` 的顺序：先
`writeGatewayState({ token: readGatewayToken() || randomBytes(32) })`，再
`await syncGatewayTokenFromServer()` —— 删掉 sync 不会造成「没有任何 token」的空窗。
首次启动的极小竞态（两侧同时生成）由「每次请求读文件」自然收敛：最后写入者生效，
下一请求即匹配。

同时把 gateway 的两处过时提示改掉：`formatImApiError()` 里
「gateway token is synced (restart …)」与「must reach annovibe on localhost」不再成立。

### 4.3 `/api/im/*` 逐路由策略表（实施时按此表核对，不按前缀猜）

| 路由 | 调用方 | 凭据 | 现有校验 | 本次改动 |
|---|---|---|---|---|
| `/api/im/turn` | gateway | Bearer | `verifyGatewayToken` | 保持；verify 去掉 localhost 回退 |
| `/api/im/cancel` | gateway | Bearer | `verifyGatewayToken` | 同上 |
| `/api/im/projects` | gateway | Bearer | `verifyGatewayToken` | 同上 |
| `/api/im/project` | Web UI | cookie | 无 | 由 proxy 覆盖；响应继续回传 gatewayToken（已登录） |
| `/api/im/session-ids` | Web UI | cookie | 无 | 由 proxy 覆盖 |
| `/api/im/gateway-status` | Web UI | cookie | 无 | 由 proxy 覆盖 |
| `/api/im/gateway-token` | gateway | — | 可伪造判断 | **删除** |

`verifyGatewayToken()` 新语义：**没有配置 token ⇒ 一律 401**（不再回退 localhost）；
比较使用 timing-safe；保留对 `ANNOVIBE_GATEWAY_TOKEN` 环境变量的一级支持（现有行为）。

### 4.4 `/api/skills` 的写边界

`PATCH` 改为要求 `{ cwd, filePath, disableModelInvocation }`，服务端：

```
skills = await loadSkillsWithInstallInfo(cwd)
allowed = new Set(skills.map(s => normalizeSlashes(realpath(s.filePath))))
if (!allowed.has(normalizeSlashes(realpath(filePath)))) → 403
```

即「成员白名单」而非路径前缀判断，天然覆盖 `~/.pi/agent/skills`、包内 skills、
`.agents/skills`、settings 指定路径，且不引入新的根。`SkillsConfig.tsx` 增传 `cwd`（已持有）。

### 4.5 其余修复的选型

| 问题 | 选型 | 理由 |
|---|---|---|
| `web-auth.json` 0644 | `writePrivateFileAtomicSync()` | 现成实现，注释里本来就点名 auth.json |
| `im-secrets/*.json`、`im/gateway.json` 0644 | `writePrivateJsonFile()`（`writeJsonFile` 增 0600 变体） | 项目内 `.annovibe/im.json` 仍需可共享，保持 0644 |
| `bin/pi-web.js` 写 auth | `{ mode: 0o600 }` + `chmodSync` 兜底已存在文件 | bin 不可 import TS |
| token 无过期 | `verifyAuthToken` 校验 payload 时间戳，上限 30d；与 cookie `Max-Age` 对齐 | 向后兼容（旧 token 也带时间戳） |
| 默认密钥兜底 | 删除 `createAuthToken/verifyAuthToken` 的 `secret?` 可选默认 | 两处调用点都显式传参，编译期即可保证 |
| TOTP `check-recovery` | **删除该分支** | 无任何调用方；登录流程已在 `/api/auth/login` step 2 处理 recovery code；且分支有 `req.json()` 二次读取 bug |
| `isIpTrusted(null)` | 返回 `false` | `untrusted` 模式在无法取 IP 时应「要求 TOTP」，不能静默跳过 |
| `/api/debug-models` | 移出 public 列表 | 调试端点不该暴露；路由本身保留 |
| `/api/internal/runtime` | proxy 增加 internal token 通道 | 修 CLI 状态/自动重启失效 |

### 4.6 依赖升级

`next` / `eslint-config-next` `16.2.1 → 16.4.3`（非 major，`npm audit` 给出的修复版本）。
`sharp` / `postcss` 由 Next 的传递依赖一并收敛。升级后必须重跑 §6 全部门禁。

---

## 5. 变更清单（按实施顺序）

### Phase 0 — 凭证轮换与仓库卫生（无代码风险）

1. `~/.pi/agent/im/gateway.json` 的 `token` 作废（删除该字段，由下次读取代为重新生成；
   本次 review 中该 token 曾出现在终端输出）。
2. `git rm --cached .annovibe/im.json .annodex/im.json`；`.gitignore` 增
   `.annovibe/`、`.annodex/`；本地文件保留、`pairingCode` 重新生成（旧码已进历史，
   `pairUserIfCodeMatches` 会直接写白名单）。
3. 记录：`botId` 视为已泄露（非密钥，但结合 pairing code 曾是完整利用链）。

### Phase 1 — 认证边界（P0）

| 文件 | 变更 |
|---|---|
| `lib/api-auth.ts` | 新增（§4.1） |
| `lib/api-auth.test.mjs` | 新增：路径归属、Bearer/Internal 判定、无 env 时 internal 必须为 false |
| `proxy.ts` | 删除 `isLocalHostRequest`/`isLocalSidecarApiPath` 的 host 推断，改为 §4.1 顺序；`/api/debug-models` 移出 public |
| `lib/auth-token.ts` | 导出 `constantTimeEqual` 供 api-auth 复用 |
| `lib/im/gateway-auth.ts` | 删除 `isLocalHostRequest` 与 XFF 逻辑；无 token ⇒ 401；timing-safe |
| `app/api/im/gateway-token/route.ts` | 删除文件 |
| `bin/annovibe-im-gateway.js` | 删除 `syncGatewayTokenFromServer()` 及其调用；保留 `readGatewayToken()`/自生成路径；`gateway.json` 写 0600 |
| `lib/im/config.ts` | `writeJsonFile` 拆出 `writePrivateJsonFile`（0600 原子）。按调用点逐一改：`writeJsonFile(133,240)` 项目配置保持 0644；`writeJsonFile(136,255)` `im-secrets` 与 `writeJsonFile(311)` `gateway.json` 改 0600；`writeJsonFile(145,293)` session 映射保持 0644 |

### Phase 2 — 写边界与依赖（P1）

| 文件 | 变更 |
|---|---|
| `app/api/skills/route.ts` | PATCH 按 §4.4 校验 |
| `components/SkillsConfig.tsx` | PATCH 请求体增 `cwd` |
| `lib/skills-path-guard.ts` + 测试 | 新增：`isLoadedSkillPath(filePath, skills)` 纯函数（realpath + 归一化，可注入 realpath 以便测试） |
| `package.json` / `package-lock.json` | `next`、`eslint-config-next` → `16.4.3` |

### Phase 3 — 凭据卫生（P2）

| 文件 | 变更 |
|---|---|
| `lib/auth.ts` | `saveAuthConfig` → `writePrivateFileAtomicSync` + 目录 0700；删除 TOTP `check-recovery` 分支；`isIpTrusted(null) → false`（见下方影响说明） |
| `lib/auth-token.ts` | 30 天过期校验；删除 secret 默认值 |
| `app/api/auth/totp/route.ts` | 删除 `check-recovery`；`GET` 增加 `proxyHeaderTrusted` 字段供 UI 提示 |
| `components/TOTPConfig.tsx` | `untrusted` 模式下若 `proxyHeaderTrusted === false` 显示警告 |
| `bin/pi-web.js` | 3 处 auth 写入 `{ mode: 0o600 }` + `chmodSync` 兜底已存在文件；`mkdirSync` 补 `mode: 0o700` |

**`isIpTrusted(null) → false` 的影响必须知情**：在没有 `ANNOVIBE_TRUST_PROXY_HEADERS=1` 且
未经过反代的部署里，`getClientIp()` 恒为 `null`，因此 `requireMode: "untrusted"` 会变成
「永远要求 TOTP」。这是安全侧的正确默认（无法判断来源就不该跳过二次验证），但会让该模式
在直连场景下失去意义 —— 所以 `GET /api/auth/totp` 增加 `proxyHeaderTrusted` 字段，
UI 在该模式下显式提示「需要反代 + 环境变量才能按网段跳过」。默认的 `always` 模式不受影响。

### Phase 4 — 健壮性（P3，低风险）

| 文件 | 变更 |
|---|---|
| `app/error.tsx` / `app/global-error.tsx` | 新增最小错误边界（中文文案 + 重试） |
| `app/api/file-watch/route.ts` | `data: ${JSON.stringify({ cwd })}` |
| `lib/session-meta-store.ts` | `metaPath()` 对 sessionId 做白名单字符校验（非法 ⇒ 视为无 meta）+ 测试 |

### Phase 4 附加：把 §6.2 矩阵固化到 `docs/manual-verify-checklist.md`

现有 checklist 没有覆盖 IM/internal/skills 数组，追加一节「凭据矩阵」，使回归不依赖本次
plan 文档存世。

### Phase 5 — 文档与发布

1. `docs/adr/0004-api-credentials.md`：新 ADR（I1 不变量 + 三条通道 + 逐路由策略表）。
2. `AGENTS.md`：新增「API 凭据」陷阱段（禁止 Host 推断、skills 写边界、gateway token 引导方式）；
   修正 pi 升级已完成、分支已合并的过期描述。
3. `docs/NEXT-SESSION-HANDOFF.md`：基线更新，标注本轮安全批次。
4. `CHANGELOG.md` + `package.json` 版本 `0.8.137 → 0.8.138`。
5. 本地 commit + annotated tag；**push 前暂停等确认**（Gate G1）。

---

## 6. 验证计划

### 6.1 自动门禁（每 Phase 结束都跑）

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test          # 现有 118 + 新增用例，全绿
git diff --check
```

新增单测（至少）：
- `lib/api-auth.test.mjs`：
  - `classifyApiPath` 全表：`/api/im/gateway-token` **必须** 归类为 `session`（回归锁，防止再有人加回 sidecar 豁免）；
    `/api/im/turn|cancel|projects` = `gateway`；`/api/im/project|session-ids|gateway-status` = `session`；
    `/api/memory/*` = `memory`；`/api/internal/*` = `internal`；`/api/imxx` 不得前缀误判。
  - `hasBearerCredential` 拒绝空/畸形（`Bearer`、`bearer  `、非 Bearer scheme）。
  - `hasInternalToken` 在 env **缺失或为空串**时恒 false；长度不等不得短路成功。
  - 尾部斜杠归一：`/api/im/turn/` 归为 `gateway`。
  - 未知 API 路径（如 `/api/nope`）= `session`（fail-closed）。
- `lib/skills-path-guard.test.mjs`：成员命中、symlink 逃逸、大小写/分隔符归一、非技能文件拒绝。
- `lib/auth-token.test.mjs`（新增）：过期 token 拒绝、未来时间戳容忍、无 secret 默认值。
- `lib/session-meta-store` 相关：非法 sessionId 不落盘。
- 扩 `lib/im`：`verifyGatewayToken` 无 token ⇒ false（不再看 Host/XFF）。

### 6.2 手工矩阵（临时实例，`PI_CODING_AGENT_DIR=/tmp/annovibe-verify`，端口 30142）

准备：

```bash
mkdir -p /tmp/annovibe-verify/im /tmp/annovibe-verify-project/.annovibe
node -e 'const b=require("bcryptjs");require("fs").writeFileSync("/tmp/annovibe-verify/web-auth.json",JSON.stringify({passwordHash:b.hashSync("verify-pass",10),enabled:true}))'
printf '{"token":"test-token"}' > /tmp/annovibe-verify/im/gateway.json   # 供 #7/#8
PI_CODING_AGENT_DIR=/tmp/annovibe-verify node_modules/.bin/next dev -p 30142 -H 0.0.0.0
```

修复后全部应满足「期望」列：

| # | 请求 | 期望 |
|---|---|---|
| 1 | LAN IP + 无 cookie → `/api/sessions` | 401 |
| 2 | LAN IP + `Host: localhost` → `/api/im/gateway-token` | **404/405（已删除）** |
| 3 | LAN IP + `Host: localhost` → `POST /api/im/turn`（无 Bearer） | 401 |
| 4 | LAN IP + `Host: localhost` → `PATCH /api/im/project` | 401 |
| 5 | LAN IP + `Host: localhost` → `POST /api/memory/promote` | 401 |
| 6 | LAN IP + `X-Forwarded-For: 127.0.0.1` → 上述任一路由 | 401 |
| 7 | LAN IP + 正确 Bearer → `GET /api/im/projects` | 200 |
| 8 | LAN IP + 错误 Bearer → `GET /api/im/projects` | 401 |
| 9 | LAN IP + internal token → `GET /api/internal/runtime` | 200 |
| 10 | LAN IP + 无凭据 → `/api/internal/runtime` | 401 |
| 11 | 登录后 `PATCH /api/skills` 指向 `/tmp/outside.txt` | 403 |
| 12 | 登录后 `PATCH /api/skills` 指向真实 `SKILL.md` | 200 且内容按预期变更 |
| 13 | 登录后 `GET /api/debug-models` | 200；登出后 | 401 |
| 14 | `Host: evil.example` → 任意 API | 403（Host allowlist 不被削弱） |
| 15 | 跨站 `Origin` + `Sec-Fetch-Site: cross-site` → 任意 API | 403 |
| 16 | 无密码模式（删 auth 文件）→ `/api/sessions` | 200（I5） |

网关侧冒烟：删除 `gateway.json` 后启动 `node bin/annovibe-im-gateway.js`，
应能自生成 token 并**不再请求** `/api/im/gateway-token`（日志中无 sync 行、无 401 报错）。

### 6.3 回归冒烟（真实数据目录只读路径）

`npm run dev` 启动，打开既有会话 → 消息渲染、SSE 流式回复、工具调用、
文件树、文件编辑保存、模型切换、Settings 各面板（不触发网络操作）。

---

## 7. 风险与回滚

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| `requireMode: "untrusted"` 用户 TOTP 行为变化 | 中 | 本地登录多一步验证码 | 属预期收紧；`GET /api/auth/totp` 暴露 `proxyHeaderTrusted` + UI 提示 + CHANGELOG 明写 |
| proxy 放行集合写错，gateway 被 401 拦住 | 中 | IM 不可用 | §4.3 表 + 单测锁定集合；`gateway.json` 每请求重读，改完重启即恢复 |
| 删除 gateway-token 端点漏改调用方 | 低 | 首次启动无 token | 已核对仅 `bin/annovibe-im-gateway.js:176` 一处；改为读文件 |
| 用户已有 30 天 cookie 因新过期校验失效 | 极低 | 需重新登录 | 旧 token 的 payload 带时间戳；只影响 >30 天者（本就过期） |
| Next 16.4.3 行为变化 | 中 | dev/build 异常 | Phase 2 末单独验证：tsc/lint/test + dev 启动 + 16 项矩阵 + 关键页面 |
| `/api/memory/*` 若确有外部 sidecar 调用 | 低 | 功能不可用 | 保留 internal-token 通道；文档写明配置方式 |
| untrack `.annovibe/im.json` 被误删 | 低 | 本地 IM 配置丢失 | 只 `git rm --cached`，文件保留并先备份 |

回滚：每个 Phase 独立 commit；Phase 1 与 2 可分别 revert。依赖升级单独 commit。

---

## 8. 已知遗留（不在本批次）

0. `/api/im/project` 的 PATCH 仍会 `upsertProject(cwd)`（即把任意已存在目录注册成项目，
   从而扩张文件 allow-list 根）。本次只把它收进 cookie 鉴权后；**不**加根校验，因为
   「先在 picker 里选目录再启用 IM」正是项目注册的正常路径。记录在 ADR-0004 的
   Accepted Risk 一节。

1. pi SDK 传递依赖 `undici` 多个 high（修复版本在 SDK 1.4.0，属 major 跳变）；
   SDK 内 `zod`/`nanoid` 同理。记录为接受风险，另立升级任务。
2. `xlsx@0.18.5` 上游已知问题（npm 版未修复）；仅在 Viewer 内解析本地文件，
   后续评估换 `@e965/xlsx` 或服务端转换。
3. 71 处路由 `String(error)` 对外回显；单独批次引入 `lib/api-error.ts`。
4. 双 lockfile（`bun.lock` + `package-lock.json`）；建议择一，属仓库治理决策。
5. `npm run release` 脚本与 AGENTS 规则冲突；建议删除脚本或改名为 `release:local`。

---

## 9. 发布（Gate G1 前暂停）

按 AGENTS.md：bump `0.8.138` → CHANGELOG 顶部条目 → `tsc` → commit →
`git tag -a v0.8.138`。**push main 与 tag 需要显式确认后执行**。

---

## 10. 审核记录

### 审核轮 1（自审：事实断言核对）

逐条回查代码后修正：

1. `writeJsonFile` 不只服务 secrets —— 实际 7 个调用点，其中项目配置（`.annovibe/im.json`）
   应当保持可共享的 0644。原方案笼统写「用于 gateway/secrets」，已改为逐行号映射。
2. 原方案只把 `isServerSidecarPath()` 放进 lib，public 列表仍留 proxy → 漏洞的核心分类不可测。
   改为 `classifyApiPath()` 承载整张表。
3. 补：`ImGateway.start()` 先写 token 再 sync，删 sync 无空窗（已核对源码顺序）；
   gateway 的两条过时错误提示需一并改。
4. 补：`bin/pi-web.js` 除文件 0600 外，`mkdirSync` 也要 `0o700`。
5. 补：`isIpTrusted(null) → false` 的行为后果与 UI 提示（`untrusted` 模式在直连部署下变成恒要求 TOTP）。

### 审核轮 2（实现者视角：会不会踩坑）

1. **edge 兼容**：`lib/api-auth.ts` 若 import `node:crypto` 会让 proxy 构建失败；固定为复用
   `auth-token.ts` 的 `constantTimeEqual`（纯 JS）。
2. **匹配语义**：必须精确集合 + 去尾部斜杠 + fail-closed 到 `session`，否则
   `/api/im/turn-xxx` 或未知路径会蹭到 Bearer 通道。已写入实现约束与测试项。
3. **分类函数职责边界**：页面重定向逻辑不进 `classifyApiPath`，避免把「是否 API」与「哪类凭据」耦合。
4. **验证矩阵可执行性**：补齐了 auth 文件与 `gateway.json` 的准备命令，否则 #7/#8/#9 无法复现。
5. **Accepted risk 显式化**：`/api/im/project` 的 `upsertProject(cwd)` 不加根校验（这是项目注册的正常
   路径），改由 ADR 记录，避免后续 review 反复讨论。

结论：方案可执行。执行顺序 Phase 0 → 4，每 Phase 后跑 §6.1 门禁，Phase 1/2 单独 commit。

---

## 11. 执行记录（与方案的差异）

### 已验证结果（Phase 1 矩阵，LAN IP + 伪造头）

| 请求 | 结果 |
|---|---|
| `GET /api/sessions` 无 cookie | 401 ✅ |
| `Host: localhost` → `GET /api/im/gateway-token` | 401（proxy 先拦，未到已删除的路由）✅ |
| `Host: localhost` / `XFF: 127.0.0.1` → `POST /api/im/turn` 无 Bearer | 401 ✅ |
| 错误 Bearer → `POST /api/im/turn` / `GET /api/im/projects` | 401（路由内验签）✅ |
| 正确 Bearer → `POST /api/im/turn` | 200 `IM not enabled for this project` ✅ |
| `Host: localhost` → `PATCH /api/im/project` / `POST /api/memory/promote` | 401 ✅ |
| internal token → `GET /api/internal/runtime` | 200（此前恒 401）✅ |
| `GET /api/debug-models` 无 cookie | 401 ✅ |
| `Host: evil.example` / 跨站 Origin | 403 ✅ |
| 登录后 `PATCH /api/skills`（根外路径 / 真实 SKILL.md） | 403 / 200 ✅ |

Next 16.4.3 上重跑同一矩阵：全部一致；`/` 307→登录、`/login` 200、带 cookie 的 `/` 200。

### 执行中新增的修复（方案外，均已纳入 Phase 1）

1. **gateway 读取的 agent 目录与服务端不一致**：`bin/annovibe-im-gateway.js` 只读
   `PI_AGENT_DIR`，服务端读 `PI_CODING_AGENT_DIR`。一旦用户搬迁数据目录，两侧读不同
   `gateway.json`，IM 永久 401。已改为 `PI_CODING_AGENT_DIR ?? PI_AGENT_DIR`。
2. **双 gateway**：第二个实例会与第一个抢同一个 WeCom 连接，并覆盖 `gateway.json`
   的 pid/token（本次验证时真实发生过）。已加 `im/gateway.lock`（O_EXCL + 存活/命令行校验）。
3. **退出时清空 token**：原 `stop()` 写 `token: ""`，等于让另一个 gateway 与所有 IM 请求
   立刻 401，直到有人打开设置页重新生成。已改为保留 token + 写 `pid: 0`/`stoppedAt`。
4. **`/api/im/turn` 的 403 提示**不再声称「必须来自 localhost」。

### 实现偏差（有意为之）

| 方案 | 实现 | 原因 |
|---|---|---|
| api-auth 复用 `auth-token.constantTimeEqual` | 在 api-auth 内联同一算法 | `npm test` 用 `node --experimental-strip-types`，无法解析 lib 模块间的**值**相对导入（无扩展名） |
| `isSafeSessionId` 放在 session-meta-store | 抽出 `lib/safe-session-id.ts` 并 re-export | 同上：session-meta-store 有值导入，单测无法直接加载 |
| gateway-token 删除后应 404 | 实测 401 | 该路径已归 `session` 类，proxy 在路由前拒绝，属更好结果 |
| `PATCH /api/skills` 需 `cwd` | 已改 UI 同传 `cwd`，并补 hook 依赖 | lint `exhaustive-deps` |

### 环境注意（下次执行者）

本机 `NODE_ENV=production`，`npm install` 会按 `omit=dev` 剪掉 devDependencies
（`tsc`/`eslint`/`next` 会消失）。改依赖后必须 `npm install --include=dev` 复原。

### 门禁

`tsc --noEmit` ✅ ／ `npm run lint` ✅（0 warning）／ `npm test` 145/145 ✅ ／
`npm audit` 1 critical + 7 high → 0 critical + 4 high（剩余均为 pi SDK 传递依赖）。
