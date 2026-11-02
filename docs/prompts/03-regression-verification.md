# 任务：大改后的回归验证

工作目录：`/Volumes/data/github/seqyuan/annovibe`

先读：

- `AGENTS.md`
- `docs/NEXT-SESSION-HANDOFF.md`
- `docs/roadmap-pi-web-alignment-v2.md`
- `docs/adr/0001`–`0003`

## 目标

在不影响真实 `~/.pi/agent` 数据的前提下，验证核心路径没有回归。

## 1. 自动检查

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
git diff --check
```

全部必须通过。记录测试数量。

## 2. 临时数据目录

```bash
rm -rf /tmp/annovibe-regress
mkdir -p /tmp/annovibe-regress/sessions
```

启动独立端口：

```bash
PI_CODING_AGENT_DIR=/tmp/annovibe-regress \
  node_modules/.bin/next dev -p 30142
```

不要使用 30141，避免和正在运行的实例冲突。

## 3. API 冒烟

### Host / Origin

> ADR-0005：**设了密码**时 Host 白名单不强制（客户端域名开箱可用），请求拦在凭据上；
> **无密码**时才强制。Origin 同源校验两种模式都强制，且转发头始终参与推导。

```bash
# 正常
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:30142/api/auth/status
# 有密码时：陌生 Host 不再 403，拦在凭据上（401）
curl -s -o /dev/null -w "%{http_code}\n" -H 'Host: evil.example' http://127.0.0.1:30142/api/sessions
# 无密码模式（删掉 web-auth.json）：陌生 Host -> 403
# TLS 终止在代理后面：带 X-Forwarded-Proto: https + Origin https -> 200（不再需要任何变量）
curl -s -o /dev/null -w "%{http_code}\n" \
  -H 'Host: app.example.com' -H 'X-Forwarded-Proto: https' \
  -H 'Origin: https://app.example.com' -H 'Sec-Fetch-Site: same-origin' \
  http://127.0.0.1:30142/api/auth/status
# 跨站 Origin -> 403（任何模式）
curl -s -o /dev/null -w "%{http_code}\n" \
  -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' \
  http://127.0.0.1:30142/api/auth/status
```

### 文件边界

- 未授权路径 `POST /api/file-tree/write` -> 403
- 未授权路径 `POST /api/file-tree/delete` -> 403
- allowed root 内读文件 -> 200
- allowed root 内 symlink 指向 `/etc/hosts` -> 403

### 项目信任

创建一个临时项目：

```bash
mkdir -p /tmp/annovibe-regress-project/.pi/extensions
cat > /tmp/annovibe-regress-project/.pi/extensions/demo.ts <<'EOF'
export default function (pi: any) {
  pi.on("session_start", async (_e: unknown, ctx: any) => {
    ctx.ui.setStatus("demo", "ready");
    ctx.ui.notify("demo started", "info");
  });
  pi.registerCommand("demo-cmd", {
    description: "demo",
    handler: async (_args: string, ctx: any) => {
      const ok = await ctx.ui.confirm("Demo", "Proceed?");
      ctx.ui.notify(`confirmed: ${ok}`, "info");
    },
  });
}
EOF
```

- `GET /api/project-trust?cwd=...` -> `requiresTrust: true, trusted: false`
- `POST /api/project-trust` -> trusted true
- `get_commands` 包含 `demo-cmd`
- `get_state.extensionStatuses` 包含 `demo: ready`
- SSE 收到 notify / confirm，`extension_ui_response` 后继续

### 延迟 payload

用合成 session（含 thinking、custom_message、branch_summary、toolResult image）：

- `GET /api/sessions/<id>?deferThinking=1&deferMedia=1`
  - thinking 为空、`deferred: true`
  - image 无 data、`deferred: true`
  - `entryIds` 与 messages 等长
- `GET /api/sessions/<id>/media?kind=thinking&entryId=...&blockIndex=0` -> 文本
- `GET /api/sessions/<id>/media?kind=image&toolCallId=...&blockIndex=1` -> data
- 不带 defer 的请求返回完整内容

### 导出 / shell / plugins

- `GET /api/sessions/<id>/export` -> 200、`text/html`、attachment
- `POST /api/agent/<id>` `{type:"bash", command:"echo hi; exit 0"}` -> output `hi`
- `!!` 的 bash 消息 `excludeFromContext: true`
- `POST /api/agent/<id>` `{type:"abort_bash"}` 可取消
- `GET /api/plugins?cwd=...` -> `{packages: []}` 或列表
- 本地包 install/list/remove（临时目录）闭环

### 流式（有模型时）

- 新建 session，发一条 prompt
- 观察：文本逐渐出现、tool call 参数出现、message_end 后内容完整
- 检查 SSE：`message_update` 只含 `assistantMessageEvent`，没有累积 `message` / `partial`
- 长回复不应造成明显内存增长

## 4. 浏览器手动检查

- 侧栏项目/会话列表、running 状态
- 输入框：`/` 命令、`@` 文件、`!` shell、附件、模型/thinking 选择
- 消息：streaming、tool call、thinking、图片、written files、copy、fork、branch navigator
- 设置：Models / Skills / Plugins / Authenticator
- 文件：打开、编辑保存、diff、预览、tab 切换后滚动位置恢复
- 项目信任 banner
- 会话导出
- 浏览器通知（页面隐藏时）

## 5. 清理

```bash
pkill -f "next dev -p 30142" || true
rm -rf /tmp/annovibe-regress /tmp/annovibe-regress-project
rm -rf .next/dev .next/types
```

## 报告

- 自动检查结果
- 冒烟通过/失败项
- 失败项的最小复现
- 是否有数据/兼容性风险
- 是否建议合并/发布
