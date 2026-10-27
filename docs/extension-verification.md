# Extension / subagent verification (work package D)

Date: 2026-10-26. Baseline: AnnoVibe 0.8.144, pi SDK 1.4.0.

## Status

**Static checks: done. Live-model runs: not executed.**

`docs/prompts/08-extension-live-verification.md` requires an explicit “yes, use my real
credentials” from the user before any model call. That permission was not given in this
session, so this file records what was verified without credentials and what remains.

## Static evidence (no model calls)

| # | Path | Evidence |
|---|---|---|
| 1 | plot kernel | `lib/plot-kernel-extension.ts` registers `kernel_plot_run` / `_render` / `_inspect` / `_stop` / `_artifacts`; `/api/plot-kernels/save` exists; `details.schema === "kernel-plot.render.v1"` is exempted from context deferral (`lib/context-deferral.ts`) |
| 2 | memory | `lib/memory-extension.ts` registers `retain` / `recall`; `/api/memory/promote` exists; `ToolsPanel` has the Memory tab |
| 3 | goal | `lib/goal-mode-extension.ts` registers `goal`; `/api/sessions/[id]` returns `sessionMeta.goal`; `SessionMetaPanel` renders it |
| 4 | subagents | `pi-subagents@0.35.1` is installed and configured in the user's real `~/.pi/agent` (read-only check); `lib/subagents.ts` reports `ready` from package + settings; `/api/subagents/status` and `SubagentPanel` exist |
| 5 | event surface | The agent event delta-only projection and `agent_settled` handling are covered by `lib/agent-event-model` unit tests (195 total) |

No code changes were needed; no bug was found by the static pass.

## What is still unverified

These require a real model and are recorded as **not verified**, not as “passing”:

1. `kernel_plot_run` → `tool_execution_*` events → rendered image not deferred → save via
   replay token.
2. `retain` writes under the temporary agent dir; `recall` returns it; `ToolsPanel` lists it;
   promote works.
3. `goal` writes `session-meta` and the badge appears.
4. `subagent` run transitions `running → completed` in `/api/subagents/status` and the panel.
5. No `pageerror` / unhandled rejection across all four.

## How to run it (needs explicit permission)

```bash
mkdir -p /tmp/ext-verify/cwd
ln -s ~/.pi/agent/auth.json   /tmp/ext-verify/auth.json
ln -s ~/.pi/agent/models.json /tmp/ext-verify/models.json
npm run build
PI_CODING_AGENT_DIR=/tmp/ext-verify npx next start -p 31300 &

# then, per case: create a session with only that tool enabled, send one sentence,
# capture the SSE event types, the rendered result and the session file entries.
```

Use the cheapest flash-level model, one sentence per case. Symlink (never copy) the
credentials, never write to the real `~/.pi/agent`, and clean up
`/tmp/ext-verify` + the server afterwards.
