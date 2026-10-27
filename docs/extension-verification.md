# Extension / subagent verification (work package D)

Date: 2026-10-27. Baseline: AnnoVibe 0.8.145, pi SDK 1.4.0.
Model: `deepseek/deepseek-flash` (cheapest configured). Credentials were used with the
user's explicit permission.

## Environment

```bash
mkdir -p /tmp/ext-verify/cwd
ln -s ~/.pi/agent/auth.json   /tmp/ext-verify/auth.json
ln -s ~/.pi/agent/models.json /tmp/ext-verify/models.json
ln -s ~/.pi/agent/npm         /tmp/ext-verify/npm          # pi-subagents is read-only there
printf '{"packages":["npm:pi-subagents"]}\n' > /tmp/ext-verify/settings.json
PI_CODING_AGENT_DIR=/tmp/ext-verify npx next start -p 31300 &
```

The real `~/.pi/agent` was only read (symlinks); sessions, memory, kernel artifacts and
the goal meta all landed under `/tmp/ext-verify`. Server was stopped and the directory
removed after the run.

## Cases

| # | Path | Result | Evidence |
|---|---|---|---|
| 1 | plot kernel run | **pass** (run path) | `kernel_plot_run` (python, worker) → `details.schema = "kernel-plot.result.v1"`, `run.status = "succeeded"`, artifact `verify-plot.png` exists (17,972 B); the tool-result image is present in full context (23,964 base64 chars) and stripped by `deferMedia=1` with the block index kept |
| 1b | plot render + save | **blocked by dependency** | `kernel_plot_render` returns `kernel-lite-core does not support render() — update @seqyuan/kernel-lite-core`. `@seqyuan/kernel-lite-core@0.2.1` is the latest published version and its typings expose no `render()` / `save()`, so `POST /api/plot-kernels/save` (replay token) cannot be exercised. The extension fails with a clear error instead of crashing |
| 2 | memory | **pass** | `retain` → `annovibe.memory.retain.v1` (1 stored), `recall` → `annovibe.memory.recall.v1` (matches), `entries.jsonl` under `/tmp/ext-verify/memory/<sha1>/` contains `BLUEFIN-4271`; `POST /api/memory/promote` → 200, wrote `/tmp/ext-verify/cwd/MEMORY.md` |
| 3 | goal | **pass after fix** | `goal create` + `goal get` both ran; the goal entry is in the session file. **Found:** `sessionMeta.goal` stayed `null`, so `/api/sessions/<id>` and the UI badge could not see the goal. **Fixed:** the extension now mirrors state into `session-meta` on create/get/complete/drop/resume, turn start and agent end. Re-verified: `get_state.goal` and `sessionMeta.goal` both show `active`, then `complete` after a completion prompt; the UI badge rendered the objective |
| 4 | subagents | **pass** | `pi-subagents@0.35.1` ready in the temp agent dir; `subagent({agent:"delegate"})` returned `finalOutput: "SLOWDONE"`, `exitCode: 0`, `durationMs: 9045`, usage `input 2772 / output 295`; artifact/transcript paths written; UI shows the run as **COMPLETED (1)** in the Agents panel |
| 5 | event surface | **pass** | Playwright opened all four sessions: **0 pageerrors, 0 console errors**; session files contain the expected tool/custom entries; no unhandled rejections in the server log |

Notes:

- `/api/subagents/status` only reports **package readiness** (`installed`/`configured`/`ready`),
  not run transitions. The UI derives `running → completed` from message entries
  (`extractSubagentRuns`), which matched the live run. The roadmap text expecting the
  status endpoint to expose transitions was inaccurate; the panel is the reliable surface.
- `retain` does not deduplicate identical content across runs. The re-run recalled the
  earlier verification fact as well; that is expected for a memory store, not a failure.
- `kernel_plot_render` needs a newer `@seqyuan/kernel-lite-core` (render/save APIs). Until
  that is published, only `kernel_plot_run` + artifact files are available.

## Cost

Parent sessions: ≈18,020 input / 1,125 output / 26,496 cache-read tokens across five
deepseek-flash calls; the delegate subagent added 2,772 input / 295 output. The provider
reported cost 0 for these calls.

## Reproduce

The verification driver used the public HTTP API:

1. `POST /api/agent/new` with `{ cwd, deferPrompt: true, toolNames, provider, modelId }`.
2. Open `GET /api/agent/<id>/events?replay=1`, then `POST /api/agent/<id> {type:"prompt", message}`.
3. Poll `POST /api/agent/<id> {type:"get_state"}` until `isStreaming === false` and the phase
   is idle (do not stop on the first `agent_end`; it can arrive between tool turns).
4. Inspect `GET /api/sessions/<id>` (full and `deferMedia=1`) plus the session JSONL.

The exact prompts are in the run log summary above; they were one sentence plus the code
for the plot case.
