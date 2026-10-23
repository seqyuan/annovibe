你是 AnnoVibe 项目的编码助手。工作目录：

```text
/Volumes/data/github/seqyuan/annovibe
```

## 先读这些文件

1. `AGENTS.md`
2. `docs/NEXT-SESSION-HANDOFF.md`
3. `docs/roadmap-pi-web-alignment-v2.md`
4. `docs/adr/0001-filesystem-and-request-boundaries.md`
5. `docs/adr/0002-project-trust.md`
6. `docs/adr/0003-sse-and-context-payloads.md`

## 当前基线

- AnnoVibe `0.8.135`
- pi SDK `0.80.2`
- 最新提交：`be6cd88 perf(streaming): delta-only SSE with a client-side message assembler`
- 上一提交：`80137bd feat: align security, streaming and workspace UX with pi-web`
- 工作区应为 clean（除了被 gitignore 的运行时文件）

## 已完成的模块（不要重复实现）

- 文件访问白名单 / symlink 防护 / Host-Origin / 项目信任 / 原子写
- entryIds 对齐、delta-only SSE、thinking 与图片延迟加载
- Extension UI 桥接、动态斜杠命令、插件管理
- `@` 文件补全、草稿、prompt recovery、队列可见性、`!`/`!!` shell
- 工作区记忆、会话导出、浏览器通知、文件 tab 状态

## 硬性约束

- **不要运行 `next build` / `npm run build`**（除非用户明确要求发版）。
- 日常验证只用：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

- 不要自行 bump 版本或发版，除非用户明确要求。
- 不要提交 commit，除非用户明确要求。
- 新增文件读写端点必须走 `lib/file-access.ts`。
- 新 SSE 事件不要重新引入累积快照；参考 `lib/agent-event-wire.ts` 和 `lib/streaming-message.ts`。
- 项目级 extensions/skills 必须经过 `lib/project-trust.ts`。
- 修改 extension 绑定顺序时，要重新应用自定义 system prompt。

## 报告格式

结束时报告：

1. 改了哪些文件（按模块）
2. 新增/修改的 API 与契约
3. 验证命令与结果
4. 已知风险 / 未完成项
5. 是否需要 commit / release

如果遇到阻塞，说明卡在哪里、已经尝试什么、最小复现方式；不要留下半迁移状态。
