# AnnoVibe

AI-native bioinformatics workspace by Annoroad，基于 pi coding agent。在浏览器中浏览会话、与智能体对话、分叉对话、切换消息分支。

## 快速开始

```bash
npm install -g @seqyuan/annovibe
annovibe
```

启动后打开 [http://localhost:30141](http://localhost:30141)。首次启动会提示设置密码（可选，类似 Jupyter）。

## CLI 命令

```bash
annovibe                      # 启动服务（后台运行）
annovibe start                # 启动后台服务（已运行则直接返回）
annovibe restart              # 停止后重新启动后台服务
annovibe stop                 # 停止后台服务
annovibe status               # 查看后台服务状态
annovibe logs                 # 查看最近日志
annovibe logs -f              # 持续跟随日志
annovibe --port 8080          # 自定义端口
annovibe --hostname 127.0.0.1 # 仅本机访问
annovibe --version            # 查看版本
annovibe --help               # 查看帮助
annovibe update               # 更新到最新版
annovibe passwd               # 修改密码
annovibe passwd --reset       # 删除密码（禁用认证）

PORT=8080 annovibe            # 也支持环境变量
ANNOVIBE_PASSWORD=xxx annovibe # 环境变量设置密码
```

后台服务默认会在检测到已安装版本变化后，等待当前 agent 运行空闲，然后自动优雅重启到新版本。可设置 `ANNOVIBE_AUTO_RESTART=0` 关闭。

## 功能介绍

- **密码保护** — 可选密码认证（bcrypt 哈希），类似 Jupyter。`annovibe passwd` 管理。
- **会话浏览器** — 按工作目录分组展示所有 pi 会话
- **实时对话** — 通过 SSE 流式输出与智能体实时交互
- **会话分叉** — 从任意用户消息创建独立的新会话分支（需确认；长会话自动 fork 默认关闭，可在 Settings → Sessions 打开）
- **会话内分支** — 回退到任意节点继续对话，在同一文件内创建分支
- **分支导航器** — 可视化切换同一会话内的各个分支
- **模型切换** — 对话中途随时切换模型
- **工具面板** — 控制智能体可使用的工具
- **子代理面板** — 追踪子 agent 运行状态（运行中/已完成/失败）
- **流式绘图** — `show-widget` fence 支持，LLM 输出图表/SVG/HTML 实时渲染
- **压缩会话** — 对长会话进行摘要，节省上下文窗口
- **引导 / 追加** — 打断正在运行的智能体，或在其完成后追加消息
- **文件编辑** — 侧边栏文本文件支持 CodeMirror 6 编辑，Ctrl+S 保存
- **文档预览** — PDF/DOCX/XLSX/PPTX 内嵌预览
- **可拖拽面板** — 侧边栏和右侧面板自由拖拽调整宽度
- **上下文文件** — soul.md（全局 persona / 语气 / 工作风格）、harness.md（行为约束）、memory.md（项目记忆）

## 注意事项

- **数据目录** — 默认读取 `~/.pi/agent/sessions` 下的会话文件。可通过环境变量 `PI_CODING_AGENT_DIR` 指定其他目录。
- **模型配置** — 从智能体数据目录下的 `models.json` 读取可用模型，可在侧边栏的「Models」面板中编辑。
- **文件浏览** — 侧边栏内置文件浏览器，可在标签页中查看和编辑当前工作目录下的文件。所有文件读写/删除/重命名接口只允许访问已注册项目、会话 cwd、`~/pi-cwd-*` 以及手动选择的目录，并会解析 symlink；它不是通用文件系统浏览器。
- **项目信任** — 仓库内的 `.pi/extensions`、项目 settings 与 `.agents/skills` 默认不执行。打开此类项目时输入框上方会出现 Trust 提示，信任决定与 `pi` CLI 共享（`~/.pi/agent/trust.json`）。
- **远程访问** — **默认绑定所有网卡（`0.0.0.0`）**，不是只监听 localhost：`npm run dev` / `npm start` / `annovibe` 未指定 hostname 时都不传 `-H`，Next 的默认即全网卡，启动输出会打印 `bind: all interfaces`。只想本机可达就显式 `-H 127.0.0.1`（或 `next dev -H 127.0.0.1`）。绑定到 LAN 或自定义域名时，除密码外还会校验 Host/Origin。**已设密码时自定义域名开箱可用**（Host 允许列表只对无密码模式强制，ADR-0005）；Host 校验只看 `Host` 请求头。想显式收紧（例如无密码部署、或不想让未列出的域名进来），把域名写进 `ANNOVIBE_ALLOWED_HOSTS`（逗号分隔）或用 `--hostname <域名>` 启动（IP 字面量与 loopback 名不算显式收紧）——**一旦显式配置，白名单对所有模式生效**。
- **HTTPS 反向代理** — TLS 在代理终结、Next 只看到 http 时**不再需要任何变量**：`X-Forwarded-Host` / `X-Forwarded-Proto` 始终参与同源判断（ADR-0005）。`ANNOVIBE_TRUST_PROXY_HEADERS=1` 现在只影响 `X-Forwarded-For`（TOTP 受信 IP 与登录限速），即「允许代理声称客户端 IP」。登录 Cookie 的 `Secure` 是另一件事：设置 `ANNOVIBE_HTTPS=1`（或由代理发送 `x-forwarded-proto: https`）才会带上，纯 HTTP/LAN 场景不要设。
- **密码存储** — `~/.pi/agent/web-auth.json`，忘记密码可删除此文件重新设置。
- **全局上下文** — `~/.pi/agent/soul.md`（全局 persona / 语气 / 工作风格）、`~/.pi/agent/harness.md`（行为约束）首次启动自动 seed。

## 技术栈与安全

- 运行时：Node.js 22（SDK 要求 `>=22.19.0`）、Next.js `16.4.6`、React 19
- 智能体：pi SDK `1.4.0`
- 依赖审计：`node scripts/audit-prod.mjs`（生产依赖门禁；当前 1 条 `minimatch` 传递依赖在白名单）。
  该豁免的复审条件**已触发**：`npm audit` 现在报告修复路径为 `pi-coding-agent@1.7.0`，
  豁免保留到 SDK 升级后删除（见 [`docs/tech-debt.md`](docs/tech-debt.md) §4）。
  全量 `env -u NODE_ENV npm audit --include=dev` 的结果与盲点同见该文。
- 安全模型（API 凭据、文件边界、项目信任、Host/Origin）见
  [`docs/adr/0004-api-credentials.md`](docs/adr/0004-api-credentials.md) 与 [`AGENTS.md`](AGENTS.md)

## 开发

```bash
npm install
npm run dev   # 端口 30141
npm test      # Node 内置 runner：lib/**/*.test.mjs
npm run lint
```

浏览器冒烟（必须用生产构建，dev 模式在无头 Chromium 下不水合）：

```bash
npm run build
PI_CODING_AGENT_DIR=/tmp/ui-test node_modules/.bin/next start -p 31234 &
scripts/ui-fixture.sh
npm run smoke:ui              # 86 项检查（--many 300 时 89）
npm run test:api              # 116 项凭据/写边界/分页/fork/file-tree 断言（自己起临时实例）

# 会话规模（分页 / 冷启动）
scripts/ui-fixture.sh --many 300 && UI_SMOKE_MANY=1 npm run smoke:ui
npm run bench:sessions -- --agent-dir /tmp/ui-test --cwd /tmp/ui-test/cwd-a --cold
```

CI 会在 PR 与 main push 上跑 typecheck、单测、lint、构建与浏览器冒烟
（`.github/workflows/release-preflight.yml`）。

- 日常开发不要运行 `npm run build` 或 `next build`；这只用于发布前验证。
- `npm run dev` 使用开发态 `.next`，此时 `npm run pack:check` 失败是预期行为，因为它要求生产构建产物。

## 发布校验

发布前执行 `tsc`、`npm run lint`、`npm test`、`npm audit`（应为 0），并在生产构建上跑一遍浏览器冒烟；
全部绿后再 bump 版本、打 tag（见 `AGENTS.md` 的 Release Rules）。打包检查：

```bash
npm run build
npm run pack:check
npm pack --dry-run --json --ignore-scripts
```

- npm 包只发布最小运行集：生产 `.next`、`bin/`、默认 markdown、`public/`、`next.config.mjs`、`package.json`。
- 不发布 `app/`、`components/`、`hooks/`、`docs/`、`scripts/`、`node_modules`、dev `.next`、source map、trace 文件。
- 前端构建期依赖保持在 `devDependencies`，运行时 `dependencies` 只保留安装后真正需要的包。

更完整说明见 [docs/release-package-guardrails.md](docs/release-package-guardrails.md)。

## 项目结构

```
app/
  api/
    sessions/      # 读写会话文件
    agent/         # 发送命令、SSE 事件流
    files/         # 文件内容读取
    models/        # 可用模型列表与默认模型
    models-config/ # 读写 models.json
    auth/          # 密码认证
components/
  viewers/         # PDF/DOCX/XLSX/PPTX 查看器
lib/
  session-reader.ts  # 解析 .jsonl 会话文件
  rpc-manager.ts     # 管理 AgentSession 生命周期
  auth.ts            # 密码管理
  widget-utils.ts    # 流式绘图解析
```

会话文件存储路径：`~/.pi/agent/sessions/<编码后的工作目录>/<时间戳>_<uuid>.jsonl`
