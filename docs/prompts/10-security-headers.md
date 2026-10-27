# 任务 F：安全响应头 + CSP-lite + 收口项

> 状态：**已完成**（待发版）。仅作回溯参考，不要再执行。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（「Host / Origin security」「API credentials」「API error responses」）
2. `docs/roadmap-0.9.md` §2.F
3. `docs/adr/0004-api-credentials.md`（Accepted risks 段）
4. `next.config.ts`、`app/layout.tsx`、`proxy.ts`、`lib/auth-token.ts`、`lib/widget-utils.ts:488-505`
5. `scripts/ui-smoke.mjs`（本轮必须扩展：加 widget 渲染检查）

## 关键约束（先理解再动手）

widget 是 `srcdoc` iframe，**会继承父文档的 CSP**；它的 meta CSP 允许内联脚本与
`cdnjs/jsdelivr/unpkg/esm.sh`。Next 还有 `beforeInteractive` 内联引导脚本（`app/layout.tsx` 的 `theme-init`）。
因此**不能**上 nonce + `strict-dynamic` 的强 CSP（会让所有 widget 失效）。本轮只做 CSP-lite。

## 目标

1. `next.config.ts` 的 `headers()`（`source: "/:path*"`）：
   - `X-Content-Type-Options: nosniff`
   - `Referrer-Policy: no-referrer`
   - `X-Frame-Options: SAMEORIGIN`（交互 app 走同源 iframe，`DENY` 会阻断）
   - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
2. CSP-lite（不设 `default-src` / `script-src`）：
   `Content-Security-Policy: base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'self'`
3. Cookie `Secure`：`lib/auth-token.ts` 的 `getAuthCookieHeader(token, { secure })`；
   `/api/auth/login` 按 `ANNOVIBE_HTTPS=1` 或 `x-forwarded-proto: https` 传入。HTTP 局域网默认不带 `Secure`。
4. 收口：
   - `app/api/im/project/route.ts` 的 PATCH 校验 `cwd` 是已存在目录（拒绝不存在路径，保持 `upsertProject` 语义）。
   - `app/api/debug-models/route.ts` 加 60 秒缓存（参考 `lib/models-cache.ts` 的 TTL + in-flight 合并）。
   - `docs/adr/0004-api-credentials.md` 补一条 Accepted risk：不采用 nonce CSP 的原因（srcdoc 继承）。
5. README「远程访问」段补：启用 HTTPS 前置代理时设置 `ANNOVIBE_HTTPS=1`。

## 步骤

1. 先做 1 + 4。跑 `tsc` / `lint` / `npm test`；`curl -sI` 确认头存在。
2. 再做 2。**必须**在浏览器验证：
   ```bash
   npm run build
   PI_CODING_AGENT_DIR=/tmp/ui-test node_modules/.bin/next start -p 31234 &
   scripts/ui-fixture.sh && npm run smoke:ui
   ```
   并在冒烟里**新增一条 widget 检查**：打开 `/smoke`（`app/smoke/page.tsx` 是否可渲染 widget）或直接用
   一个包含 ```show-widget``` 的会话，断言 iframe 内出现内容（`frame_locator` 里查一个元素），
   确认 CSP 没有打掉 srcdoc 的内联脚本。
3. 再做 3：curl 断言 HTTP 下 `Set-Cookie` 不含 `Secure`，`ANNOVIBE_HTTPS=1` 时包含。
4. 复跑凭据矩阵：若任务 C 已完成 → `npm run test:api`；否则按 `docs/manual-verify-checklist.md` §E 手跑。

## 验收

- 冒烟全绿 + 新增 widget 检查通过（总数 29+）。
- `curl -sI http://127.0.0.1:31234/` 显示 4 个响应头；CSP-lite 存在。
- HTTP 登录后 cookie 无 `Secure`；`ANNOVIBE_HTTPS=1` 时有。
- `PATCH /api/im/project` 传不存在路径 → 400；`/api/debug-models` 连续两次请求，第二次不再 `ModelRuntime.create()`（看日志/耗时）。
- ADR-0004 更新；`npm audit` 仍为 0。

## 提交与发布

- 2–3 个提交（响应头+收口 / CSP-lite / cookie Secure），CSP 单独提交便于回滚。
- 发版按 `AGENTS.md`，**push 前贴出门禁、冒烟、`curl -sI` 输出**。

## 不要做

- 不要设置 `default-src 'self'` 或 `script-src`（会打断 widget 与 Next 内联引导）。
- 不要给 `frame-ancestors` 加外部域名（无此需求）。
- 不要在本地 HTTP 环境默认开启 `Secure`（会让测试环境的登录失效）。
