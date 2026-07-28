# Multi-Tab Runtime Coordination Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Execute this plan task-by-task and verify each behavior before continuing.

**Goal:** Support many AnnoVibe browser tabs without exhausting HTTP/1.1 connections or corrupting same-session prompt/branch state, while preserving parallel execution across different sessions.

**Architecture:** A same-origin SharedWorker owns the single running-session SSE and publishes snapshots to tab-local subscribers, with short HTTP polling as the compatibility fallback. File watching is active only while its panel is visible, and hidden tabs release per-session streaming connections while the server-side agent keeps running. Prompt admission and branch navigation are performed atomically inside `AgentSessionWrapper`; concurrent prompts receive a typed HTTP 409 without broadcasting a global prompt error.

**Tech Stack:** Next.js App Router, React hooks, SharedWorker, EventSource/SSE, Broadcast-style MessagePort fanout, TypeScript.

---

### Task 1: Shared Running-Session Feed

**Files:**
- Create: `public/running-session-worker.js`
- Create: `lib/running-session-feed.ts`
- Create: `app/api/agent/running/route.ts`
- Modify: `components/SessionSidebar.tsx`
- Modify: `hooks/useAgentSession.ts`
- Modify: `app/smoke/session-stream/page.tsx`

**Steps:**
1. Implement a classic SharedWorker that owns one `/api/agent/running/events` EventSource and fans snapshots out to connected ports.
2. Implement a tab-local subscription API that opens one SharedWorker port and falls back to polling `/api/agent/running` when SharedWorker is unavailable.
3. Replace both direct EventSource usages with the subscription API.
4. Update the stream smoke fixture to mock the subscription transport deterministically.
5. Run `node_modules/.bin/tsc --noEmit` and the session-stream smoke test.

### Task 2: File Watch Visibility

**Files:**
- Modify: `components/FileExplorer.tsx`
- Modify: `components/FileTreePanel.tsx`
- Modify: `components/AppShell.tsx`

**Steps:**
1. Add a `watchEnabled` prop without unmounting the file tree store.
2. Open `/api/file-watch` only when the right panel is open and the Files tab is active.
3. Verify close/reopen preserves tree state while the watch connection is released.
4. Run typecheck and lint for the touched files.

### Task 3: Background Session Stream Lifecycle

**Files:**
- Modify: `hooks/useAgentSession.ts`
- Modify: `lib/sse-reader.ts` only if lifecycle support is missing
- Modify: `app/smoke/session-stream/page.tsx`
- Modify: `scripts/smoke_session_stream.py`

**Steps:**
1. On `document.hidden`, close the per-session SSE after a short grace period without aborting the server agent.
2. On visibility/focus restoration, reconcile state; reconnect with replay when running, otherwise reload the session file.
3. Ensure locally initiated prompts are not interrupted before their POST has been accepted.
4. Add smoke coverage for hide/restore and missed completion.
5. Run the smoke test and typecheck.

### Task 4: Atomic Prompt Admission and Branch Binding

**Files:**
- Modify: `lib/rpc-manager.ts`
- Modify: `app/api/agent/[id]/route.ts`
- Modify: `app/api/agent/new/route.ts`
- Modify: `lib/agent-client.ts`
- Modify: `hooks/useAgentSession.ts`
- Modify: `lib/im/turn.ts` if typed busy handling is required

**Steps:**
1. Add `SessionBusyError` and an explicit active prompt admission token to `AgentSessionWrapper`.
2. Reserve admission before invoking `inner.prompt()`; clear it only when the matching run settles or is aborted.
3. If a prompt contains `leafId`, navigate to that leaf after admission and before preparing tools/context and starting the prompt.
4. Map `SessionBusyError` to HTTP 409 in agent routes; do not emit `prompt_error` for rejected prompts.
5. Preserve steer/follow-up behavior while running.
6. Send the active leaf with existing-session prompts and stop mutating the wrapper leaf during view-only branch changes.
7. Make the client expose HTTP status/code so 409 can remove its optimistic message, reconcile runtime state, and show a specific conflict message.
8. Run typecheck, lint, and focused smoke tests.

### Task 5: Multi-Tab Verification

**Files:**
- Create or modify a Playwright smoke fixture under `app/smoke/` and `scripts/` as needed.

**Steps:**
1. Open at least ten pages against HTTP/1.1 and verify idle tabs create one shared running SSE total and no hidden file-watch streams.
2. Start different sessions and verify server-side execution remains parallel while hidden tabs reconcile on return.
3. Send two prompts to the same session and verify one succeeds, one receives 409, and no global prompt error terminates the accepted run.
4. Select different branches in two tabs and verify each sequential prompt attaches to its submitted leaf.
5. Close the worker-owning page and verify remaining pages continue receiving running snapshots.
6. Run `node_modules/.bin/tsc --noEmit` and `npm run lint`; do not run `next build`.
