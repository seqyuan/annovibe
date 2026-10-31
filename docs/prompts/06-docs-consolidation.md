# 任务 B：文档收敛与归档

> 状态：**已完成**（纯文档，不需发版）。仅作回溯参考，不要再执行。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（尤其「Next Work」「Release Rules」）
2. `docs/roadmap-0.9.md` §2.B
3. `ls docs docs/plans docs/adr docs/prompts`

## 基线

- 版本 `0.8.144`；门禁全绿（`tsc` / lint / 189 tests / audit 0 / UI smoke 28/28）
- `docs/` 有 40 篇文件（+ `adr/ plans/ prompts/`），其中 26 篇属于已删除的 Workbench UI 或同一设计稿的 v1–v7

## 目标

1. 用 `git mv` 归档历史设计稿到 `docs/archive/`（**只移动，不删除、不改内容**），并写
   `docs/archive/README.md` 说明「归档 = 已完成/已废弃，仅作历史参考」。
2. `AGENTS.md` 增加「文档索引」小节：必读（AGENTS / NEXT-SESSION-HANDOFF / roadmap-0.9 / adr/）vs 历史（archive/）。
3. `README.md` 更新：pi `1.4.0`、next `16.4.3`、安全模型指向 `docs/adr/0004-api-credentials.md`、`npm audit 0`、
   发布校验段补「CI 会跑 lint + 构建 + 浏览器冒烟」（若任务 A 已完成）。
4. 更新 `docs/prompts/00-context-primer.md` 到 0.8.144 基线（当前写着 0.8.135 / pi 0.80.2）。
5. `docs/NEXT-SESSION-HANDOFF.md` 顶部基线改为 0.8.144，并加一节「0.9 工作包」链接 `docs/roadmap-0.9.md`。

## 归档清单（`git mv`）

`docs/archive/`：
workbench-*.md、workbench-render-save-design*.md、
`session-list-live-refresh-design.md` 与 `-v2`…`-v6`（**保留 `-v7`**，它仍是当前实现的说明）、
hello-halo-architecture-analysis*.md、message-completion-truncation-fix-plan.md、
upgrade-plan-pi-web-alignment.md、attachment-preview-plan.md、file-tree-plan.md、
generative-ui-upgrade-plan_review1.md、process-panel-design-review1.md

保留在 `docs/`：`adr/`、`plans/`、`prompts/`、`NEXT-SESSION-HANDOFF.md`、`roadmap-0.9.md`、
`component-split-plan.md`、`pi-1.4-upgrade-notes.md`、`manual-verify-checklist.md`、
`release-package-guardrails.md`、`memory-architecture-comparison.md`、
`session-architecture-upgrade-plan.md`、`SKILL_find_skills.md`、
`generative-ui-upgrade-plan.md`、`generative-ui-upgrade-audit.md`、`process-panel-design.md`、
`roadmap-omp-extensions.md`、`roadmap-pi-web-alignment-v2.md`、
`session-list-live-refresh-design-v7.md`（当前实现说明，保留）。

## 步骤

1. `mkdir -p docs/archive` + 上述 `git mv`（保持 1 个提交内完成，便于 `git log --follow`）。
2. 修死链：`grep -rn "docs/workbench-\|docs/session-list-live-refresh-design-v[1-6]\|docs/hello-halo" AGENTS.md README.md docs/*.md docs/prompts/*.md`
   → 指向 `/archive/...` 或删除引用。
3. 写 `docs/archive/README.md`；更新 `AGENTS.md` 文档索引与 `README.md`；更新 primer 与 handoff 基线。
4. 自查：按 `00-context-primer.md` 的「必读清单」逐个 `ls`，确认全部存在。

## 验证

```bash
ls docs | wc -l            # 期望 ≤ 18
ls docs/archive | wc -l
grep -rn "docs/archive" AGENTS.md README.md docs/NEXT-SESSION-HANDOFF.md
node_modules/.bin/tsc --noEmit && npm run lint && npm test
```

## 提交与发布

- 提交：`docs: archive finished design notes and refresh the reading list`（移动与改链可以分两个提交）。
- 纯文档变更：不需要发版；若坚持发版按 `AGENTS.md`。

## 不要做

- 不要删除文件、不要重写 git 历史、不要改归档文档的内容。
- 不要把 `docs/archive/` 里的内容当成现行实现依据。
