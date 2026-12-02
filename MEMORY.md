# Project Memory

## 2026-06-19 — fact ~~（2026-12-02 更正：已失效）~~

~~AnnoVibe plan mode fix: ChatWindow now passes planMode into useAgentSession; useAgentSession sends read-only toolNames [read,bash,grep,find,ls] for new/existing prompts when planMode is active; exiting Plan restores mergePresetAndMemoryTools(toolPreset,memoryTools) instead of hard-coded full tools.~~

**这条记忆已经过期，不要按它找代码。** Plan Mode 在 **v0.8.127** 被整块删除
（commit `b5cde61`，`lib/plan-mode.ts` / `lib/plan-mode-state.ts` /
`lib/plan-mode-extension.ts` / `app/api/sessions/[id]/plan/route.ts` 共 −1619 行）；
当前**源码**里 `grep -ri planmode` 为空（只剩 CHANGELOG 与本条历史记录），也没有任何 Plan 按钮。
工具集只剩一种形态：`getPromptToolNames()` → `mergePresetAndMemoryTools(toolPreset, memoryTools, …)`
（`hooks/useAgentSession.ts`）。保留原条目是为了让「这条记忆存在过」可追溯。

- Memory ID: `e10125ca-3057-4272-9621-bdd4f8d6522e`
- Importance: 0.78
- Source: annovibe.retain
- Session: `019ee098-c483-7d1f-96c2-6d36bf6fb450`
