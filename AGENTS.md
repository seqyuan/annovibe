# AnnoVibe - Development Notes

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit`
Lint: `npm run lint`
Test: `npm test` (Node's built-in runner over `lib/**/*.test.mjs`)
**Never run `next build` during dev** — pollutes `.next/` and breaks `npm run dev`.
Node floor is `>=22.19.0` (pi SDK's own `engines`). `.nvmrc` is the **one** source: `engines`,
`.npmrc`'s `engine-strict=true` and every CI `setup-node` (`node-version-file`) read it —
`lib/node-engine-floor.test.mjs` fails if a step hard-codes `node-version:` again.

Current baseline (`0.8.229`): `npm test` **1675**,
`npm run test:api` **149**, `npm run smoke:ui` **115** (**118** with `scripts/ui-fixture.sh --many 300`). Gate counts are the
script's assertion list; when a script changes, update `docs/prompts/00-context-primer.md` and
`docs/NEXT-SESSION-HANDOFF.md` in the same commit. (`1675` = 1663 + 11 in `lib/model-visibility.test.mjs`
+ 1 in `lib/api-auth.test.mjs` (visibility route is session-class);
`1663` = 1660 + 3 for the no-auth placeholder:
1 in `lib/model-wizard.test.mjs` (`resolveWizardApiKey`) + 2 in `lib/no-auth-key-contract.test.mjs`
(installed pi loads the placeholder / keyless resolves no auth);
`1660` = 1635 + 25 in `lib/models-config-conflict-merge.test.mjs`
— 409 three-way merge: provider/field/model-id/header-key granularity / structural delete rules /
credential empty-not-an-edit / four intent side-tables rebuild / banner-suppression guard;
`1635` = 1619 + 16 in `lib/model-batch-test.test.mjs`
— batch queue: concurrency cap / abort discard / retest-failed / keep-pass re-entry / remove / reset;
`1619` = 1599 + 20 in `lib/model-test-error.test.mjs`
— test-failure classification: pre-status order / status map / message fallback / canary guard /
loadError transient split; `1599` = 1577 + 22 for the model-wizard batch:
8 in `lib/model-presets.test.mjs` (preset shapes / catalog-mirrored baseUrls / relay compat) + 9 in
`lib/model-wizard.test.mjs` (explicit defaults / merge-skip / baseUrl adoption / summary honesty)
+ 4 in `lib/catalog-model-fallback.test.mjs` (limits ride along for wizard prefill, never create
conflicts) + 1 in `lib/api-auth.test.mjs` (catalog-defaults classification); `1577` = 1560 + 17 for the models-panel batch:
8 in `lib/provider-picker.test.mjs` (featured order / search-reaches-all / show-all / bailian preset)
+ 9 in `lib/catalog-model-fallback.test.mjs` (id fallback: consistent merge / home-provider preference /
ambiguous skip / copy-not-mutate); `1560` = 1536 + 24 for the compaction P1+P2 batch:
6 in `lib/compact-held-send.test.mjs` (hold decision + multi-send queue + idempotent drain),
6 in `lib/session-usage.test.mjs` (full-entry sum + cached tail scan), 6 in `lib/compaction-outcome.test.mjs`
(no-shrink note + cost), 6 in `lib/agent-event-model.test.mjs` (summarization retry events);
`149` = 143 + 15au ×6 (model visibility: session auth / GET all visible / PUT hides + /api/models
reflected via cache invalidation / last-visible 422 / re-enable restores / project glob read + 409);
`143` = 141 + 15at ×2 (test-failure classification wiring: 401→auth with no raw echo / 429+insufficient_quota→quota pre-status);
`141` = 139 + 15as ×2 (catalog-defaults: session auth + home-provider map wiring);
`139` = 137 + 15aq (standalone-compaction busy reason) + 15ar (sessionUsage window-independent);
`115` = 113 + 2 visibility dialog checks (opens from the model menu and lists models / toggling PUTs
key+visible and reflects the response), `118` = 116 + 2;
`113` = 111 + 2 no-auth checks (checkbox disables the key input + explains the placeholder / the import
writes `unused` into the editor payload), `116` = 114 + 2;
`111` = 110 + 1 conflict-merge check (409 keeps the draft edit + banner + re-save carries the new
revision, via the `MODELS_CONFIG_API` route mock), `114` = 113 + 1;
`110` = 108 + 2 wizard batch checks (step-3 pass/fail badges via a local SSE stub / removing a failed
row excludes it from the import), `113` = 111 + 2;
`108` = 104 + 4 browser checks on `/smoke/session-stream` (held send ×2, retry banner ×2), `111` = 107 + 4.
`1536` = 1535 + 1 in `lib/sdk-pin.test.mjs`
— the installed cross-spawn floor, read off disk; `1535` = 1527 + 8 in `lib/install-integrity.test.mjs`
— the startup preflight for a truncated install: exists-and-non-empty, `EDQUOT` wording, and source
guards for the three entry points; `1527` = 1523 + 4 in `lib/external-app-lifecycle.test.mjs` (exit hook, port retry, child identity);
`1523` = 1516 + 3 in `lib/session-projection-cache.test.mjs` (bounded prune + id index)
+ 4 in `lib/im/config.test.mjs` (atomic + 0600 writes);
`1516` = 1513 + 3 in `lib/session-switch-guards.test.mjs`
— source guards for the late `get_tools` / `get_commands` response;
`1513` = 1509 + 4 in `lib/file-access.test.mjs`
— the agent dir is not a workspace: parent-as-root, symlink, `allowFileRoot()`, cwd;
`1509` = 1507 + 2 in `lib/sdk-pin.test.mjs`
— the installed-minimatch floor and the “an override must not downgrade an SDK exact pin” guard;
`1507` = 1501 + 6 in `lib/image-downscale.test.mjs`; `1501` = 1487 + 12 in `lib/image-limits.test.mjs`
+ 2 in `lib/session-name.test.mjs` / `lib/agent-event-model.test.mjs`; `1487` = 1485 + 2 in
`lib/session-tail.test.mjs` (yield semantics + sync-twin anti-drift);
`1485` = the 1472 below + 13 in `lib/context-budget.test.mjs`; `137` = 136 + 15y (the agent dir cannot become a project);
`136` = 133 + 15an (image resize
limits reach the live model) + 15ao/15ap (rename last-wins + the live-wrapper rename race).
`133` = 129 + 15aj–15am,
the four probes that prove a session budget really changes the runtime window.
`1472` = the 1457 of `0.8.225` + 9 in
`lib/prompt-sections.test.mjs` + 6 in `lib/context-breakdown.test.mjs`; `129` = 127 + 15ah/15ai,
the two probes that prove the prompt-section breakdown is **wired**, not just computed.
The 1457 was measured 2026-12-01 in the clone
`/tmp/annovibe-verify-08224`: the 1449 of `0.8.223` + 8 in `lib/context-ring.test.mjs`
— 6 geometry/semantics + 2 source guards for the hover re-enter race and the thinking hint; the 1449 was
the 1380 of `0.8.222` + 8 in `lib/widget-message-policy.test.mjs` + 6 in `lib/prompt-admission.test.mjs`
+ 8 in `lib/command-env.test.mjs` + 4 in `lib/command-env-runtime.test.mjs`
+ 5 in `lib/node-engine-floor.test.mjs` + 7 in `lib/cli-stop-policy.test.mjs` + 8 in `lib/ci-gates.test.mjs`
+ 7 in `lib/agent-event-wire.test.mjs` + 1 in `lib/api-auth.test.mjs` + 5 in `lib/sdk-pin.test.mjs`
+ 10 in `lib/models-config-diagnostic.test.mjs`.)

## Next Work

Read `docs/prompts/00-context-primer.md` first in every new session.

Current debt is tracked in `docs/tech-debt.md` — one entry per item with **现状 / 触发条件 / 验收 /
出处**. Work from there, not from the roadmap (`docs/plans/2026-10-31-project-review-recommendations.md`
§8 is the review that produced the initial list).

Historical — 0.9 work packages A–G are **CLOSED**; do not start work from them:

- `docs/roadmap-0.9.md` — **CLOSED**, work packages A–G (kept as history)
- `docs/prompts/05-ci-guardrails.md` … `11-session-scale.md` (their work packages are done; `01`, `02`
  and `05` were completed earlier)

Still valid process prompts: `docs/prompts/03-regression-verification.md` / `04-release.md`.

The pi SDK is on `1.8.0` (see “Model runtime” below); the 1.4 upgrade shipped in `0.8.140`
after a live-model regression pass (`docs/pi-1.4-upgrade-notes.md`), and 1.7 → 1.8 in `0.8.229`
(`docs/pi-1.8-upgrade-notes.md`, a security upgrade: cross-spawn 7.0.6 → 7.1.2). All three
`@earendil-works/*` packages are **exact-pinned and must stay on the same version** — they are
one monorepo release, and a half-upgrade can typecheck green and fail at runtime
(`lib/sdk-pin.test.mjs`). `next` is on `16.4.6` (upgraded for the security advisories that affect
`proxy.ts`; 16.4.6 also clears the seven 2026-11 moderates that made `audit-prod` red on 16.4.3).

**pi-ai 1.5 stopped re-exporting TypeBox.** `Type` now comes from a direct `typebox` dependency,
pinned to the exact version `pi-coding-agent` itself depends on (two copies would not share
schema brands). The SDK docs say extensions may keep importing `Type` from `@earendil-works/pi-ai`
— that is true only for files loaded by pi's own extension loader, which maps the specifier to a
compat entry. `lib/memory-extension.ts` / `lib/plot-kernel-extension.ts` /
`lib/automation-tool-extension.ts` are compiled by Next, so they must import `typebox` directly.
Adding it to `dependencies` means adding it to `ALLOWED_RUNTIME_DEPENDENCIES` in
`scripts/check-npm-pack.mjs` in the same commit.

## Docs Index

Read these first (current truth):

| Path | Purpose |
|---|---|
| `AGENTS.md` | architecture, traps, release rules |
| `docs/NEXT-SESSION-HANDOFF.md` | baseline + history (top section is current) |
| `docs/tech-debt.md` | current debt list (trigger-based; no roadmap) |
| `docs/roadmap-0.9.md` | **CLOSED** 0.9 work packages A–G (history only) |
| `docs/prompts/00-context-primer.md` | session primer, code map, invariants |
| `docs/adr/0001`–`0005` | file/request boundaries, project trust, SSE/context payloads, API credentials, Host allow-list gated on auth |

Supporting material: `docs/plans/` (dated work logs), `docs/prompts/` (task prompts),
`docs/component-split-plan.md`, `docs/pi-1.4-upgrade-notes.md`, `docs/pi-1.7-upgrade-notes.md`,
`docs/pi-1.8-upgrade-notes.md`, `docs/manual-verify-checklist.md`.

`docs/archive/` holds finished or abandoned designs — **historical only, do not implement from it**
(see `docs/archive/README.md`).

## Release Rules

- Bump the patch version in `package.json` and `package-lock.json` (e.g. `0.8.68` → `0.8.69`).
- Add a top entry to `CHANGELOG.md` with the new version, date, and concise change summary.
- Run `node_modules/.bin/tsc --noEmit` before committing.
- Commit the release changes with a clear message.
- Create an annotated git tag named `v<version>` and include the release notes in the tag message.
- Push both `main` and the tag to GitHub: `git push origin main && git push origin v<version>`.
- `npm publish` can sit in npm's server-side "staged" state for a long time on this package
  (~30 MB / ~900 files). `E409 Cannot publish over previously staged version` on a retry means the
  first publish is **still processing**, not that it failed — wait for it (check
  `curl -s https://registry.npmjs.org/@seqyuan%2Fannovibe | jq ."dist-tags"`), do not bump the
  version to route around it. Re-running the publish workflow is safe only after the version appears.
- Publishing is gated on a **green `release-preflight` for the same commit**: `npm-publish.yml`
  polls the workflow runs by `head_sha` and refuses unless one succeeded (bounded at 25 min,
  because a tag is often pushed right after the main push). Re-running the publish job is the
  recovery path — do not delete the step to route around a red gate.
- Push one tag at a time. `npm-publish.yml` is serialized by a `concurrency` group, but a
  replay/backfill of several tags still finishes newest-last-or-first depending on queue order;
  after a multi-tag push check `npm dist-tags` and fix `latest` with
  `npm dist-tag add @seqyuan/annovibe@<newest> latest` if needed.
- Do **not** add an `npm run release` script: publishing is driven by the tag-triggered GitHub
  Actions workflow (`npm-publish.yml`). A local script that runs `next build` + `npm publish`
  bypasses the version/tag checks.
- `npm` is the only package manager here (`package-lock.json`). Do not commit `bun.lock` /
  `pnpm-lock.yaml`; two lockfiles drift and CI only reads the npm one.

---

## Architecture

```
Browser                Next.js Server              AgentSession (in-process)
  │                        │                               │
  ├─ GET /api/sessions ────▶ reads ~/.pi/agent/sessions/   │
  ├─ GET /api/sessions/[id] reads .jsonl file directly     │
  │                        │                               │
  ├─ send message ─────────▶ POST /api/agent/[id]          │
  │                        │   startRpcSession() ─────────▶│ createAgentSession()
  │                        │   session.send(cmd) ─────────▶│ session.prompt()
  │                        │                               │
  ├─ SSE connect ──────────▶ GET /api/agent/[id]/events    │
  │                        │   session.onEvent() ◀─────────│ session.subscribe()
  │◀── data: {...} ─────────│                               │
```

**Session browsing** (read-only): reads `.jsonl` files directly via `lib/session-reader.ts` — no AgentSession created.  
**Sending a message**: `startRpcSession()` in `lib/rpc-manager.ts` creates an AgentSession in-process.

`GET /api/sessions?cwd=` is paginated (`limit`/`offset`, defaults to the full list when `limit`
is absent for old clients; response adds `total`/`hasMore`). The slice is applied to the cached
full per-cwd snapshot, so the cache stays one entry per cwd. The sidebar loads 50 per project and
grows with “Load more”; `scripts/ui-fixture.sh --many N` + `npm run bench:sessions` measure it
(see `docs/session-scale.md`).

---

## File Map

```
app/api/
  sessions/route.ts               GET  list all sessions
  sessions/[id]/route.ts          GET/PATCH/DELETE session
  sessions/[id]/context/route.ts  GET ?leafId= — context for a specific leaf
  sessions/[id]/media/route.ts    GET deferred thinking/image block payloads
  sessions/[id]/subagents/route.ts        GET subagent runs of a session (disk only)
  sessions/[id]/subagents/[runId]/route.ts GET one child's timeline / output
  sessions/[id]/export/route.ts   GET standalone HTML transcript
  file-index/route.ts             GET composer @ file index (git/walk, allow-listed)
  sessions/new/route.ts           returns 410 (no longer used)
  agent/new/route.ts              POST { cwd, message, toolNames?, provider?, modelId? }
  agent/[id]/route.ts             GET state | POST any command
  agent/[id]/events/route.ts      GET SSE stream
  files/[...path]/route.ts        GET/PUT/POST file read/write/upload (allow-listed roots)
  file-tree/{write,delete,rename,mkdir,reveal}/route.ts  file mutations (allow-listed roots)
  file-watch/route.ts             GET SSE directory watcher (allow-listed cwd)
  images/upload/route.ts          POST save pasted images under cwd (allow-listed)
  project-trust/route.ts          GET status | POST trust a project
  models/route.ts                 GET { models, modelList, defaultModel } (cached 60s)
  models-config/route.ts          GET/PUT — read/write ~/.pi/agent/models.json (atomic, 0600)
  plugins/route.ts                GET configured packages | POST install/update/remove
  auth/all-providers/route.ts     GET API-key-capable providers (capability-driven)
  auth/providers/route.ts         GET OAuth-capable providers

lib/
  rpc-manager.ts      AgentSessionWrapper + registry + startRpcSession
  session-reader.ts   parse .jsonl into messages + entryIds (no model catalog)
  session-origin.ts   root / fork / subagent / unknown, from the path shape
  subagent-artifacts.ts   pi-subagents layouts: run dirs, bounded meta reads, child lookup
  subagent-timeline.ts    bounded backward projection of a child session
  subagent-runs.ts    pure assembly of the runs list (sums only what exists)
  subagent-output.ts  tail read of a child's `*_output.md`
  subagent-run.ts     run shape + transcript extraction + snapshot/disk overlay
  subagent-run-format.ts  the one usage-line formatter
  subagent-widget.ts  classify extension widgets; parse `PI_*_JSON:` payloads
  subagent-run-states.ts  THE run-state table (terminal flags) — ASYNC_STATES and the terminal list derive from it
  subagent-rpc-client.ts  pi-subagents in-process RPC transport: one request, first valid reply settles it
  subagent-integration.ts the ONLY `createEventBus()` + `resourceLoaderOptions.eventBus` wiring point
  subagent-control-box.ts server half: capability probe (`ping`/`ready`), command execution, transient emit
  subagent-control-commands.ts  the six `subagent_*` commands: validate → capability → RPC (422 before 501)
  subagent-control-projection.ts  pure projection of RPC replies (path redaction, whitelist, caps)
  subagent-control.ts client half: capability gating, row-action matrix, optimistic stop/interrupt overlay
  subagent-status-poll.ts client refresh pacing: debounce, one in flight, **fail ⇒ stop** (no auto retry;
                      the bounded revival of 0.8.192 — `agent_settled` / drawer reopen / one probe after ≥30 s — is
                      **one** extra attempt each, never a loop)
  subagent-memo-key.ts  memo keys for the subagent run list (stable identity across reloads)
  subagent-tree-model.ts  panel hierarchy rows from (runs, snapshot): containers, depth, honest `+N not shown`;
                      every traversal is budgeted, including the rollup, and it degrades to a flat list, never throws
  subagent-ceiling-model.ts  the pure half of the capability ceiling: dedupe+sort the allow-list, `ceilingChanged()`,
                      the closed sets (modes / statuses / reason codes), `resolveSubagentCeilingMode()`
                      (env > settings > dry-run; `ceilingModeFromEnv()` is its env-only wrapper) and the wire
                      projection `parseSubagentCeilingSnapshot()` (closed sets, count, no paths — used on both
                      sides of the network)
  subagent-ceiling-runtime.ts  the ONLY module that imports `pi-subagents/capability-ceiling`: version floor
                      (`0.83.1`), dual-form loader (jiti vs webpack), every failure returns a status
  subagent-ceiling-extension.ts  the inline extension + the box: session_start/before_agent_start sync,
                      `session_shutdown` releases the handle (**not** death — see the section below), count-only snapshot
  subagent-audit.ts   one JSONL line per `subagent` launch: `policy` from the ceiling box, **payload never read or written**
  subagent-params.ts  `parseSubagentIntParam()` — the query-param grammar shared by the subagent routes
  types.ts            shared TypeScript types
  normalize.ts        normalizeToolCalls() — field name mismatch between file format and our types
  command-env.ts      sanitizeCommandEnv() / withAgentBinPath() — host secrets + host runtime out of subprocess env
  command-env-runtime.ts  the SDK half: sanitized shell-mode operations + the replaceable `bash` spawnHook extension
  path-security.ts    isPathWithinRoots() / isExistingPathWithinRoots() (realpath)
  realpath.ts         realpathForSecurity() — realpathSync.native (kernel `..` semantics)
  file-access.ts      allowed roots + 5s cache; allowFileRoot()
  file-tree-entry-ops.ts  lstat/unlink entry ops for delete/reveal (never touches the link target)
  request-security.ts Host/Origin validation behind proxy.ts
  project-trust.ts    SDK ProjectTrustStore gating for project-local resources
  model-scope.ts      enabledModels glob/fuzzy matching + :thinkingLevel pins
  context-deferral.ts thinking/tool-image payload deferral (block indices preserved)
  context-ring.ts     70/90 pressure thresholds + ring geometry (pure, unit-tested)
  context-breakdown.ts  context bucket estimates (5 measured sections + 1 subtraction, or 2-section fallback)
  prompt-sections.ts  exact compose-time char counts per prompt section + closed-set wire projection
  thinking-hints.ts   describeThinkingAvailability() — unknown / unsupported / known, one grey line
  agent-event-wire.ts  server-side SSE projection (delta-only wire format)
  streaming-message.ts client delta reducer for streaming assistant messages
  draft-store.ts      per-session composer drafts (text only)
  file-fuzzy.ts       @-token parsing + file ranking
  turn-written-files.ts  files written by write/edit tool calls in a turn
  models-cache.ts     60s TTL + in-flight coalescing for /api/models
  workspace-tab-model.ts pure tab open/close/active-tab transitions (+ unit tests)
  provider-listing.ts capability-driven API-key / OAuth provider lists
  atomic-file.ts      temp + rename + 0600 writes; `writeFileAtomicResolvingLinksSync()` also
                      writes *through* a symlink (dotfiles) and refuses a dangling one (`DANGLING_LINK`)
  skill-frontmatter-toggle.ts  pure "toggle one boolean in SKILL.md frontmatter": BOM/CRLF/comments
                      preserved, refuses non-scalar or mixed-EOL frontmatter instead of rewriting it
  request-security.ts Host/Origin checks
  provider-listing.ts capability-driven auth provider lists
  tool-execution-progress.ts latest line from tool_execution_update
  compaction-error.ts  classifyCompactionError() — pure, unit-tested
  fork-plan.ts        planFork(entry) — branched vs empty fork decision
  agent-command-gate.ts  IDLE_GATED_COMMANDS + commandRequiresIdle() (prompt/bash stay outside)
  system-prompt-off.ts  minimal system prompt when all tools are disabled

components/
  AppShell.tsx        layout + URL state + right-panel composition
  AppToolbar.tsx      top bar (title/export/auto-name/theme/panel toggles); small children:
                      SessionTitleEditor.tsx · AutoTitleButton.tsx
  SessionSidebar.tsx  session tree + FileExplorer + paged "Load more"
  ChatWindow.tsx      chat orchestration (send/fork/navigate) + composer
  MessageList.tsx     scroll container, message loop, streaming bubble, minimap mount
  SubagentFloatingPanel.tsx  subagent status button + slide-over
  SubagentPanel.tsx   run list + control buttons + cost line (the P1 control surface)
  SubagentRunDetail.tsx  drill-down: child timeline / output / earlier pages
  ChatInput.tsx       input bar + model/tools controls + drafts/slash commands
  ContextRing.tsx     composer context-pressure ring right of the model seat (hover preview / click pin)
  ContextBreakdown.tsx  its panel: occupancy / thinking (single entry) / budget / consumption / compact
  ExtensionUi.tsx     extension status chips/widgets/notices/dialogs
  TurnWrittenFiles.tsx  per-turn written-file chips
  SessionMediaContext.tsx  sessionId context for deferred media fetches
  MessageView.tsx     renders one message (user/assistant/toolCall/toolResult)
  BranchNavigator.tsx in-session branch switcher
  ChatMinimap.tsx     scroll minimap alongside the message list
  ModelsConfig.tsx    modal for editing models.json (opened from sidebar bottom)
  ModelsConfigTree.tsx  its left-hand provider/model navigation tree (pure presentational)
  FileExplorer.tsx    file tree inside sidebar
  FileViewer.tsx      file content in a tab
  TabBar.tsx          tab bar (Chat + open file tabs)

hooks/
  useAgentSession.ts  load/SSE/reducer/fork/navigate
  useWorkspaceTabs.ts right-panel file tabs (pure transitions in lib/workspace-tab-model.ts)
  useAgentStream.ts   SSE connection lifecycle
  useBashLive.ts      live shell output buffer
  useExtensionUi.ts   extension dialogs/statuses
  useSubagentControl.ts  the control plane's client state machine (zero requests while the drawer is closed)
  useSubagentRuns.ts  subagent run list + 3 s disk polling + drill-down loaders
```

---

## Key Design Decisions & Traps

### AgentSession lifecycle (`lib/rpc-manager.ts`)
- One `AgentSessionWrapper` per session id, keyed in `globalThis.__piSessions`
- `globalThis` survives Next.js hot-reload; plain module-level Map does not
- Idle timeout: 10 minutes. Concurrent `startRpcSession()` calls share a single start Promise (`globalThis.__piStartLocks`)

### Fork must destroy the wrapper immediately
`AgentSession.fork()` **mutates the wrapper's inner state in-place** — after fork, `inner.sessionId` is the *new* session's id. If the wrapper stays alive in the registry under the old id, the next request gets the already-forked state and subsequent forks produce a corrupt `parentSession` chain.

**Fix**: `send("fork")` captures `newSessionId`, then calls `this.destroy()` before returning. The next request for the original session reloads a clean AgentSession from the original file.

### Two kinds of branching — don't confuse them
- **Fork** (“Fork from here” on a user message): creates a new independent `.jsonl` file. Shown as a child in the sidebar tree via `parentSession` header field. It asks for confirmation first.
- **In-session branch** (Continue button / BranchNavigator): multiple entries share the same `parentId`.
  Switching between them is a **read**: the UI calls `/api/sessions/[id]/context?leafId=`; it does not send
  `navigate_tree` (that command exists in `rpc-manager` for CLI/RPC parity but is not on the web path).

### Fork guard defaults and the legacy migration
`forkEnabled` is **auto-fork** and defaults to **false**; `forkSuggestEnabled` defaults to **true** and only
shows the click-only “Fork 新会话” suggestion (with a confirmation) — do not tie the suggestion to the
auto-fork flag. Settings → Sessions writes `forkSettingsVersion: 1`; a settings file without that marker
(pre-0.8.146) is read as auto-fork **off** even if it contains `forkEnabled: true`, so upgrading stops the
old invisible auto-fork. Manual “Fork from here” and the suggestion both call `window.confirm`.

### `writeFileSync({ mode })` is masked by the umask
`writeFileAtomicSync()` sets the mode with **`chmodSync` before the rename**, not through `writeFileSync`'s
`mode` option: that option is masked by the process umask, so on any host with the common `022` a `0664`
target silently became `0644` (this shipped in 0.8.175 and CI caught it — the dev machine's umask is `002`,
so the local run was green). Any test that asserts a permission bit must set the umask explicitly
(`lib/session-reparent.test.mjs`) instead of assuming the runner's default.

### A rename replaces a symlink — write through it instead
`rename` lands on the **path**, so atomically replacing `SOUL.md -> dotfiles/…/SOUL.md` swapped the link for a
plain file and left the linked copy stale, with no error anywhere. That is why every “edit this one file for the
user” path (persona / harness / settings / `MEMORY.md` / `SKILL.md` / memory JSONL) goes through
`writeFileAtomicResolvingLinksSync()`: it resolves the link and renames onto its target, so the link survives.
A **dangling** link is refused (`DANGLING_LINK`, surfaced as 409 + `DANGLING_LINK_MESSAGE` by the routes) rather
than “helpfully” replaced — `existsSync()` is false for it, so the naive path looks like “file not created yet”.
Same rule, second implementation: `lib/models-config-target.ts` (models.json predates the helper). A memory-tool
failure is re-thrown **without** the absolute path (`lib/memory-runtime.ts`), because a tool error message lands
in the model's context and in the transcript.

### Reparenting children on delete
`DELETE /api/sessions/[id]` re-attaches direct children by rewriting **only their first JSONL line**, and that
write path is not free-form: `lib/session-reparent.ts` reads a bounded head to pick candidates (the full file is
read only for the few that change), `reparentSessionContent()` returns `null` when nothing must change, children
with a live `isBusy()` wrapper are skipped (a rewrite would race their appends), and the write goes through
`writeFileAtomicSync()` — never `writeFileSync`, which truncates before writing and leaves a half-written session
file if the process dies. Deleting a *root* drops the child's `parentSession` key instead of leaving a dangling
path. `docs/tech-debt.md` §19 records the one thing no black-box test covers here.

### Session files can be fully rewritten
`parentSession` in the header is **display metadata only** — has zero effect on chat content. Safe to `writeFileSync` the entire file (pi does this itself during migrations). Used when cascade-reparenting children on delete.

### ToolCall field normalization
Pi stores toolCall blocks as `{type:"toolCall", id, name, arguments}` but `ToolCallContent` uses `{toolCallId, toolName, input}`. `normalizeToolCalls()` in `lib/normalize.ts` handles this — called in both `session-reader.ts` (file load) and `useAgentSession.handleAgentEvent()` (streaming).

### entryIds must include every context-visible entry
`lib/session-reader.ts` builds `entryIds[]` in parallel with `messages[]`. The SDK's `buildSessionContext()` also emits `custom_message` (e.g. `subagent-notify`) and `branch_summary`; if `isContextEntry()` skips them, every later `entryIds[idx]` shifts and Fork/Continue targets the wrong entry. Keep that predicate in sync with pi's `appendMessage()`.

Tail pages use the same rule via `projectProducingMessages` (`lib/session-tail.ts`): when one entry projects to multiple messages (compaction system + summary), extras get `${entryId}:extra:${n}` so `entryIds[i]` stays aligned with `messages[i]`. Fork / Continue / compaction expand must call `realEntryId()` (`lib/session-window.ts`) before talking to the agent — never send an `:extra:` id to the SDK.

### Session window (limit/offset + replace / keep-append)
`GET /api/sessions/[id]?limit=&offset=` is a turn-aligned tail page (hard cap 200). Mount uses `includeState&limit=50` (or the cached window size on remount). Client merge (`lib/session-load-url.ts` `decideSessionLoadMerge`):

- **replace** — mount, soft refresh before Load earlier, and authoritative reloads (`replace: true` for bash_done / compaction / stall). `replaceFetchLimit` covers the loaded window and **clamps to 200** (never drops `limit`, never falls back to a full-context download).
- **keep-append** — idle poll after an explicit Load earlier, or while a live `message_end` entry is not in the file yet. Append unseen entryIds only; `hasMore` is `windowCount < total`, not the page's own `hasMore`.

`windowMessageCountRef` / cache `loadedMessagesCount` count **file** entryIds only (pending composer bubbles do not inflate the next offset). `loadedEarlier` is stored on `CachedSessionEntry` and is set only by Load earlier (alignment past 50 alone does not count). Compute the next window from `messagesRef` / `entryIdsRef` synchronously — do not read side effects out of a `setState` updater (React 19 may defer it).

Parsed session entries for a file live in an mtime-keyed LRU (`lib/session-entries-cache.ts`); media/thinking lookups reuse it so a lazy fetch does not re-parse the JSONL.

### Composer `@` file menu
`lib/file-fuzzy.ts` parses the token immediately before the cursor (start-of-text or after whitespace;
`user@example.com` must not trigger) and ranks entries. `/api/file-index` is allow-list guarded and prefers
`git ls-files -z --cached --others --exclude-standard`; otherwise it walks up to depth 8 with hard caps.
The no-query response is capped at 5000 entries with `truncated: true`; ChatInput then debounces server-side
`?q=` searches. Completion inserts `@path ` (or `@"path with spaces" `) and leaves the trailing space so the menu
closes.
- Keep the `atQueryKeyRef` guard: ArrowUp/Down keyup calls `syncAtCursor`, which must not reset the active index when
  the query text did not change.

### Slash menu: the row index is derived from the filtered list
`components/ChatInput.tsx` renders the menu as three fixed sections (native / prompt shortcuts /
skills+extensions) whose rows carry `data-slash-index`. `filterSlashSection()`
(`lib/slash-menu-filter.ts`) filters and stably orders **one section at a time** — a global sort of
the flattened list would pull `/compact` into the middle of the skill list. Two invariants:

- `slashEntries`, `slashOffsetShortcut` and `slashOffsetDynamic` are all computed from the
  **filtered** section lengths, and an empty section drops its header too. Any one of them left on
  the unfiltered array makes `data-slash-index` disagree with `slashEntries[slashActiveIndex]`, so
  `Enter` inserts a command the user cannot see (the front-end version of the `entryIds` alignment bug).
- the filter input lives **inside** the wrapper that owns `handleSlashKeyDown`, so its keydowns
  bubble there; the `Enter` branch must keep the `event.nativeEvent.isComposing` guard, or a Chinese
  IME's composition-confirm Enter inserts a row instead of the text being typed.

The menu opens from a button (typing `/` in the textarea does not open it) — `!` shell mode, the `@`
file menu and prompt-history arrows each own their own boundary (`atQueryKeyRef`); the filter box
keeps the new surface inside one component.

### Shell mode (`!` / `!!`)
`ChatInput` treats a non-empty value starting with `!` as a shell command when there are no attachments. `!cmd` adds
the output to model context; `!!cmd` sets `excludeFromContext`. `rpc-manager.send("bash")` guards on `isBusy()` /
`isBashRunning`, calls `inner.executeBash(command, onChunk, { excludeFromContext, operations })`, and emits
`bash_execution_start` / `bash_execution_update` / `bash_done`. `executeBash` records a `bashExecution` message in the
session; the route invalidates the context cache and the client reloads on `bash_done`.
- The UI throttles chunks into `bashLive` at 60ms; `bash_done` closes the live panel (final output comes from the
  reloaded session).
- `abort` delegates to `abortBash` when a shell is running; `abort_bash` is also a standalone command.
- `BashExecutionMessage` is part of `AgentMessage`; `MessageView` renders it with `TerminalOutput`. Keep the session
  context `entryIds` alignment in mind — bash entries are `type: "message"` and count like any other message.

### Subprocess env is sanitized — the host's secrets are not the user's
The SDK's bash spawns with `getShellEnv()` = `{ ...process.env }`, and this server's env carries
`ANNOVIBE_INTERNAL_TOKEN` (injected by `bin/pi-web.js`) and used to keep `ANNOVIBE_PASSWORD`. So
`!echo $ANNOVIBE_INTERNAL_TOKEN` — or the model's own bash — printed a host credential into the model
context and the transcript. `lib/command-env.ts` (pure, unit-tested) is the one decision:
`sanitizeCommandEnv()` copies then deletes **host secrets** (the six names, also the source of
`EXTERNAL_APP_ENV_DENY`) and **host runtime** (`PORT` / `NODE_ENV` / `NEXT_*`); every other
`ANNOVIBE_*` / `PI_*` survives. Case-folding is Windows-only.

Four injection points, all through `lib/command-env-runtime.ts`:
- **shell mode** — `operations: createSanitizedBashOperations({ shellPath })`. The wrapper must also
  **prepend the SDK's managed `bin/` back onto PATH** (`withAgentBinPath()`): `getShellEnv()` does that
  and is *not* exported, so a wrapper that rebuilds env from `process.env` silently makes `pi` / `rg`
  unreachable in shell mode (`test:api` 15ae asserts both halves).
- **model bash tool** — an inline extension registering the **same name** `bash` with the SDK's native
  `BashToolOptions.spawnHook`, which runs *after* `getShellEnv()` (so PATH and `PI_*` are already there).
  Keep the name: preset inference compares exact sets. `defaultActive: false`, because an extension tool
  otherwise activates on registration and bypasses the user's tool switch.
- **`bin/pi-web.js`** — `maybeSetupAuth()` deletes both password names **before** the "auth file exists"
  early return; that branch never uses the password but used to leak it all the same.
- **`lib/npx.ts`** — unconditional, because all four callers pass `{ ...process.env }` explicitly.

**`replaceable: true` is the "user extension wins" mechanism — do not drop it.** Inline factories load
*after* user extensions, so a plain same-name registration takes over a user's sandboxed/remote `bash`
and reports `Tool "bash" conflicts with …`. Measured with `DefaultResourceLoader`: a named inline
extension marked `replaceable` is dropped whole, with zero diagnostics, when a user extension owns the
name. Residual surfaces we cannot reach (SDK `DefaultPackageManager` npm/git, the never-activated
`powershell` tool) are `docs/tech-debt.md` §43.

### File tab viewer state
`Tab.viewerState` (`lib/file-viewer-state.ts`) keeps `scrollTop`, preview/diff mode, and word wrap per open file tab.
`TextFileViewer` captures the initial state in a ref (so prop updates from scroll reports do not reset it), restores
scroll on the first data render, and reports scroll at 150ms intervals. Mode changes report immediately; the first
report after mount is skipped so it cannot overwrite the restored scrollTop with 0.

### Package plugins
`app/api/plugins` uses pi's `SettingsManager` + `DefaultPackageManager`. `listConfiguredPackages()` drives the list;
`resolve(() => "skip")` provides resource counts without installing missing sources. Install/update/remove call the
manager's `*AndPersist` / `update` methods and must state whether the operation is project-local. Project installs
require the project to be trusted (SDK check). After a project-local change, idle wrappers for that cwd are destroyed
so the next start reloads extensions/skills/themes. Network/npm/git operations can take minutes — the route sets
`maxDuration = 120`.

### Browser notifications
`lib/browser-notifications.ts` only notifies when the page is hidden or unfocused. Permission is requested from a
user gesture on the first send / shell run (`requestNotificationPermission()`); if the user denies it, nothing is
shown. Agent completion is notified from `ChatWindow`'s wrapped `onAgentEnd`; extension dialogs notify on
`extensionDialog.id`. Notifications are best-effort — never block sending.

### Workspace memory
`lib/workspace-memory.ts` stores the last session id per project cwd in localStorage. AppShell sets
`pendingRestoreSessionId` from it in `handleCwdChange`; SessionSidebar waits for that project's session list,
verifies the session still exists and belongs to the cwd, then selects it and updates the URL. A stale id is dropped
once the list settles. `handleSelectSession` / `handleSessionCreated` / fork remember the new id; delete forgets it.

### Session export
`/api/sessions/[id]/export` loads the SDK's `dist/core/export-html/index.js` through a runtime `new Function("return import(...)")`
because bundlers rewrite dynamic imports with computed specifiers. `exportFromFile(input, outputPath)` **writes a file
and returns the path**, not the HTML — read the temp file, then delete it. The SDK template's recursive tree helpers
are not patched (pi-web's workaround); very deep linear sessions may overflow in the exported page.

### Extension UI bridge
`startRpcSession()` creates the wrapper, calls `bindExtensions()` **before** building the custom system prompt, then starts
the wrapper. Binding order matters: extension `session_start` handlers may set statuses/widgets and
`resources_discover` may add skills/prompts that the custom prompt and `get_commands` must see.
- Supported: dialogs (`select` / `confirm` / `input` / `editor`), `notify`, `setStatus`, string-array `setWidget`,
  `setTitle`, `pasteToEditor` / `setEditorText`, and `extension_ui_response`.
- `custom()` (terminal component rendering) returns `undefined`; `setFooter` / `setHeader` / editor components are
  terminal-only and ignored.
- Pending dialogs are cancelled when the wrapper is destroyed. Startup notifications emitted before an SSE client
  connects are not replayed; statuses/widgets are returned by `get_state` instead.
- `get_commands` returns extension commands + prompt templates + skills (with `disableModelInvocation`); the slash
  menu renders them under “Skills & Commands”.
- `agent_settled` (pi 0.84+) is forwarded to clients and resets runtime/UI state after retries, compaction, and follow-ups.

### Deferred context payloads (thinking / tool-result images)
`/api/sessions/[id]` and `/context` accept `deferThinking=1` / `deferMedia=1`; the UI always requests both.
`lib/context-deferral.ts` blanks thinking text and strips inline base64 tool-result images **without changing block
indices**. The UI fetches a block from `/api/sessions/[id]/media?kind=thinking|image&blockIndex=…` (thinking uses
`entryId`, images use `toolCallId`; `lib/session-reader` reuses the cached entries so a lazy fetch does not re-parse
the JSONL).
- Kernel-plot render results (`details.schema === "kernel-plot.render.v1"`) are **not** deferred: their save UI needs
  the base64 payload immediately.
- The session context cache stores either full or deferred context. `hasDeferredBlocks()` detects a deferred entry and
  forces a rebuild for a full request; do not reuse it blindly.
- Deferred images keep their content index so the media endpoint can resolve them; never filter the block out.

### SSE events are delta-only
`projectClientEvent()` in `rpc-manager.ts` forwards only `assistantMessageEvent` deltas: it drops the cumulative
`message`, drops `partial`, and adds `{id, toolName}` metadata for `toolcall_*` events (read from `partial` on 0.80).
Every delta is O(delta) instead of O(message), and the 200-event replay buffer stays small.
`lib/streaming-message.ts` assembles the streaming assistant message on the client. It also accepts the older
cumulative snapshot form, so raw/legacy events still render. `message_end` remains authoritative and replaces the
assembled message. `lib/stream-session-manager.ts` separately accumulates text/tool calls from the same deltas.
**Upgrade status**: pi SDK `1.8.0` is in place (the 1.4 note below is kept for history; 1.8 needed
**zero** source changes). `message_update` still carries `assistantMessageEvent.partial`;
`projectClientEvent()` keeps stripping it so the wire format stays delta-only. `agent_settled` is now forwarded.

**`message_end` is the one whole-message frame, so it carries an image budget.** A tool result with an
inline base64 image used to be forwarded verbatim — one 400 KiB image became a 400 KiB SSE frame *and*
a 400 KiB entry in the 200-event replay ring, which a reconnect then re-downloaded. The HTTP side's
`deferMedia=1` never applied here. `projectClientEvent()` now sums the inline image characters of a
`toolResult` frame (both `data` and `source.data`; a `path`-backed image costs nothing) and, above
`MAX_INLINE_IMAGE_CHARS` (256 KiB, measured per **frame**, not per block), runs the message through
`applyContextDeferral(message, { deferToolResultImages: true })` — the same stripper the HTTP routes use,
so block indices survive and `DeferredImageTile` fetches the payload from `/api/sessions/[id]/media`.
It copies; the source message object is shared with the session-read path. `bash_done` needs no budget
(the SDK already truncates its output). Pinned by `lib/agent-event-wire.test.mjs` **and** `test:api` 15af
(`/api/smoke/sse-image-budget`): the unit tests only prove what the projection does, the probe proves
`forwardEvent()` actually calls it — bypassing `projectClientEvent()` at that call site leaves all 13 unit
cases green while the wire and the replay ring keep the base64 (measured).

**There is a third channel: transient events** (`emitTransient()` in `rpc-manager.ts`, used for
`subagent_activity` / `subagent_child_status`). They bypass `projectClientEvent()` entirely and deliberately:
they do **not** enter the 200-event replay ring (`bufferReplayEvent`), do **not** refresh `lastEventAtMs`
(`recordRuntimeEvent`), carry no `__eventId`/`__eventSequence` (so an `id:` frame is never sent and the
client's `Last-Event-ID` cursor is neither advanced nor cleared), do **not** reset the idle timer, and they are
never replayed — the panel re-reads `subagent_status` when it opens. The client keeps them out of
`lastStreamActivityAtRef` (`isSubagentControlEvent()`), otherwise `jobs-changed` at ~1/s would keep the 25 s
stall watchdog asleep forever. Both halves are pinned by `lib/subagent-streaming-guards.test.mjs` — that test
is a "delete it and you shipped a regression" guard, not a style check (audit R4 M1/M2 survived without it).

### Streaming content must stay dense — no holes, ever
Delta-only means a delta can arrive for a `contentIndex` the client never saw a `*_start` for: the SSE replay
ring is trimmed from the head, and `planEventReplay()` reports the gap for a *cursor* reconnect but a first
mount (refresh / tab return / boundary retry) has no cursor at all. `updateContentBlock()` in
`lib/streaming-message.ts` therefore pads skipped slots with `{type:"text", text:"", padding:true}` instead
of assigning `content[contentIndex]` on a short array — a sparse array makes `blocks.entries()` and
`for (const block of content)` yield `undefined`, and every consumer reading `block.type` threw
`Cannot read properties of undefined (reading 'type')` into the **route** boundary, blanking the whole app.
Consumers must pair that with `isContentBlock()` / `isPaddingBlock()` (`lib/content-blocks.ts`) and never
assume `content[i]` is a block. `MessageErrorBoundary` wraps each row so one bad message costs one row.

### Subagent children are a third kind of session

`pi-subagents` writes three shapes under a session's own directory:

```
<sessionsRoot>/<cwd>/<ts>_<uuid>.jsonl                                   top level (root or fork)
<sessionsRoot>/<cwd>/<parentBase>/<runGroup>/run-<N>/session.jsonl        child session
<sessionsRoot>/<cwd>/<parentBase>/forks/<runDir>/<ts>_<uuid>.jsonl        fork-context child
<sessionsRoot>/<cwd>/subagent-artifacts/<runId>_<agent>_<i>_meta.json    step artifacts (7-day sweep)
```

- **The directory name is not the session id.** The `run-0` sample on this
  machine sits in `9d14247a…` while its header `id` is `01a19b36…`. Child
  sessions are located by *enumerating directories* (`locateChildSession()`),
  never by mapping an id back through `resolveSessionPath()` — that lookup
  resolves to the parent or 404s, and either way it is the wrong file.
- `SessionInfo.origin` (`lib/session-origin.ts`) answers `root / fork / subagent /
  unknown` from the **path shape**; the header's `parentSession` only breaks the
  two-segment tie, because the same machine has child sessions with and without
  it. `buildSessionTree()` draws an edge only for `origin === "fork"`, which
  keeps a child from getting a *fake fork edge* — it does **not** keep it off the
  root level: measured, a session with `origin: "subagent"` renders as a
  **top-level node** with no children. The line that actually holds is the next
  one — `listSessions()` only scans top-level `*.jsonl`. If a nested scan is ever
  added, children will appear at the root level as `unknown` / `subagent`; that is
  the mechanism to guard, not `buildSessionTree()`.
- Children stay **out of the sidebar**: `listSessions` still scans only
  top-level `*.jsonl`, and `lib/file-access.ts` roots do not include
  `~/.pi/agent/sessions` (adding it would make `auth.json` / `models.json`
  readable through `/api/files`). Drill-down reads them through the session
  routes, which derive every path from `resolveSessionPath(id)` + membership.
- `subagent-artifacts/` is **flat and shared by every session of that cwd**, so
  `readArtifactMetas()` filters on the parent's header uuid — and the file cap
  counts *this session's* metas, not the directory's. Capping the directory
  first starved a session of its own metadata after ~50 runs had accumulated
  (253 files, 3 ours, ours sorted last → 0 returned).
- The timeline reads text only. An `image` block contributes `hasMedia` and
  nothing else; a tool call contributes one whitelisted *target* field
  (`file_path` / `path` / `command` / `pattern` / `url` / `query` / `description`
  / `notebook_path`). Payload fields never reach a preview.
- Never add these files to `lib/file-access.ts` roots and never widen
  `/api/files` to reach them. Member-set validation **plus** kernel-realpath
  containment **plus** the header kinship check is the whole boundary; a route
  that replaces any of the three with a prefix check is a vulnerability.

### A detached subagent receipt is not a status

`pi-subagents` rewrites the tool result as `exitCode: -2` + `detached: true` when
a background child outlives the call, and the transcript never learns the
outcome. Reading `-2` as `failed` (the original bug) and reading it as `running`
for ever (the second bug) are the same mistake: the transcript has no
observation, so a row must not pretend to have one. The single exception to
"disk never changes status" is that a **detached** row adopts a terminal status
from the artifact meta — measured on a real session, a row still displayed as
`running` five days after its meta recorded `exitCode: 0`, with the panel
polling every three seconds for the privilege. Every other row keeps the
transcript's status; the disk only fills gaps.

That exception has **three** premises, all inside `overlayDiskRun()` in `lib/subagent-run.ts`
(they were only in code comments until 0.8.198 — do not widen any of them):

1. **the transcript itself says detached** (`run.detached === true` / `exitCode === -2`);
   the disk side is never allowed to license itself;
2. **the disk status is terminal** (`completed` / `failed`) — a `running` meta changes nothing;
3. **the child index lines up** with the run's own `results[]`; with more than one child and no
   unambiguous match, `pickDiskChild()` declines to guess rather than adopting the wrong lane's
   outcome (0.8.192: the detached check now scans **all** `results[]`, not just `results[0]`).

### `PI_*_JSON:` extension widgets are protocols, not display text
`pi-subagents` uses `setWidget("subagent-async", ["PI_SUBAGENT_ASYNC_JSON:{…}"])` in RPC mode as a bounded
host-inspection payload; its documented sibling `subagent-inspect` says hosts **must not render** it. Never
render `widget.lines` verbatim and never add a "just show the raw payload" fallback: parse the prefix into a
typed snapshot (caps + closed enums), render a one-line human summary, and drop any unknown `PI_*_JSON:`
widget. The same channel is display text for ordinary extensions, so the classifier — not the key alone —
decides: `lib/subagent-widget.ts` (`classifyExtensionWidgets()`) is the only path from
`useExtensionUi` to the renderer, and `ExtensionStatusBar` never receives raw `lines` for a machine key.
`lib/subagent-run.ts` merges the parsed snapshot into the subagent panel so running lanes are visible
before their `subResult` is written.

### The capability ceiling is dry-run, and its audit line is one line
“Whatever the parent turned off, a child must not be able to turn back on.” `lib/subagent-ceiling-model.ts`
builds the ceiling from the live loadout (`getActiveToolNames()`, dedupe + sort) plus one **explicit** input,
`denyExtensions`, which comes from project trust (below), and `lib/subagent-ceiling-extension.ts` keeps one
registration in pi-subagents' in-process registry in sync on
`session_start` / `before_agent_start` / `session_shutdown`, and the mode switch is
`ANNOVIBE_SUBAGENT_CEILING` = `off` | `dry-run` (**default**) | `enforce`. Dry-run computes and logs one line
and registers nothing, so shipping it changes no behaviour; the empty allow-list is meaningful (`[]` ≠
`undefined` — omitting the field would mean “no restriction”, which is the bug this feature exists to
prevent), and an unknown env value stays **off** with one warning.
**Mode resolution order: env > `annovibe-settings.json` (`subagentCeiling`) > `dry-run`**
(`resolveSubagentCeilingMode({ env, settings })` in `lib/subagent-ceiling-model.ts`; the box resolves it once
at creation and passes the answer down as `deps.mode`, so `lib/subagent-ceiling-runtime.ts` — and its tests —
never read the user's settings file). An invalid settings value degrades to `dry-run` with one warning, never
to `enforce`; spelling the default out loud (`ANNOVIBE_SUBAGENT_CEILING=dry-run`) is honoured (it used to fall into
the unknown branch → warning + **off**, i.e. the opposite of what it says).
What `[]` *does* downstream is measured, not guessed: pi-subagents launches an agent with no skills with
`tools: []`, and **throws** for an agent that needs lazy skills (`… excludes required tool 'read' for lazy
skill loading.`). Fail-closed and correct — but the honest description is “a launch that fails with a message
that never mentions the parent's tool menu”, **not** “the child silently gets no tools” (`docs/tech-debt.md`
§23 item 5). The reachable shape is “the parent kept `subagent` but turned `read` off”: with `allowedTools: []`
the parent cannot even emit the call.

Two traps, both measured rather than guessed:

- **`0.83.1` is a hard version floor** (`MIN_PI_SUBAGENTS_VERSION`). Before it, pi-subagents' per-session
  lookup did not find a host extension's registration: it looked enforced and enforced nothing. Below the
  floor the runtime reports `too-old` and refuses to register — the *worse* failure is the one that looks fine.
- **`jiti` cannot use the `new Function("return import(...)")` form.** That form is what Next/webpack needs
  (a literal `import(variable)` becomes a bundle-relative module context). pi's extension loader compiles to
  CJS inside a `vm`, where it throws `A dynamic import callback was not specified.` — and the catch that
  turned that into “optional feature unavailable” was the silent fail-open from the P2-2 probe: children kept
  `bash`. `lib/subagent-ceiling-runtime.ts` therefore tries both forms (runtime-built import, then a literal
  `import(/* webpackIgnore: true */ …)`) and reports `failed` if both die.

**Where the ceiling is proven to work:** `lib/subagent-ceiling-contract.test.mjs`, in `npm test`. It calls the
*installed* pi-subagents' `resolvePiLaunchToolPlan()` (entry resolved from the package's own `exports` map,
`pi-subagents/child-tool-plan`) and asserts the audit: ceiling `allowedTools: ["read"]` + agent `tools:
["bash","read","grep"]` ⇒ `effectiveTools === ["read"]`, `removedTools` contains `bash`; `allowedTools: []`
removes **all three**; no ceiling ⇒ every tool kept and **no** `capabilityAudit`. That last one is the negative
control — without it the first two would pass against a function that ignores the field entirely. It needs no
Next build and skips (never fails) where pi-subagents is not installed. This is the one assertion that can
notice an upstream rename; everything else on our side only proves what we *asked for*.

**`mcp:` selectors are covered by `allowedTools` — measured, not assumed.** The old debt entry claimed the
opposite (“only `denyExtensions` can stop them”); `0.84.0`'s `child-tool-plan.js` filters `effectiveMcpSelections`
through the same `allowedToolSet`, so `allowedTools: ["read"]` drops `mcp__demo__query` and names it in
`removedTools` (three more cases — kept-when-listed, no-ceiling control, `denyExtensions` — are in that same
test file). What `allowedTools` genuinely cannot reach is an MCP server an **ambient extension** registers for
the child; that is `denyExtensions`' job, i.e. the trust wiring below, not a selector hole.

**`denyExtensions` is project trust, read once per box.** `buildSubagentCeiling(tools, { projectTrusted })`
takes the boolean as a **required** argument (a security switch must not have a silent default) and only a
positive answer opens extensions — `undefined` / `{}` / non-boolean all mean “not trusted”. The box receives
it as `resolveProjectTrusted`, wired in `lib/rpc-manager.ts` to
`getProjectTrustStatus(cwd, agentDir).trusted` (`lib/project-trust.ts`, the same `ProjectTrustStore` as the
banner), so the box never imports the SDK and `npm test` never reads a real trust file. Read **once at box
creation**: a trust change already destroys that cwd's idle wrappers, so per-turn reads would only add fs
work to `before_agent_start`. Fail-closed in both shapes and never silent: no reader wired ⇒ untrusted;
reader throws ⇒ untrusted **plus** `reason: "trust-unreadable"` (closed-set code, no message, no path).
`denyExtensions` is visible in `box.snapshot()` / `get_state.subagentCeiling` /
`subagent_capabilities.ceiling` (the wire projection only accepts a literal `true` — an older server that
omits it must not be read as claiming “extensions closed”), and the audit line carries the field only when
it is `true`. The panel appends 「（项目未信任：扩展与 MCP 对子 agent 关闭）」 **only** on
`enforce + registered`: in `dry-run` / `not-synced` / unavailable nothing is registered, so that sentence
would be a field pretending to be a fact. Dry-run still registers nothing, so this changes no behaviour.

**The count moves during a session, and that is correct.** Measured on a live session: `get_state`
reported `allowedTools: 19` before the first turn and `8` after it, because the ceiling is rebuilt from the
parent's *live* loadout on `before_agent_start`. So `get_state.subagentCeiling.allowedTools` and an audit
line's `allowedTools` array describe different moments — they may legitimately disagree, and neither is stale.
Do not "fix" that by freezing the value at startup: a frozen ceiling keeps a tool the user has since disabled.

The ceiling's own visibility is `get_state.subagentCeiling` (`subagentCeilingSnapshot()`): `null` = not wired,
otherwise `{ mode, status, allowedTools: <count>, applied, reason? }` — count-only, path-free, and read from
the box's in-memory snapshot so a polled `get_state` triggers **no** RPC, import or fs. Its status and the
audit line's `policy` come from one table (`subagentPolicyFromCeiling`), so “enforced” cannot mean two things.

**`applied` is the only evidence that a registration exists right now** — not `status`. The runtime object
outlives `dispose()`, so `status` keeps saying `registered` after the handle is gone. `not-synced` is the
closed-set value for “`enforce` is on but nothing is registered right now”, and **the UI must show it as
`warn`** — never as “enforced” (`describeCeilingHint()` → `data-tone="warn"`, pinned by
`lib/subagent-control.test.mjs` + two `npm run smoke:ui` checks). That is the reason the capability reply now
carries `ceiling` (`{ mode, status, allowedTools: <count>, reason? } | null`, projected by
`parseSubagentCeilingSnapshot()` — closed sets, a count, no paths, no free text): the panel re-reads it on the
`subagent_capabilities` call it already makes when the drawer opens, so “the ceiling is not in effect” is
visible without reading `get_state`'s JSON. Two consequences that
must not be re-broken:

- **`dispose()` is not death.** pi's `session.reload()` is exactly “emit `session_shutdown`, build a new
  runner for the same session, emit `session_start`” and it reuses these factories, hence the same box. So
  `dispose()` only releases the handle (and bumps an `epoch` so an *in-flight* `sync()` cannot register into
  a runner that is already gone); the next `session_start` registers again. Pinning the box dead left the
  reloaded session with no ceiling for the rest of its life.
- **`enforce` without a registration is `not-synced`**, a closed-set value in `SubagentAuditPolicy`, not
  `enforced` and not `unavailable`. `enforced` there would describe a fail-**open** window as a constraint;
  `unavailable` would send a reader to reinstall a package that is fine. The reload window can therefore no
  longer claim `policy: "enforced"` with an empty `allowedTools`; a genuinely empty parent loadout can, and
  that line is true — and unreachable, because without tools the `subagent` call itself cannot be emitted.

The panel-side warning (“子 agent 能力受限 / 未生效”) is still open — see `docs/tech-debt.md` §23.

One audit line per `subagent` call, `~/.pi/agent/subagent-audit.jsonl` (`lib/subagent-audit.ts`, best-effort
like `lib/auth-audit.ts`: never throws, one warning, capped at 1 MiB then one `audit_disabled` marker). It
records what the launch **aimed at** — call shape (`single`/`chain`/`parallel`/`workflow`/`status`) from key
*presence* only, one sanitized `agent` name, `taskCount`, `policy`, ≤40 tool names — and **never the payload**:
one tool input can carry a whole file; `~/.pi/agent` is app-readable with no redaction route; and the
authoritative record of “what the child actually did” is the **child session's own JSONL**, which the subagent
routes already read. `args.task` / `args.prompt` / `args.message` are never read — not even their length — and
`taskCount`/`action` come from `typeof`/`Array.length` alone. The write is queued with `setImmediate` from
`tool_execution_start` (every tool call is a hot path) and skipped entirely when the mode is `off`.
One spelling for “no child name”: `UNNAMED_AGENT = "(unnamed)"`, used by both the builder and the
`audit_disabled` marker. `sanitizeAgentName()` returns it unchanged, because parentheses are outside
pi-subagents' identifier set — sanitization can never *produce* it, so `jq 'select(.agent=="(unnamed)")'`
matches exactly the nameless rows instead of missing all of them (the pre-0.8.198 split produced `unnamed`
for normal rows and `(unnamed)` for the marker).

### `models.json`: pi's reading, one synchronous write

Three modules own the file, and each one exists because the naive version was wrong:

- **`lib/models-config-json.ts` — the reading.** pi's loader is
  `JSON.parse(stripJsonComments(stripBom(content)))`, so pi **accepts** a BOM, `//` comments and
  trailing commas. A plain `JSON.parse()` in our routes made those files read as empty: the panel
  listed no provider and `PUT` refused forever (no corruption — a dead end). Being stricter than
  pi is therefore a defect, and every reader must share this one: the editor route,
  `models-config/test|discover` (credential backfill — an unreadable file meant "no key on disk",
  so the Test button answered 401), `/api/models` (an unreadable file meant "no provider configured",
  so the whole built-in catalog was listed and the user's own `contextWindow` / `thinkingLevelMap`
  were ignored) and `/api/debug-models`. Readers that only need the content call
  `readModelsJsonBestEffort()` (`lib/models-config-write.ts`) — do not re-copy a `readModelsJsonFile()`
  into a new route, which is exactly how the `/api/models` copy was missed the first time. A blank file reads as
  `{ providers: {} }` — pi itself errors on it, but nothing is recoverable from empty bytes and
  refusing to write would lock the panel out; a truncated file is still refused. Saving writes plain
  JSON, so comments are dropped — that is what `GET`'s `configNotice` exists to say out loud
  (a UI-only key: it is in `UI_ONLY_KEYS` and is deleted on read).
- **`lib/models-config-target.ts` — the write target.** The atomic write is temp + rename, and a
  `rename` onto a **symlink** replaces the link with a plain file while the link's target keeps the
  old bytes: normal-looking saves, a dotfiles repo that silently stops updating. Resolve the link
  and rename onto its target. A **dangling** link is refused (500 with its own message) — `existsSync()`
  is false for it, so "file missing, write freely" would quietly eat the user's link.
- **`lib/models-config-write.ts` — the pipeline, as one synchronous function.**
  `① shape → ② read → ③ refuse on read failure → ④ revision → ⑤ fields → ⑥ merge credentials →
  ⑦ sanitize + write`. It is synchronous **on purpose**: the revision fence works because two
  concurrent PUTs cannot interleave between the read and the write (Node is single-threaded and the
  route's only `await` is `req.json()`, before the call). One `await` added inside would make the
  fence decorative — `lib/models-config-write.test.mjs` pins "two saves from the same base revision:
  the second one conflicts instead of silently winning". Cross-process (two servers on one
  `~/.pi/agent`) is still unguarded: `docs/tech-debt.md` §25.

`X-Models-Config-Revision` stays a **header** (a body field would land on disk through
"GET response PUT back verbatim"), and a missing header still means an unconditional write, so
scripts and old clients are unaffected.

**Catalog backfill has a second, id-only layer** (`lib/catalog-model-fallback.ts`, wired in
`/api/models` on both the runtime and compat paths). A relay provider (`my-relay`) hosting
`deepseek-v4-pro` misses the `normalizedProvider:id` lookup, and without the fallback the UI
offers levels the model rejects (DeepSeek V4 Pro is high/max only). Rules: identical entries
merge; on conflict only the **home provider** wins (id-prefix, or the kimi→moonshotai / glm→zai
family aliases — metadata inference, NOT capability/auth, which stays capability-driven);
no home ⇒ skip, never guess. It repairs **only `reasoning` / `thinkingLevelMap`** — never
`contextWindow` / `maxTokens` (a user may have shrunk the window deliberately; an id-based
override would silently undo it). Explicit user values (including `reasoning: false`) always win.

**The Models panel picker is display-curated, the API is not.** `lib/provider-picker.ts`
(featured order / search-reaches-all / show-all / the bailian dashscope preset — the SDK has no
百炼 provider, `qwen-token-plan*` is a different subscription) only decides which cards render;
`/api/auth/all-providers` keeps returning the full capability-driven list, configured providers
stay visible in the tree, and the OAuth subscription rows are gone from the picker by product
decision (logged-in credentials remain manageable in the tree). The ModelDetail **cost editor is
removed** — `ModelEntry.cost` stays in the type and on-disk values pass through GET→PUT untouched;
do not "restore" it by stripping cost from the payload.

**The model wizard is a funnel, not a second write path.** `components/ModelWizard.tsx` (presets in
`lib/model-presets.ts`, pure logic in `lib/model-wizard.ts`) produces a `ProviderEntry + models[]`
and injects it through `importDiscoveredProvider` — the existing Save pipeline keeps the revision
fence, credential blanking and sanitize read-back. Three rules bought by the design review:
`contextWindow`/`maxTokens` are **always written explicitly** (pi's omitted defaults are
128000/16384, so a summary claiming "1M" without writing it is a lie); thinking levels are
catalog-driven read-only with an Advanced override (free multi-select produces illegal maps);
merge skips same-id entries and adopts an existing provider by baseUrl. GPT-5 defaults are baked
at draft creation so step-2 summaries cannot diverge from the final entry. Wizard prefill reads
`GET /api/models-config/catalog-defaults` (session class; the id-fallback table carries limits for
**new** models only — the `/api/models` repair path still never touches user windows).

**The wizard's 「无需鉴权」 checkbox writes pi's placeholder key, not an empty key.** pi has no
no-auth mode: `pi-ai`'s `getClientApiKey()` throws `No API key for provider` without a non-empty
`apiKey` (or an `authorization` header), and `authHeader` only controls Bearer shape, not whether
auth happens. The wizard's checkbox therefore writes the literal key `unused`
(`NO_AUTH_PLACEHOLDER_KEY` — pi's own convention) via `resolveWizardApiKey(apiKey, noAuth)`; local
endpoints (ollama / vllm) ignore the bearer token. Do not change it to an empty `apiKey`: the
contract test `lib/no-auth-key-contract.test.mjs` pins the installed pi accepting the placeholder
(it also pins keyless resolving to *no auth*, the gap the checkbox works around — if a future pi
allows truly empty keys, that case goes red first). The wizard hint says what is written
(「将写入占位 key「unused」…」) — keep the wording honest.

### Model runtime (`ModelRuntime`, introduced in pi 1.4 / 0.84; unchanged through 1.8)
`ModelRuntime` replaces `AuthStorage` / `ModelRegistry.create(authStorage)`:

- per-request: `const modelRuntime = await ModelRuntime.create()`; `getModels()` is sync,
  `getAvailable()` and `listCredentials()` are async
- model lookup: `getModel(provider, modelId)`; missing models can be retried after
  `refresh({ allowNetwork: false })`
- auth: `modelRuntime.login(provider, "oauth" | "api_key", { prompt, notify, signal })` persists the credential
  via the SDK credential store; `logout()` removes it. The web routes map `AuthPrompt` / `AuthEvent` to the
  existing SSE protocol (`prompt_request` / `select_request` / `auth` / `device_code` / `progress`).
- session startup resolves `enabledModels` with `resolveModelScopeWithDiagnostics()` and passes `scopedModels`
  to `createAgentSessionFromServices()`.
- `/api/models` keeps the local models.json filtering + thinking-level backfill; only the registry layer changed.
- `lib/session-reader.ts` derives `messages` and `entryIds` from the same SDK `buildContextEntries()` list, so
  `custom_message`, `branch_summary`, and compaction entries can never shift the mapping.

### Module size
Giant modules are split incrementally, one cohesive unit at a time, with the public
API unchanged — see `docs/component-split-plan.md` for what moved and what is next.
`hooks/useExtensionUi.ts` is the reference example (one `handleEvent()` entry point,
stable callbacks destructured so React dependency arrays stay honest).

### The shipped Next config is `.mjs` — never `.ts`
Next transpiles `next.config.ts` with SWC **at startup** (`next/dist/server/config.js` →
`build/next-config-ts/transpile-config.js` → `loadBindings()`), and on a prebuilt app that is the only
reason SWC is ever loaded. The native binding shipped with `next` 16.4.3
(`@next/swc-linux-x64-gnu`) requires **glibc ≥ 2.30** — `strings` on the `.node` shows it referencing
`GLIBC_2.28/2.29/2.30` — so `next start` on an older host failed to load it and fell back to
`@next/swc-wasm-nodejs`, which the next package does **not** publish (`files` has no `wasm/`): it was
downloaded from the registry on the first start. Hosts without registry access could not start at all,
and the rest paid ~30 MB plus a wall of `Attempted to load @next/swc-wasm-nodejs` /
`version 'GLIBC_2.29' not found` warnings for one config transpile. 0.8.155 only made that fallback
survivable; 0.8.203 removed it.

`next.config.mjs` is loaded by a plain `import()` on every host, so `next start` never touches SWC.
Do **not** rename it back — a `.ts` config re-introduces the glibc dependency wholesale.
`lib/next-config-version.test.mjs` fails if `next.config.ts` reappears or if `package.json` stops
shipping the `.mjs`, and it loads the real config through Next's own `loadConfig()` with SWC made
unloadable (a `-r` preload throws for `@next/swc*` / `build/swc`) — the same trick the CI boot step uses.
Never use `__dirname`, `__filename`, or `process.cwd()` in the config: a global install starts from an
arbitrary working directory, so `package.json` is located through `import.meta.url`. The test rejects
those globals outside comments.

### A truncated install must name what is missing
`npm install -g` that dies on a full disk/quota leaves a directory that **looks** installed: `bin/pi-web.js`
and `package.json` are there, `.next/server/*-manifest.json` are not. npm reports it only as
`npm warn tar TAR_ENTRY_ERROR Unknown system error -122`, and the number is unhelpful because libuv's
errno table (`uv.h`) has no `EDQUOT` entry — errno 122 on Linux *is* `EDQUOT` (disk quota exceeded).
All three startup entry points used to answer a truncated install with one sentence that names nothing
(`Build artifacts not found. Please report this issue.`), and `next start` on top of it produced a stack
that pointed at no file the user could act on.

`bin/install-integrity.cjs` is the single judge (`checkInstallIntegrity()` / `formatInstallIntegrityError()`,
pure — `exists` / `size` injected), and `assertInstallIntact()` in `bin/pi-web.js` calls it from
`startManagedServer` (foreground — where the user actually reads it), `runServerProcess` and
`runNextProcess` (a broken detached install lands in the log, and it exits **before** next is required).
Four things to keep:

- **The test is “exists *and* non-empty”.** `EDQUOT` leaves 0-byte files (create succeeds, the write does
  not), which is more hidden than a missing file — that is why `empty` is reported separately from `missing`.
- **`REQUIRED_BUILD_FILES` has exactly one definition.** `scripts/check-npm-pack.mjs` spreads the same
  list, so the release shape check and the runtime preflight cannot drift; `lib/install-integrity.test.mjs`
  fails if the `.next/…` paths are re-typed in `check-npm-pack.mjs`.
- **The message must not over-claim.** It says “最常见的原因是…”, names the install dir (several npm
  prefixes are normal, and the user needs to know *which* tree is broken) and prints copy-pasteable repair
  commands — never “磁盘坏了” or a guess at the actual errno of a *different* failure.
- **`bin/` is CommonJS**: `eslint.config.mjs` disables `no-require-imports` for `bin/**/*.js` **and**
  `bin/**/*.cjs`. A new `.cjs` there is shipped automatically (`files` carries the whole `bin`).

Runtime writes that hit the same quota are a different path:
`isQuotaExceededError()` / `formatFsError()` (bin/pi-web.js, with the `QUOTA_ERROR_MARKER` that stops
`printCommandError` from printing the hint twice) already cover `writeState` and `assertAgentDirWritable`.

### Wrapper lifetime ≠ transport lifetime
The idle timer (10 min), a project-trust change and `DELETE` destroy the `AgentSessionWrapper` while a browser SSE
stream stays open — the route's heartbeat belongs to the stream, not the wrapper. `destroy()` therefore fans
`session_detached` out to `this.listeners` **directly** (never into `replayEvents`: a future listener must not
replay a death that already happened) and clears both arrays; `app/api/agent/[id]/events/route.ts` treats it as
terminal and closes the stream, so the client reconnects and gets a fresh wrapper. Without this the next prompt
builds a *new* wrapper while the browser sits on a listener list nobody publishes to: the reply never streams and
only a reconcile surfaces it, with no error anywhere (`test:api` 27a).

`destroy()` also calls the SDK's own `inner.dispose?.()` (pi 1.4): it aborts retry / compaction / bash,
invalidates the extension runner and runs `cleanupSessionResources()`, whose only registrant today closes the
Codex WebSocket. Unsubscribing alone left that socket open for the life of the process. The call is
**try/catch'd** — `cleanupSessionResources()` raises an `AggregateError` when a closer fails, and an unguarded
throw would skip `notifyDetached()`, i.e. reproduce the exact bug above (`test:api` 15ad pins both halves).
Note this is safe in the `fork` branch: our fork never calls `inner.fork()` (it builds the new file through
`SessionManager`), so `this.inner` is still the **original** session.

### SSE frames: parsing vs handling are different failures
`lib/sse-reader.ts` reports a throwing `onEvent` through `onHandlerError` (throttled per session in
`hooks/useAgentStream.ts`); only `JSON.parse` may be swallowed as transport noise. One empty `catch` around both
used to hide handler bugs, and a dropped `message_end` / `bash_done` looks exactly like "the UI forgot the last
message".

### Agent event reducer
`handleAgentEvent` must stay a dispatcher. Pure event → state decisions live in
`lib/agent-event-model.ts` (`reduceAgentEvent` returns `{ patch, streamAction, effects }`);
side effects are data (`completion-sync`, `reload`, `clear-stream`, `delegate-*`,
`completed-message`) and the hook executes them. Keep the module free of value imports so
`npm test` can cover event sequences; inject helpers (e.g. tool progress) through the context.
Two invariants it encodes: a `message_update` arriving while the client thinks it is idle must
re-mark running (otherwise the reply tail is dropped), and a stale `message_end` after the run
finished must not re-open the spinner.

### Hook callbacks must be identity-stable
Any callback a hook returns that is listed in an effect dependency array must keep its identity.
`useAgentSession` lists `beginBash` (from `useBashLive`) in the session effect, so an inline
`onRunningChange` passed into the hook recreated it every render and the effect re-ran forever —
selecting a session from the sidebar fired 3600+ `get_tools`/`get_commands` requests in seconds
(0.8.141 regression, fixed in 0.8.142). Keep caller callbacks in a `useRef` inside the hook
(`hooks/useBashLive.ts` is the reference) and destructure the returned functions at the call site.

### Large sessions: render budget, tree projection, and streaming markdown
Four boundaries keep a 50 MB / 5000-entry session usable; they are easy to break:

- `MessageView` is `memo`'d with a **whitelist** comparator (`areMessageViewPropsEqual`). A new
  prop that affects rendering must be added there, or already-rendered messages keep stale
  content. Never compare callback identity (`onEditContent`, `forkFresh.onFork` are inline
  arrows); compare only “does this action exist”. `toolResults` is compared per `toolCallId`
  because the map is rebuilt on every reload.
- Streaming deltas are coalesced for 40 ms in `useAgentSession` before `dispatch`
  (`lib/stream-delta-batcher.ts`). Every non-`message_update` event and every non-delta stream
  action flushes the queue first (I1/I2), so `reload`/`clear-stream` never run on a half-applied
  batch. `lastStreamActivityAtRef` stays on the raw event, not on the flush — otherwise the 25 s
  stall watchdog misfires. Unmount drops the queue; only `message_end`/`agent_settled` flush.
- Message objects are reused across reloads by entry id (`lib/message-identity.ts`), otherwise
  every reload re-renders the whole history. `MessageList` rows must stay **unmemoized** and keep
  re-attaching their inline `ref`: `messageRefs.current[i]` relies on that on every render.
- `GET /api/sessions/[id]` returns a **projected** tree (roots + branch points + leaves, chains
  contracted into `compressedEntryIds` + `branchPreview`); `?treeView=full` serves the raw tree and
  `?infoOnly=1` metadata only. The LRU cache always stores the **unprojected** tree and never a
  projected one, and `tree[i].entry` must never be mutated (it is the same object as
  `cached.entries[i]`, which media/thinking lookups depend on). Render thresholds live in
  `lib/render-limits.ts` (100k markdown fuse, terminal 10 lines / 8k chars collapsed, 200k chunks).
- Streaming markdown (`lib/markdown-prefix.ts`) may freeze a prefix via Streamdown's
  `parseMarkdownIntoBlocks` while a reply is in flight. Reference definitions (including
  CommonMark “URL on the next line”) refuse to split. Seam safety is the last
  `UNSTABLE_TAIL_BLOCKS` left unfrozen — `isSafeFrozenPrefix` is only a fence/`$$` helper.
- Cold open of a `limit` window uses reverse JSONL skeleton + body read (`lib/session-tail.ts`);
  `scripts/bench-session-open.mjs` / `npm run bench:session-open` guards retained bytes.

### Automation foundation: two time inputs, and “who is running” includes us
Groundwork for the scheduled-task runner (`lib/automation-schedule.ts` / `-store.ts` / `session-create.ts` /
`run-settle.ts`). Four rules that are cheap now and expensive later:
- **`planCatchUp()` takes two time inputs, never one.** `anchorMs` is the grid anchor (`createdAt` / last schedule
  edit) and belongs to `nextSlotAfter()`; `nextRunAtMs` is the stored slot that should already have fired and is the
  only thing the lag may be measured against. Measuring the lag from `createdAt` makes **every task older than 24 h
  permanently `skipped`** (anchor never moves) — a daily task would silently stop on day two. Measuring it from
  `nextSlotAfter - interval` is dead code (that instant always sits within one interval of now). Both were written
  and both were wrong; `lib/automation-schedule.test.mjs` now pins the second-day case.
- **`startRpcSession()` outside a request is safe, but only through `lib/session-create.ts`.** Measured (C0):
  a `setTimeout` callback builds a session in 38 ms, materialises the header, and it shows up in
  `/api/sessions?cwd=`. `app/api/agent/new` and the runner share that one path — a copy of those steps in a
  runner would drift from the route's 400/404/409 contract.
- **A run settles on `prompt_done` / `prompt_error`, not `agent_settled`.** Measured: `agent_settled` arrives
  *after* `finishPromptRun()` so it carries **no `__runId`** (it only gets one if it lands mid-run), and
  **`abort` emits nothing at all** — so `waitForRunSettled()` must settle its own timeout and must only abort when
  the run still owns `activePromptRunId` (otherwise it aborts whoever took over).
- **`getRunningRpcSessionIds({ exclude })` exists because “is a human running?” was answered with “is anything
  running?”.** A scheduler that asks the bare version counts its own runs as human activity and caps itself at one.

### The automation runner: four things that only fail in production
`lib/automation-runner.ts` + `instrumentation.ts` (the scheduler's timer). Found by running it, not by reading it:
- **Startup recovery must use a stale window of `0`, not `2 × RUN_TIMEOUT`.** `recoverInterrupted()` runs once per
  process, so a 16-minute window means “crash → restart within 16 min” leaves the task `running` **for ever**:
  `selectDueTasks` skips it, no error code is written, and no later pass looks at it. Measured with `kill -9` and an
  immediate restart. `0` is safe *because* startup happens after the single-instance lock is taken — nothing of ours
  can be in flight.
- **Recovery has to schedule the retry behind the backoff, or it is a crash loop.** And `reconcileSchedules()` must
  leave any future `nextRunAt` inside `min(interval, 15 min)` alone: backoff values are deliberately **off-grid**,
  so a “must sit on the grid” check silently rewrites them on every restart (measured: recovery wrote `now + 30 s`,
  reconcile moved it to the next 5-minute slot).
- **`claimTask()` clears `lastErrorCode`.** Otherwise a freshly claimed run is `lastStatus: "running"` **and**
  `lastErrorCode: "interrupted"` at the same time, and every status word downstream reports last run's verdict as
  this run's.
- **The tick must never throw, and it must never `destroy()` the wrapper.** A throw inside `setInterval` is an
  `uncaughtException` (one bad task kills the server); `destroy()` fans `session_detached` out to SSE listeners and
  kicks the tab that is watching the task's session. The idle timer already collects it.

### `automation_create` is a capability tool, and `PRESET_FULL` must not learn its name
The model can *propose* a task (`lib/automation-tool-extension.ts`); it can never enable one. Three rules:
- **Created `paused`, always, with `tools: "read-only"`.** There is no `state` and no `tools` parameter, and the
  only paths to `active` are the `PATCH` route (human + cookie) and hand-editing the file. The tool result text
  says 「**暂停**，需人工启用」 on purpose: a tool result goes straight into the model's context, so an optimistic
  wording becomes a lie.
- **Never add its name to `PRESET_*`.** `getPresetFromToolEntries()` compares **exact sets**, so a new name in
  `PRESET_FULL` makes every *existing* session fail the match and fall through to the `default` branch — the
  user's tools silently narrow. Capability tools (`AUTOMATION_TOOL_NAMES`, and memory tools before them) are
  filtered out of the inference and merged into the active set by the client. `lib/tool-presets.test.mjs` pins
  both halves (inference-blind + merge-only-with-the-flag).
- **Registration is the gate, not the client.** `registerAnnoVibeAutomationToolExtension()` returns early when
  `ANNOVIBE_AUTOMATION_RUNNER === "0"`, so the tool does not exist at all. The client-side check is always true
  in a browser (`process.env` is not inlined for non-`NEXT_PUBLIC_` names) and is harmless only because
  `setActiveToolsByName()` ignores unknown names. `15ab` asserts the absence; a unit test with a fake `pi`
  asserts the presence — otherwise a factory that throws (swallowed by `bindExtensions`) or a typo'd tool name
  would look exactly like "the gate works".
- **The tool's read-modify-write must not `await` in the middle.** `isProjectCwdAllowed()` is awaited **before**
  `readAutomationStore()`, never between the read and the write: a write built on a stale snapshot silently
  swallows a runner `claim` (→ double run), a human's `PATCH {"state":"active"}` (→ "I enabled it, nothing
  happened"), or resurrects a deleted task. Same fence as `lib/models-config-write.ts` and
  `lib/automation-runner.ts`.

### Automation routes: three read-mostly endpoints, no create
`app/api/automations` (+ `/[id]`, `/[id]/run`) expose the task table; all three are `session` class
(`lib/api-auth.test.mjs` pins the classification, including `/[id]/run/extra` so nobody widens it to a prefix).
Two things to keep straight:
- **There is no `POST /api/automations`.** Creation is hand-written JSON / a CLI (v2 §8, F12); the model-callable
  creation tool is a later package. Adding one is a design change, not a missing route.
- **`GET /api/automations` returns `prompt`; `GET /api/workbench/status` never does.** The two endpoints have
  deliberately different minimisation contracts (plan-v2 F17) — the task list is the prompt's editor, the status
  strip is a glance. `scripts/api-smoke.mjs` asserts both halves (15x asserts prompt *present*, 15v asserts it
  *absent*), so "delete prompt from automations" fails a test rather than shipping.
`PATCH` accepts only `state` / `name` / `schedule` / `tools`; everything else is ignored, so there is still no way
to edit a `prompt` through HTTP. `state: "active"` re-schedules a stale `nextRunAt` (resume must not fire a catch-up).

### A task session is tagged by `createdBy`, not by its `⏱` name
`createSession({ createdBy: "automation" })` writes one session-meta record; the sidebar renders a clock icon from
`SessionInfo.createdBy` (`isAutomationSession()` in `lib/session-display.ts`). Two things to keep:
- **The name prefix alone is not a type.** `SessionItem` lets the user rename, so `⏱` survives exactly until the
  first rename. Keep the prefix anyway (the CLI's `pi --resume` list has no icons) — it is display, not data.
- **`sessionKind` stays `"chat"`.** A task session *is* a chat session; what differs is **who created it**, which is
  what `createdBy` means. Widening the kind set would have changed nothing the UI reads (nothing reads
  `sessionKind` at all) while making two closed sets drift.
- **The batch meta mapping is cached in-process and only an *in-app* write invalidates it.** `ui-fixture.sh` writes
  `session-meta/<id>.json` from outside, so it must force a rescan (`/api/sessions?cwd=…&force=1`);
  measured: without it the *list* endpoint reports `createdBy: null` while the *single-session* endpoint reports
  `"automation"` — green locally (meta present before the first list) and red in CI (fresh dir → start → fixture → smoke).

### The workbench status strip has its own rhythm (it does not join the session poll)

`components/WorkbenchStatusStrip.tsx` + `hooks/useWorkbenchStatus.ts` put one line of project state in the
sidebar. Three boundaries, each bought with a real regression:

- **It never joins the session list's refresh path.** 0.8.141/142's 3600-request storm came from a callback
  identity in an effect; the strip's data comes from its own endpoint (`GET /api/workbench/status`) with its own
  single-flight timer chain, and its `fetch` never lives in `SessionSidebar`.
- **It never subscribes to SSE.** `subagent_activity` / `subagent_child_status` are ~1/s transient events that
  deliberately skip the replay ring (`lib/subagent-streaming-guards.test.mjs` pins that). A permanent consumer
  would make a “light” channel expensive.
- **Nothing is lifted out of `useAgentSession`.** The runtime line reads `runningSessionIds`, which `SessionSidebar`
  already holds (`lib/running-session-feed.ts`); the context-percent field was **deleted** from the design rather
  than lifting the `get_state` snapshot from `ChatWindow` into `AppShell`. If a future field needs a cross-component
  state move, that is a separate refactor, not a status line.

Rhythm (`docs/plans/2026-11-10-workbench-status-design-v2.md` §5): one probe on mount, **then zero polling while
`automation === null`**; 30 s collapsed / 10 s expanded otherwise; paused while `document.hidden`; failure ⇒
`suspended` with two bounded revivals (a click, a cwd change). “Zero requests” is explicitly *not* the contract —
a probe is what tells you there is nothing to poll. The smoke assertion is therefore “after settling, no new
requests for 30 s”.
`warn` means “a human must act” (untrusted project / failed-or-overdue task / stale IM gateway). Unknown, not
configured and not-enabled are always `muted` — the 0.8.203 lesson (`enforce` reported as `enforced` while nothing
was registered) applies to every status word in this codebase.

### Browser smoke test
**The fixture is two directories, not one.** `UI_FIXTURE_DIR` (`/tmp/ui-test`) is the **agent dir**
(skills, `trust.json`, `automations.json`, `sessions/`); the fixture *projects* live in
`UI_FIXTURE_PROJECTS` (default `${UI_FIXTURE_DIR}-projects`). They must stay separate: the file API
refuses every path inside the agent dir (`isAgentDirTarget()`, §56), so a project under it would make
the workspace / file-index / file-tree assertions fail for the **wrong reason** — the assertions
would still be green text, testing something else. `scripts/api-smoke.mjs` follows the same shape
(`sandbox/agent` + `sandbox/cwd-*`), and `scripts/ui-fixture.sh --many` derives its own
`<root>-projects`. Both fixture scripts are idempotent but **not** stateless about trust: the trust
check clicks “Trust project”, so re-running `smoke:ui` against a stale fixture makes the banner
disappear (re-run `ui-fixture.sh`, which rewrites `trust.json`).

`npm run smoke:ui` (`scripts/ui-smoke.mjs`, Playwright + a production build) covers the composer
menu, the session tree, the models config, shell mode, the `/smoke` extension strip (a `PI_*_JSON:`
payload must render as a chip; a `belowEditor` widget must land below the composer) and the retry
banner (collapsed: no `{`; expanded: the payload), a deferred tool-result image (the media request must
carry `blockIndex` and the `<img>` must actually paint), plus two regression guards (request loop, `!cmd`).
Three of its checks cover the subagent control surface: `stop` shows `stopping` (never `stopped`), an
`available: false` capability snapshot renders **zero** control buttons, and the cost line prints
`parent … · children … · total …`. Another three cover the subagent **tree** (S12): a `workflow`
container renders its own row with no agent chip and no control buttons, its lanes carry
`data-subagent-depth` 1 under a container at 0, and a truncated layer prints `+N not shown` after its
last sibling. Two more cover the capability-ceiling hint: a `dry-run` snapshot must say「未强制」with
`data-tone="muted"`, and an `enforce` + `not-synced` snapshot must be `warn` and must **not** contain
「已强制」. Three cover the **slash menu**: its list sits in a capped `.slash-dropdown-scroll`
(desktop used to grow past the top of the window and mobile clipped, both without a scrollbar),
the keyboard walk highlights row 0 on ArrowDown / the last row on End **and scrolls it into view**
while Escape never inserts, and Enter on the highlighted row inserts the command. Two more cover the
**widget bridge**: a fixture transcript widget that calls `__widgetSendMessage` on load must fill the
composer and leave **zero** `type:"prompt"` POSTs (see "The widget bridge fills the composer" above).
Two cover the **model wizard batch test** (Qoder-borrowing P2): step 3 renders per-model pass/fail
badges (a local SSE stub answers one model with a valid completion and another with 404, since the
fixture's `example.invalid` can only ever fail), and removing a failed row in the result step excludes
it from the imported `models[]`. The wizard had **zero** browser coverage before this batch.
Fifteen cover the **context ring** (`docs/reviews/2026-12-01-ui-review-and-context-ring.md` §7): the
trigger sits right of the model seat with an SVG progress circle; hover opens a preview and click pins
it against hover-leave (the R9 race); **re-entering the trigger inside the 400 ms close grace keeps the
preview open** (the third hover path — an early `return` while `open` left the armed close timer to fire
with the pointer on the trigger, and `mouseenter` never fires again); the panel opens UPWARD and carries
推理强度 (single entry — the model menu root must NOT list it) and 压缩上下文; **the thinking availability
hint renders** (`data-thinking-availability-hint="unsupported"` for the non-reasoning fixture models —
without it the panel offers seven levels for a model that declared none and pi clamps them silently);
compact is enabled while idle; the `off` thinking chip selects; Esc closes; mobile renders the ring and
its overflow menu lists no Thinking card. Two more pin the panel **following its trigger** while open:
the composer growing (multi-line input) and a viewport resize must both keep the panel directly above
the ring. The composer case is the one a `ResizeObserver` on the trigger cannot see — the trigger's own
28px box never changes size, only position — which is why the ring re-measures per frame while open.
Note the arithmetic at the end of the script is a comment only —
`expectedChecks` (115 / 118 with `--many`) is the enforced number.
Those `/smoke` checks exist because 0.8.173–0.176 shipped two defects — a `belowEditor` widget stuck
above the composer and a umask-masked file mode — that no unit test or DOM-text assertion could see;
only a rendered page did. Run it before/after touching `ChatInput`, `SessionSidebar`, `ModelsConfig` or the
streaming hooks; dev-server hydration is unreliable in headless Chromium, so always test the
production build. `/smoke` and `/api/smoke/*` are gated behind `ANNOVIBE_ENABLE_SMOKE=1`
(404 otherwise), so start the smoke server with it set — locally and in CI. CI runs it on every
PR and main push (`.github/workflows/release-preflight.yml`, `build-and-smoke` job), together
with `npm run lint`. Fork, in-session branch and deferred media are pinned at the API layer
(`test:api` 23a–23c: `deferMedia=1` keeps the block index and `/media` returns the stripped payload);
the browser version of fork/branch landed on 2026-11-01, and the remaining project-trust banner /
deferred-media browser assertions are tracked in `docs/tech-debt.md` §3.

The CI audit gate is `node scripts/audit-prod.mjs`, not a bare `npm audit --audit-level=low`.
It keeps "any production advisory fails" as the default and exempts individual advisory IDs
only when the dependency is transitive and **no acceptable fix exists** — npm reporting a "fix"
is not enough to disqualify an exemption: a fix that **downgrades the exact-pinned SDK** is not a
fix (it violates the three-package pin, `lib/sdk-pin.test.mjs`). Every exemption carries a reason
and an explicit re-review trigger (e.g. "when pi-coding-agent ships minimatch >= 11.0.1");
lower the list by upgrading, never by relaxing the gate.

**The list is empty (2026-12-04).** Both historical entries were deleted by an upgrade, never by
renewal: `GHSA-G3HV-75WG-M249` (minimatch) by the pi SDK 1.7.0 upgrade, and `GHSA-GHV9-86VM-4V8M`
+ `GHSA-M6QR-M48X-3XHH` (cross-spawn, both Windows-only injection paths) by the 1.8.0 upgrade,
which pins cross-spawn 7.1.2. `lib/sdk-pin.test.mjs` pins **all three ids** from coming back, and
reads the cross-spawn version off **disk** — the SDK's `package.json` declares its choice, not the
resolution, so a declaration-only check stays green for ever.

**An `overrides` entry is not a fix for a shipped CLI.** `overrides` apply to the *root* project
only; a user running `npm i -g @seqyuan/annovibe` gets whatever the SDK pins. Adding
`cross-spawn: 7.1.2` to our `overrides` would have turned this gate green while every installed
tree kept 7.0.6 — the exact "the ledger says green" failure this section exists to prevent. The
fix had to move the dependency graph itself, i.e. upgrade the SDK.

**`overrides` we do keep** are same-major patches pinned by the SDK (`minimatch` 11.0.9 → 11.0.10),
and `lib/sdk-pin.test.mjs` fails if any override lands **below** an SDK exact pin (the stale
`undici: 8.12.3` did exactly that after the SDK moved to 8.12.4, and nothing was checking).
The gate matches on the advisory **id alone** — it does not re-check `fixAvailable`, so an entry
whose trigger has already fired keeps passing silently; the ALLOWED line therefore prints npm's
current `fixAvailable` next to the reason, which is what makes a stale exemption visible.
**2026-12-02: the gate went red again and stayed red until someone ran it.** Four new advisories
landed (`ws` 8.0.0–8.22.2, three `minimatch` ones at 11.0.7 and below) while every hand-written
doc still claimed “1 allowlisted / 0 blocking”. The resolution is the rule to reuse: fix what has
a real fix (`ws` was a **direct** dependency → `^8.23.1`), and use a **same-major** `overrides`
entry when the dependency is exact-pinned by the SDK (`minimatch` 11.0.3 → 11.0.10, a patch, no
SDK downgrade, no cross-major glob change). `lib/sdk-pin.test.mjs` now also pins *that*:
an override may not be lower than the SDK's exact pin (the stale `undici: 8.12.3` did exactly
that after the SDK moved to 8.12.4, and nothing was checking). Details in `docs/tech-debt.md` §55.
The full-tree audit blind spot (bundled devDependencies such as mermaid/DOMPurify ship inside
`.next`) is tracked in `docs/tech-debt.md` §4.

`npm run smoke:pack` (`scripts/pack-install-smoke.mjs`) is the only gate that runs the
**installed** package: `npm pack` → real `npm install` into a throwaway prefix → boot →
four checks (our own `/api/auth/status` payload, an HTML `/`, no SWC fallback, the security
headers). Every other gate runs from the repo tree, where a `files` omission is invisible.
Boot it with `__server` (the foreground supervisor) — the bare command backgrounds itself
and exits 0. Teardown kills the **process group**: see `docs/tech-debt.md` §47.

`npm run test:api` (`scripts/api-smoke.mjs`) covers the credential matrix end to end: it starts a
production server on a throwaway `PI_CODING_AGENT_DIR`, then asserts 401/403/200 for cookies,
gateway bearer, internal token, `Host`/`X-Forwarded-For` spoofing, cross-site origins, the skills
write boundary, the fork / in-session-branch contracts, file-tree symlink escape, and the
password-disabled workflow. It needs a fresh `npm run build`.

**Audit blind spot**: the published package ships `.next` (`package.json` → `files`), so
`devDependencies` that a client component imports (currently `mermaid`, and `dompurify` through it)
end up in the shipped bundle while `npm audit --omit=dev` — our gate — cannot see them. Keep the
quarterly manual `npm audit --include=dev` review per `docs/tech-debt.md` ("bundled devDependencies");
do not "fix" it by bumping mermaid a major version. The `minimatch` `overrides` entry is
different in kind and is allowed: it is a **same-major patch** (11.0.3 → 11.0.10) that closes three
advisories without changing the glob semantics the SDK relies on (verified with the full suite and
a direct `minimatch`/`Minimatch` API check). Crossing a major with an override is what this
paragraph keeps forbidding — `lib/sdk-pin.test.mjs` fails if an override lands **below** an SDK
exact pin.

### API error responses
Never return `String(error)`. Route handlers use `apiErrorResponse(error, { context })`
(`lib/api-error.ts`): the real message goes to the server log, the client gets a
status-specific generic message plus an optional `code`. Pass `expose: true` only for
domain errors the user must see (kernel/npm/provider failures, IM reply text); set
`ANNOVIBE_VERBOSE_ERRORS=1` to add a `detail` field while debugging.
`lib/api-error-message.ts` holds the (unit-tested) message policy and has no imports.

**The model-test route classifies its failures** (`lib/model-test-error.ts`, Qoder-borrowing P1):
`/api/models-config/test` answers `{ ok:false, error, code, actionHint? }` from a closed
11-code table (pre-status quota/protocol/no-credentials → status map → message fallback →
unknown); the raw payload is **never** echoed (undici header errors can carry credentials).
`loadError` goes through `classifyModelTestLoadError()` — schema errors must not reach the
probe classifier (`Invalid models.json schema: …apiKey…` would read as `auth`), and a pure
transient `Availability refresh:` tail is `endpoint-unreachable`, not `config-invalid`
(reuses `models-config-diagnostic`'s marker split). Do not reintroduce a single fixed
failure sentence; 15at ×2 pins the wiring (negative-controlled).

### Member-based write boundaries
Not every write target can be expressed as a root (`PATCH /api/skills` must reach
`~/.pi/agent/skills`, package skills, `.agents/skills`, and settings paths). For those,
validate **membership in a server-produced set**, not a path prefix:
`lib/skills-path-guard.ts` compares realpaths against the skills the loader returned for
the same cwd. A bare `existsSync()` is never an authorization check.

### File access boundary
`/api/files`, `/api/file-tree/*`, `/api/file-watch`, and `/api/images/upload` authorize through `lib/file-access.ts`; never add a route-local `startsWith` check. Roots = session cwds + project registry + `~/pi-cwd-*` + explicit `allowFileRoot()`. Existing paths use `isExistingFilePathAllowed()` (realpath, symlink-safe); new paths use `isNewFilePathAllowed()` (lexical target + realpath of nearest existing ancestor).
`upsertProject()` and `POST /api/agent/new` call `allowFileRoot()` so a newly selected project is browsable immediately.
The project picker is the one intentional exception: `GET`/`POST /api/projects/browse` and `POST /api/projects {create:true}` are `session`-class and bypass the roots by design (an allow-list could never admit a brand-new location). That contract is pinned by `scripts/api-smoke.mjs`.

**The agent dir is never a workspace** (`isAgentDirTarget()` in `lib/file-access.ts`, `isPathWithinAgentDir()` in
`lib/path-security.ts`). A root is not enough of a boundary here: the picker can make `$HOME` — or any
ancestor — a root, and `~/.pi/agent` holds `auth.json` (provider keys / OAuth tokens), `web-auth.json`
(the bcrypt hash + TOTP secret) and `models.json`. So every access helper returns false inside it
(`isFilePathAllowed` / `isExistingFilePathAllowed` / `isNewFilePathAllowed` / `isFileEntryAllowed`),
`canonicalizeAuthorizedWritePath()` throws, `isProjectCwdAllowed()` says no, `allowFileRoot()` ignores
it, and `POST /api/projects` answers **403** instead of creating a project whose every child path would
be denied. The check resolves through `realpath` (a symlink inside a root cannot reach it) and also
denies the tilde-expanded form of `PI_CODING_AGENT_DIR`. `/api/file-index` filters the same subtree
so the `@` menu does not list what `/api/files` refuses. `lib/file-access.test.mjs` pins all four
shapes with a positive control (a sibling workspace stays readable).
`/api/file-tree/delete|reveal|rename` are **entry** operations: they authorize with `isFileEntryAllowed()` and act through `lib/file-tree-entry-ops.ts` (`lstat` + `unlink`/`renameSync`) so the last segment is never resolved — resolving it would turn “remove/rename this link” into “remove/rename the link target”. Rename additionally refuses any occupied destination (`lstat` conflict check) instead of overwriting it. **Authorization runs before the existence probe** in all three (and in `PATCH /api/skills`): `isFileEntryAllowed()` answers for a missing path too, so a path outside the roots is 403 whether or not it exists. Probing first made 403-vs-404 an existence oracle, which is exactly what the rename route's comment already forbade.
`file-tree/write|mkdir` first normalize with `canonicalizeAuthorizedWritePath()` (a symlinked project root otherwise fails with `ELOOP`) and then enter `mkdirNoFollow`’s strict no-follow walk.
Security-relevant realpath calls go through `realpathForSecurity()` (`lib/realpath.ts`), which uses `fs.realpathSync.native`. The plain `fs.realpathSync` folds `..` **lexically** before following a symlink (`root/link/../x` with `link -> outside` reports `root/x`), while `open`/`lstat`/`unlink` follow the kernel and hit `outside/x` — using it for authorization lets a delete/rename escape the roots.

### Host / Origin security
`proxy.ts` validates Host/Origin before authentication (`lib/request-security.ts`). The two gates have
**different strengths** (ADR-0005) — do not merge them into one boolean again:

- **Origin** — browser requests carrying `Origin` / `Sec-Fetch-Site` must be same-origin; non-browser
  clients without those headers still work. Never relaxed: it is the CSRF gate for the bearer/internal
  sidecar channels.
- **Host allow-list** — the *only* anti-DNS-rebinding gate, so it is enforced **only when nothing else
  stops an anonymous caller**: no password (`web-auth.json` missing / `enabled: false`), an unreadable
  config, or an explicit allow-list. With a password set, a custom domain works with zero configuration
  (the request is stopped by 401, and the residual surface is the `public` class + the rate-limited login),
  and the first unlisted `Host` per process is logged once. `hasExplicitHostAllowList()` — `-H host`,
  `ANNOVIBE_ALLOWED_HOSTS`, `ANNOVIBE_HOSTNAME` — always re-tightens it, so a deliberate setup is never
  loosened. The list reads **only** the `Host` header (a spoofed `X-Forwarded-Host` must not admit a
  request) and allows loopback names and IP literals. Bind addresses, IP literals and loopback names
  never count as an explicit allow-list (the gate admits them unconditionally, so counting them would
  only re-tighten the default). `bin/pi-web.js` injects `ANNOVIBE_HOSTNAME` for the bound host — that is
  a bind address, so a proxy-fronted custom domain never needed it.

`X-Forwarded-Host` / `X-Forwarded-Proto` **always** feed the derived origin (`getRequestOrigin()`), with no
flag. That is not a trust decision: the value is only compared against the browser-supplied `Origin`, and a
client able to forge it could omit `Origin` / `Sec-Fetch-Site` and skip the comparison altogether (a browser
cannot forge either without a CORS preflight this API never answers). Consequence: TLS terminated at a proxy
works out of the box. `ANNOVIBE_TRUST_PROXY_HEADERS` now gates **only** `X-Forwarded-For` — TOTP trusted IPs
(`isProxyHeaderTrusted()` in `lib/auth.ts`) and login rate limiting (`trustProxyHeaders()` in
`lib/auth-rate-limit.ts`) — because a forged client IP would actually buy something there. Cookie `Secure` is
a third, independent switch (`app/api/auth/login/route.ts`, below).

### Security headers are CSP-lite on purpose
`next.config.mjs` sets nosniff, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`,
a `Permissions-Policy` that disables camera/microphone/geolocation, and only `base-uri` / `object-src` /
`frame-ancestors` / `form-action` for CSP. Do **not** add `default-src` or `script-src`:
widgets are `srcdoc` iframes that inherit the parent CSP, their own meta CSP needs inline
scripts plus four CDNs, and Next injects an inline theme bootstrap. `npm run smoke:ui` now
renders `/smoke` and asserts the widget iframe still works, so a wrong header fails CI.
The login cookie gets `Secure` only when `ANNOVIBE_HTTPS=1` or `x-forwarded-proto: https`
(read without the `ANNOVIBE_TRUST_PROXY_HEADERS` gate — see “Host / Origin security”);
the documented LAN/HTTP workflow would break otherwise.

### API credentials (browsers vs sidecars)
`lib/api-auth.ts` is the **only** place that decides which credential a path needs:
`classifyApiPath()` returns `public` / `internal` / `gateway` / `memory` / `session`, and
`proxy.ts` is a thin switch over it. Never derive trust from `Host`, the request URL
hostname, or `X-Forwarded-For` — all three are client-controlled. That mistake let a
remote client send `Host: localhost`, read the IM gateway token and run the agent
(see ADR-0004).
- `gateway` paths (`/api/im/turn|cancel|projects`, exact matches) only prove that a
  `Bearer` header exists; each route must call `verifyGatewayToken()` itself.
- The gateway token is the shared secret in `~/.pi/agent/im/gateway.json` (0600),
  read per request by both sides. There is no HTTP bootstrap endpoint; rotation needs
  no restart. The gateway must resolve the agent dir with `PI_CODING_AGENT_DIR`.
- Only one gateway may run (`im/gateway.lock` + liveness check). Shutdown keeps the
  token and writes `pid: 0` / `stoppedAt` — clearing the secret on exit takes IM down.
- `/api/internal/*` requires `ANNOVIBE_INTERNAL_TOKEN`; the supervisor injects it.
- Session-cookie tokens carry an issued-at timestamp and expire after 30 days
  server-side; `lib/auth-token.ts` has no default fallback secret.
- **Adding or reclassifying a path is a security change**: the same commit must carry the
  matching assertions in `lib/api-auth.test.mjs` and `scripts/api-smoke.mjs`. Accepted risks
  that look like bugs (the project picker intentionally bypasses the roots, password-disabled
  LAN mode, discovery allowing private networks) must not be "fixed" by widening a class.

### Project trust
Opening a session must not execute `.pi/extensions`, project settings extension entries, or `.agents/skills` from the cwd. `startRpcSession()` passes `projectTrustReloadOptions()` so those stay dormant until `ProjectTrustStore` says the project is trusted (shared with the `pi` CLI). `/api/project-trust` + `ProjectTrustBanner` expose the decision; after trusting, idle wrappers for that cwd are destroyed so the next start reloads resources. Busy wrappers pick it up on their next start.

### Model visibility (`enabledModels`) has one write path and no exclusion syntax

`lib/model-visibility.ts` (pure, 11 unit tests) + `GET/PUT /api/models/visibility` +
`components/ModelVisibilityDialog.tsx` (opened from the composer model menu 「模型可见性…」).

- **`enabledModels` only says what is allowed**: there is no exclusion syntax. Any toggle materializes
the currently-visible set into explicit `provider/id` patterns (keeping `:level` pins as
`provider/id:level`) — see the module header. A consequence the UI must keep saying out loud:
**after the first toggle, newly added models are hidden until re-enabled**. Do not "fix" this by
writing fuzzy patterns.
- **At least one visible model**: `applyVisibilityToggle()` refuses `last-visible`; the server
answers 422 `MODEL_VISIBILITY_LAST` (defense in depth — the dialog also disables the last checkbox).
- **Write target is settings.json, not models.json**: `SettingsManager.setEnabledModels()` +
`flush()` + `drainErrors()` reads/writes only the `enabledModels` field (merge-write through the SDK's
lock) — then `invalidateModelsCache()`, or the toggle looks like it did nothing for up to 60s.
`test:api` 15au pins the invalidation (PUT then `GET /api/models`).
- **Project-level `.pi/settings.json` `enabledModels` overrides global** (merge semantics). The read
side reflects it (`patterns` is the merged value); the write side refuses with 409
`MODEL_VISIBILITY_PROJECT_OVERRIDE` instead of silently writing a global value that has no effect.
- The visibility route reads fresh (no 60s cache): hand-editing globs in settings.json shows up in
the switch state immediately (15au covers `alpha/*`).
- `loadModels(cwd, { includeVisibility: true })` lives in `lib/models-load.ts` (extracted from the
`/api/models` route so both share one model list — no drift); `/api/models` itself does not pass the
flag and its response shape is unchanged.

### Model scope and provider listing
- `/api/models` is cached for 60s (`lib/models-cache.ts`); any config/auth mutation must call `invalidateModelsCache()`.
- Snapshots carrying `modelError` are **not** cached: a transient catalog failure must not be frozen for a
  minute, and the composer banner's retry has to actually re-run the loader (`GET /api/models?refresh=1`
  invalidates first). `MODEL_CATALOG_UNAVAILABLE` (compat fallback) and `MODEL_CATALOG_EMPTY` (total failure)
  are different messages; the total-failure response must not include `modelList`, or the client clears a good list.
  `ModelsCatalogFailure` / `ModelsPayload` in `lib/models-cache.ts` is that shape in the type system.
- **An invalid `models.json` does not throw.** `ModelConfig.load()` drops the *whole* file on a schema
  violation and `getAvailable()` returns an empty list normally, so "only a throw is a failure" left the
  composer's model menu empty with no reason at all (§50). `loadModels()` therefore reads
  `modelRuntime.getError()` and runs it through `classifyModelsRuntimeError()`
  (`lib/models-config-diagnostic.ts`, pure): file-level (`Failed to load/parse models.json:`,
  `Invalid models.json schema:`) / provider-composition (`Provider "…":`) / **transient**
  `Availability refresh:` (cut off first — it is appended last and its own text may contain a
  `Provider "x"` line). Unknown non-availability text fails **closed** with a generic message.
  Do **not** replace this with `validateModelsConfigFields()`: those rules are deliberately not
  equivalent to pi's schema, so they would both reject files pi loads and pass files pi refuses.
  Pinned by `lib/models-config-diagnostic.test.mjs` (including a contract test on the installed SDK's
  four prefixes) **and** `test:api` 15ag — dropping the one `getError()` call keeps all 1449 unit tests
  green while the route ships `modelList: []` with no explanation (measured).
- Thinking levels live in `lib/thinking-levels.ts` (pinned to pi's `THINKING_LEVEL_OPTIONS` by a test that
  parses the SDK's `defaults.js`). Never hard-code a level array elsewhere — a missing `max` here means the UI
  can never select it.
- `enabledModels` supports globs, fuzzy matching, and `:thinkingLevel` pins via `lib/model-scope.ts`. Unmatched patterns fall back to all models and return `modelScopeWarnings`.
- `POST /api/agent/[id] set_model` failures are domain errors (`lib/model-selection-error.ts`): 422 + `code`
  (`MODEL_NOT_FOUND` / `NO_MODEL_CREDENTIALS`) with `expose: true`. The message is built from a closed template
  (provider/modelId only) — never forward the SDK's raw error to the browser.
- `GET /api/models?cwd=` scopes settings to a session's project (`SettingsManager.create(cwd, agentDir, {
  projectTrusted })`) and keys the cache by `agentDir + "\0" + cwd`; the cwd must pass
  `isProjectCwdAllowed()` (400 otherwise). Without `?cwd=` the route keeps using `process.cwd()` for old callers.
- `models.json` credentials are **write-only**: `GET /api/models-config` redacts `apiKey` and every `headers`
  value (provider / `models[]` / `modelOverrides`) to `""` and returns `apiKeyConfigured` / `headersConfigured`
  booleans; `PUT` restores the on-disk value for empty fields and drops the UI-only keys (`apiKeyFrom`,
  `apiKeyConfigured`, `headersConfigured`, `configError`) before writing. Renames carry `apiKeyFrom` so the key
  follows the new provider name. `test` / `discover` read the real key server-side — never accept it from the browser.
- Switching models appends one `custom_message` (`customType: "model-selection"`) when provider/model really
  changes and the session already has message history; `triggerTurn: false`. `custom_message` is context-visible,
  so it counts in `entryIds` like any other entry.
- Provider lists are capability-driven (`lib/provider-listing.ts` + `provider-listing-runtime.ts`), never id-hardcoded. Anthropic is dual-auth and must appear in both lists; a stored OAuth credential must not be reported as an API-key configuration.

### System prompt composition
Annovibe composes its own system prompt (SOUL/HARNESS/MEMORY + pi's prompt + widget/plot/kernel
sections). Compose it **per turn** inside `before_agent_start` from pi's freshly rendered
prompt (`lib/system-prompt-extension.ts`); never mutate an SDK-owned prompt field and never
cache the startup prompt. Two traps:
- pi fills `systemPromptOptions.selectedTools` from the live loadout *after* handlers run, so
  align it from `getActiveToolNames()` before rendering, otherwise `set_tools` leaves the tool
  section stale and the model emits native tool-call markup as plain text.
- creating the session with a narrow `tools` allowlist also narrows the prompt tool snippets
  permanently; create with the default set and narrow via `setActiveToolsByName()`.

### Generative UI has no switch
`<widget-capability>` + per-message `<widget-guidelines>` go into **every** composed prompt, and chat
transcripts always preview SVG/HTML visual code blocks as widgets (0.8.204 removed the toggle, the
Settings → Generative UI tab and the `generativeUI` setting). Do not reintroduce a "turn the widgets off"
path quietly: `normalizeSettings()` drops a legacy `generativeUI: false` from `annovibe-settings.json`
instead of honoring it, `lib/widget-prompt.ts` no longer has a `stripWidgetPromptBlocks()`, and the
`renderVisualCodeBlocks` prop that survives in `MarkdownRenderer` is **plumbing, not a setting** — the chat
leaf (`TextBlockMarkdown`) passes it unconditionally, the file viewer deliberately never does (a `.svg`
file tab must show source, not a live widget).

### The widget bridge fills the composer — it never sends
A transcript widget is model-authored code running in a `sandbox="allow-scripts"` srcdoc iframe, so its
origin is **opaque** (`e.origin === "null"`): an origin check cannot tell it apart from a trusted frame,
and a nonce inside the iframe is readable by the very code it would authenticate. The only real boundary
is what the host does with each message, so `components/WidgetRenderer.tsx` checks
`e.source === iframeRef.current.contentWindow` (identity, not origin) and routes every payload through
`lib/widget-message-policy.ts`:

- `widget:sendMessage` → `widgetSendText()` (string, trimmed, non-empty, ≤500 chars) →
  `ChatInput.insertText()`. **It fills the composer and stops there.** Do not restore an auto-send path,
  a "trusted widget" flag, or a confirm-then-send shortcut: the user pressing Send is the authorization.
  The model-visible wording in `lib/widget-guidelines.ts` / `lib/widget-prompt.ts` says so too.
- `widget:link` → `resolveWidgetLink(href, window.location.href)`: **only `http:` / `https:`**, everything
  else (`javascript:`, `data:`, `blob:`, `file:`, …) is dropped. Relative hrefs resolve against the page.
- `widget:publish` → `widgetPublishPayload()`: topic ≤200 chars, `JSON.stringify(data)` ≤64 KiB, cyclic or
  BigInt payloads refused. The payload is broadcast to every other widget on the page.

`npm test` covers the policy (`lib/widget-message-policy.test.mjs`); two `npm run smoke:ui` checks cover
the wiring against a fixture widget that calls `__widgetSendMessage` **on load** — the composer must be
filled and **zero** `type:"prompt"` POSTs may leave the page. The iframe-rendered half of that check is
the negative control: without it the assertion also passes when the widget never ran.

### The context ring is the one pressure surface — thinking lives inside it
`components/ContextRing.tsx` sits in the composer **right of the model seat** (the old thinking
seat's spot); its panel (`components/ContextBreakdown.tsx`) carries context occupancy, thinking
level, the read-only context budget, session consumption and the compaction action. Design record:
`docs/reviews/2026-12-01-ui-review-and-context-ring.md` (§7 is the placement ruling). Invariants:
- **`TopBarSessionStats` is deleted — do not resurrect a top-bar stats strip.** One pressure surface;
  the data goes `ChatWindow → ChatInput` as plain props (no AppShell lift channel).
- **Thinking has ONE entry point** (the ring panel). Do not re-add the effort pane to
  `ComposerModelMenu` or a Thinking card to `ComposerOverflowMenu` — two entries means two state surfaces.
  The panel must keep `describeThinkingAvailability()`'s grey line (`lib/thinking-hints.ts`,
  `data-thinking-availability-hint`): `composerLevelsFor(null)` returns **all seven** levels for a model
  that never declared any, so without the hint the UI offers `high` and pi clamps it silently. Moving
  thinking here orphaned that module once already — it has exactly one consumer again, keep it that way.
- **The ring trigger is never disabled while streaming** (the panel shows live usage); only the
  controls inside are idle-gated (`set_thinking_level` / `compact` are `IDLE_GATED_COMMANDS`).
  This is the opposite of the model seat, which disables wholesale — do not copy that.
- **`percent === null` renders no fill + "—"**, never a 0% arc (a reported zero is a real zero;
  an unreported budget is not). The trigger still renders in a brand-new session, because
  thinking must stay reachable before pi reports usage. Thresholds are annovibe's **70/90**
  (strictly greater), one source: `lib/context-ring.ts` (unit-tested; NOT ennote's 85/95).
- **Hover = preview, click = pinned** (R9): hover opens after 300ms and closes 400ms after the
  pointer leaves (entering the panel cancels); a click promotes to pinned, which survives
  hover-leave. One open flag + `pinned` — a single-state version closes a just-clicked panel.
  **Re-entering the trigger inside the grace must also cancel the close** — an early `return` on
  `open` left the timer armed, it fired with the pointer sitting on the trigger, and `mouseenter`
  does not fire again (so the panel could only be reopened by leaving and re-entering). Pinned by a
  source guard in `lib/context-ring.test.mjs` **and** a `smoke:ui` check; both were negative-controlled
  (reverting the one line turns exactly those two red).
- The panel opens **upward** (composer is at the viewport bottom); mobile uses the composer's
  bottom-sheet styles. Compaction error/info display lives HERE, not on the `/` slash trigger.
- **The anchor is re-measured every frame while the panel is open**, not once at open time.
  A `ResizeObserver` cannot replace this: it observes **size**, and the trigger's own 28px box never
  changes size when the composer grows — only its position moves. `viewportHeight` is measured in the
  same pass and travels inside `anchor`, because `bottom = vh - top + 6` derived from two different
  moments tilts the panel. The smoke assertion is the **6px gap**, not "panel is above the trigger":
  a stale anchor drifts 45–66px away and is still "above" (measured — the first version of that check
  passed with the fix reverted).

### The context breakdown has five measured sections and one subtraction
`lib/prompt-sections.ts` + `get_state.systemPromptSections`. pi reports no per-section token accounting,
but Annovibe **composes the prompt itself**, so the character counts are exact at compose time
(`buildFinalBaseSystemPrompt` returns `{ prompt, sections }`; `composePrompt` adds `runtime` and writes
`promptBox.sections` **per turn**, never a startup snapshot). Rules:
- **Characters exact ≠ tokens exact.** Every token figure is `chars/4` and keeps the 估算 badge; the
  exact char count rides in `segment.chars` (shown on hover). The panel footnote changes wording with
  the path — do not let one "粗估" sentence disown the half that is measured.
- The last row is **消息与其他**, not 对话: it is `used − system`, so it also carries tool schemas,
  images and anything else unattributed. Calling it "conversation" would be a claim it cannot back.
- The skills split matches pi's `<skills>` wrapper, which its own section loop emits
  (`buildSystemPromptSections`). **Absent marker ⇒ 0, never a guess**, and a contract test against the
  installed SDK notices an upstream rename instead of silently reporting "no skills" for ever.
- `sections: null` (old server) falls back to the 2-segment estimate; **all-zero is a different thing**
  (a measured empty prompt). `parsePromptSectionChars` is the closed-set wire projection.
- **The wiring is proven by `test:api` 15ah/15ai, not by the unit tests.** Deleting the single
  `promptBox.sections = sections;` line leaves all 1472 unit tests green while both probes go red
  (measured). 15ai asserts exact accounting: the four buckets sum to the length of the prompt they describe.

### Prompt admission and queue visibility
`send("prompt")` may return only after pi's synchronous validation + extension preflight accept the submission
(`preflightResult`). Returning earlier made a rejected prompt look accepted, so the UI dropped the optimistic
message. The prompt promise still runs in the background: `prompt_done` / `prompt_error` are emitted from its
settlement, and `finishPromptRun()` is idempotent.
`get_state` exposes `pendingMessageCount` and `queuedMessages` (steering + follow-up); `clear_queue` clears both.
The UI shows the queued count in `StreamingStatusBar` with a Clear action. Do not hardcode `pendingMessageCount: 0`.

**The admission window is fenced, not just the run after it.** Reserving `activePromptRunId` happens
*before* `await navigateTree()` / `await applyModelSelection()`. Stop (`abort` sets `abortedPromptRunId`
and calls `inner.abort()`, a no-op while no prompt is running) or a `destroy()` can land inside that
window; the reservation alone does not notice, so `inner.prompt()` would still start a run the user
cancelled on a wrapper that may already be gone. `assertPromptStillAdmitted()` re-checks after **every**
await and once more immediately before `inner.prompt()`, using the pure verdict table in
`lib/prompt-admission.ts` (`proceed` / `aborted` / `superseded` / `destroyed`; death wins over abort,
abort wins over a released reservation). `aborted` and `destroyed` are **silent** — no `prompt_error`
event, because pressing Stop is not a failure; `superseded` stays loud. The route answers **422**
(`PROMPT_ADMISSION_CANCELLED`), deliberately **not 409**: the client reads 409 as "another tab owns the
run" and would attach to a run that does not exist. Add the re-check to any new await in that block.
`resetIdleTimer()` returns early once `_alive` is false, so a run settling after `destroy()` cannot
re-arm the ten-minute timer chain.
Pinned by `lib/prompt-admission.test.mjs` and `test:api` 15ac (two checks): the `/api/smoke/prompt-admission`
probe holds the navigation await open, cancels inside it, and asserts both that the send rejected **and**
that `inner.prompt()` was never called — a rejected send that still started the run is the same bug.

### Composer drafts
`lib/draft-store.ts` keeps text-only drafts keyed by `sessionHistoryKey`. ChatWindow is keyed by session, so
ChatInput unmounts on every switch; without the draft store the text would be lost. Attachments are deliberately
not persisted — `useAgentSession` restores them explicitly after a failed send.

### Prompt recovery
If `handleSend` fails after the optimistic user bubble is added, `useAgentSession` restores the text and base64 images into the composer via `chatInputRef`. Do not remove that branch: without it a failed prompt silently loses the user's input. The 409/`SESSION_BUSY` path returns earlier on purpose (another tab owns the run).

### New session tool preset
Tool names are passed at session creation (`POST /api/agent/new` → `toolNames[]`). For existing sessions, the active preset is inferred on mount via `get_tools` → `getPresetFromToolEntries()`. When tools are fully disabled (`toolNames = []`), `rpc-manager.ts` injects a minimal system prompt via `system-prompt-off.ts` + `DefaultResourceLoader`.

### Model defaults for new sessions
`GET /api/models` returns `defaultModel` read from `~/.pi/agent/settings.json`. `ChatWindow` pre-selects this on mount for new sessions.

### SSE reconnect on page refresh mid-stream
On ChatWindow mount, if the agent is running (regardless of `isStreaming` flag),
SSE is reconnected. `isStreaming` alone is insufficient — during tool execution
it's false but the agent is still active. `thinkingLevel` and `isCompacting` are
also synced from the agent state.

### Compaction SSE events
Newer pi emits `compaction_start` / `compaction_end`; older versions emitted `auto_compaction_start` / `auto_compaction_end`. `handleAgentEvent` accepts both sets to keep `isCompacting` in sync. Manual compact is a blocking POST — the button stays disabled until the response returns.

### Orphaned sessions
Sessions whose first line can't be parsed as a valid header are marked `orphaned: true` in the API response — displayed with an "incomplete" badge in the sidebar and not clickable.

---

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`entryIds[]` in `SessionContext` is a parallel array to `messages[]` — maps each displayed message back to its `.jsonl` entry id, used for fork and for `/context?leafId=` branch switching.

---

## CSS Variables (`app/globals.css`)

```
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim
--accent --user-bg --tool-bg
--font-mono
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

### Session context budget: only shrink, and the floor is measured
`lib/context-budget.ts` + `SessionMeta.contextBudget` + the `set_context_budget` command. A budget
says "compact earlier than the model's real limit"; it is **not** a window override in the growing
direction. Invariants, each bought with a measurement:
- **The injection point is the explicit `model` option, NOT `scopedModels`.** `createAgentSession`
  passes a hard-coded `scopedModels: []` to `findInitialModel`, and that function only honours scoped
  models when `!isContinuing` — so scopedModels can never change the active model's limits on this
  path (tech-debt §52 has the three source citations). `resolveBranchModel()` mirrors pi's own
  `getSessionContextSettings` (last `model_change` **or** assistant message wins) to pick the model
  to clone; `applyModelSelection()` re-clamps against the **new** model's window on every switch.
- **Clone, never mutate.** `modelRuntime.getModel()` hands out a shared catalog object; writing
  `contextWindow` on it changes the window for every other session using that model.
- **`MIN_CONTEXT_BUDGET` is 32768 because a live run said so.** pi-ai's `clampMaxTokensToContext()`
  derives the **reply** budget from the same window (`room = window - input - max(4096, input*0.15)`,
  floored at 1). A 4096 budget with ~939 input produced `max_tokens: 1` and `stopReason: "length"`.
  No unit test or state probe can see that. Raising to the floor must return `null` when the floor
  reaches the model's window — otherwise a small-window model gets an unusable "override".
- **Applying a change rebuilds the wrapper; it never calls `setModel()`.** `setModel()` runs
  `_getThinkingLevelForModelSwitch()` and resets the session's thinking level to the default — a
  budget change must not silently change reasoning effort.
- **After the rebuild, refresh with `POST get_state`.** Neither `GET /api/agent/[id]` nor
  `?includeState` starts a wrapper; both only read a live one, so they answer `{running:false}` /
  `state: {}` right after the destroy. Only a POST goes through `startRpcSession()`.
- **The acceptance probe is `test:api` 15ak**: the override must change
  `get_state.contextUsage.contextWindow` while `modelContextWindow` stays at the declared value.
  Deleting the injection line turns exactly that probe red with every unit test still green.
