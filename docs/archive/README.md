# docs/archive

归档 = **已完成或已废弃**的设计稿/复审记录，仅作历史参考，**不要照此实现**。现行实现依据是
`AGENTS.md`、`docs/roadmap-0.9.md`、`docs/adr/`、`docs/plans/` 以及代码本身。

归档时间：2026-10-26（0.9 工作包 B）。25 篇文件 + 本 README 共 26 个条目；移动均用 `git mv`，文件内容未修改。

| 组 | 文件 | 归档理由 |
|---|---|---|
| Workbench UI | `workbench-design.md`、`workbench-render-save-design*.md`（10 篇） | 对应的工作台 UI 已在 0.8.137 删除 |
| 会话列表刷新 | `session-list-live-refresh-design.md`、`-v2`…`-v6` | 同一设计稿的旧版本；`-v7` 仍是当前实现说明，保留在 `docs/` |
| 外部项目分析 | `hello-halo-architecture-analysis*.md`（3 篇） | 外部项目调研，结论已吸收进 `AGENTS.md` |
| 已完成/被替代的计划 | `message-completion-truncation-fix-plan.md`、`upgrade-plan-pi-web-alignment.md`、`attachment-preview-plan.md`、`file-tree-plan.md`、`generative-ui-upgrade-plan_review1.md`、`process-panel-design-review1.md` | 需求已落地或被后续文档取代 |

升版说明：`docs/generative-ui-upgrade-plan.md` 与 `generative-ui-upgrade-audit.md` 的现行版本仍留在
`docs/`；它们指向本目录 review1 的链接已更新为 `docs/archive/…`。
