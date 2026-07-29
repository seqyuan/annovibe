# Persistent Session SSE Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Execute this plan task-by-task and verify each behavior before continuing.

**Goal:** Keep each open session tab subscribed to agent reply events while hidden, without removing AnnoVibe's replay, reconciliation, shared running feed, or prompt-admission safeguards.

**Architecture:** The per-session SSE reader remains owned by `useAgentSession` for the lifetime of the mounted session view. Visibility changes no longer close the reader; foreground, focus, online, interval, replay, and JSONL reconciliation paths remain as recovery mechanisms.

**Tech Stack:** React hooks, Next.js App Router, fetch-based SSE, Playwright smoke tests, TypeScript.

---

### Task 1: Specify Persistent Hidden-Tab Streaming

**Files:**
- Modify: `scripts/smoke_session_stream.py`

**Steps:**
1. Change the hidden-tab assertion to require the active session SSE to remain open.
2. Finish the mocked remote run while visibility is hidden.
3. Assert the hidden tab receives the final assistant message and reaches the idle state.
4. Run `python3 scripts/smoke_session_stream.py` against the current implementation and verify that the persistent-connection assertion fails.

### Task 2: Remove Background Stream Release

**Files:**
- Modify: `hooks/useAgentSession.ts`

**Steps:**
1. Remove the background grace constant, visibility predicate, and background timer ref.
2. Reconnect an active runtime whenever its reader is missing or failed, regardless of visibility.
3. Connect on active-session mount regardless of visibility.
4. Stop scheduling stream closure after prompt submission in a hidden tab.
5. Keep visibility, focus, and online listeners for foreground recovery, but perform no action when the document becomes hidden.

### Task 3: Verify Recovery and Regression Coverage

**Files:**
- Test: `scripts/smoke_session_stream.py`
- Test: `lib/sse-replay.test.mjs`
- Test: `lib/sse-reader.test.mjs`
- Test: `lib/stream-session-manager.test.mjs`

**Steps:**
1. Run `node_modules/.bin/tsc --noEmit` and expect zero errors.
2. Run the focused Node test files and expect all tests to pass.
3. Run the session-stream Playwright smoke and expect the hidden connection and hidden completion assertions to pass.
4. Run ESLint on the touched TypeScript file and expect zero errors.
