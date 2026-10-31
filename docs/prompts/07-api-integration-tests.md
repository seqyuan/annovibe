# 任务 C：API 集成测试（凭据矩阵 / 文件边界 / skills 写边界）

> 状态：**已完成**（脚本类，随版本发布）。仅作回溯参考，不要再执行。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（「API credentials」「File access boundary」「Member-based write boundaries」「API error responses」）
2. `docs/roadmap-0.9.md` §2.C
3. `docs/manual-verify-checklist.md` §E（18 项矩阵，本任务的来源）
4. `docs/adr/0001-filesystem-and-request-boundaries.md`、`docs/adr/0004-api-credentials.md`
5. `proxy.ts`、`lib/api-auth.ts`、`lib/im/gateway-auth.ts`、`lib/file-access.ts`、`lib/skills-path-guard.ts`

## 基线

- 版本 `0.8.144`；`npm test` 189（全部是 `lib/**/*.test.mjs` 单测）；71 个 API route 无集成测试
- 历史上两次严重问题（`Host: localhost` 认证绕过、`PATCH /api/skills` 任意文件写）都是路由级的

## 目标

写 `scripts/api-smoke.mjs`（Node，无第三方依赖），在**临时 agent dir** 上启动生产构建，
自动断言凭据矩阵与写边界；纳入 CI 的 `build-and-smoke` job（若任务 A 已完成）。

## 非目标

- 不替换现有单测；不改路由行为（发现 bug 才改，并单独提交 + 补测试）。

## 步骤

1. 夹具：`fs.mkdtempSync(join(tmpdir(), "annovibe-api-"))`
   - `web-auth.json`：`{passwordHash: bcrypt.hashSync("test-pass",10), enabled:true}`（`bcryptjs` 已是依赖）
   - `im/gateway.json`：`{token:"test-token"}`（0600）
   - `models.json`：两个假 provider（`api:"openai-completions"`、不可达 baseUrl）
   - 一个项目目录 `cwd/`，并 `POST /api/projects` 注册
   - 一个最小会话 `.jsonl`（header + `model_change` + 一条 user 消息；格式见 AGENTS.md「Pi Session File Format」）
   - 一个真实技能：`<tmp>/skills/demo/SKILL.md`（frontmatter 带 `name`/`description`），用于 skills 写边界
2. 启服务：`spawn(process.execPath, ["node_modules/.bin/next","start","-p",port], {env:{...process.env, PI_CODING_AGENT_DIR: tmp, ANNOVIBE_INTERNAL_TOKEN:"test-internal"}})`
   ，轮询 `/api/auth/status` 直到 200（≤60s）；`finally` 里 `kill` + `rm -rf tmp`。
3. 用 `node:http` 直接发请求（**`fetch` 不能改 `Host` 头**），断言：
   | # | 请求 | 期望 |
   |---|---|---|
   | 1 | 无 cookie `GET /api/sessions` | 401 |
   | 2 | `Host: localhost` `GET /api/im/gateway-token` | 401（端点已删除）|
   | 3 | `Host: localhost` `POST /api/im/turn`（无 Bearer）| 401 |
   | 4 | `X-Forwarded-For: 127.0.0.1` `POST /api/im/turn` | 401 |
   | 5 | `Host: localhost` `PATCH /api/im/project` | 401 |
   | 6 | `Host: localhost` `POST /api/memory/promote` | 401 |
   | 7 | `Authorization: Bearer test-token` `GET /api/im/projects` | 200 |
   | 8 | 错误 Bearer `GET /api/im/projects` | 401 |
   | 9 | `x-annovibe-internal-token: test-internal` `GET /api/internal/runtime` | 200 |
   | 10 | 无凭据 `GET /api/internal/runtime` | 401 |
   | 11 | `Host: evil.example` 任意 API | 403 |
   | 12 | 跨站 `Origin` + `Sec-Fetch-Site: cross-site` | 403 |
   | 13 | 登录后 `PATCH /api/skills` 指向 `/tmp/outside.txt` | 403 |
   | 14 | 登录后 `PATCH /api/skills` 指向夹具 `SKILL.md` | 200 且文件仅 frontmatter 变化 |
   | 15 | 未登录 `GET /api/debug-models` | 401 |
   | 16 | 无密码模式（删 `web-auth.json` 重启）| `GET /api/sessions` 200 |
4. 登录：`POST /api/auth/login {password:"test-pass"}`，把 `Set-Cookie` 的 `annovibe-auth-<port>` 值取出来复用到后续请求。
5. `package.json` 加 `"test:api": "node scripts/api-smoke.mjs"`；文档：`manual-verify-checklist.md` §E 顶部标注
   「已自动化」，CI 里与 UI 冒烟共用同一次构建。
6. 自检门禁：故意把 `lib/api-auth.ts` 里 `/api/im/turn` 从 `GATEWAY_PATHS` 挪走 → 用例 3/7 应变红；还原。

## 验证

```bash
npm run build
npm run test:api                     # 全绿
node_modules/.bin/tsc --noEmit && npm run lint && npm test
```

## 提交与发布

- 提交：`test(api): cover the credential matrix and write boundaries`
- 若发现真实缺陷：先单独提交修复 + 对应用例，再提交测试脚手架。
- 版本：可发 patch（0.8.145+）说明「新增 API 集成测试」；**push 前贴门禁结果给用户确认**。

## 不要做

- 不要指向真实 `~/.pi/agent`（脚本内断言 tmp 路径）；不要在测试里调用真实模型。
- 不要为了让断言通过而放宽路由行为（先判断是产品 bug 还是测试写错）。
