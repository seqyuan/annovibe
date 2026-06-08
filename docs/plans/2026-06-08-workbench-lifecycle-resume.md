# Workbench Lifecycle Resume Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add persistent Workbench session metadata, sidebar identity, and a frontend Resume Workbench status bar that can restore tools and reload the initial source file on demand.

**Architecture:** Store Workbench metadata in an AnnoVibe sidecar JSON file keyed by session id. Surface metadata through existing session APIs and restore active tools from sidecar during RPC session revival. In the chat UI, show a Workbench status bar for dormant Workbench sessions and let users explicitly resume by enabling Workbench tools and sending a normal prompt to reload the initial data file.

**Tech Stack:** Next.js App Router API routes, React components/hooks, TypeScript, Pi AgentSession wrapper, local JSON sidecar store.

---

### Task 1: Add session metadata store

**Files:**
- Create: `lib/session-meta-store.ts`
- Modify: `lib/types.ts`

**Steps:**
1. Add `SessionKind`, `SessionCreatedBy`, and `SessionMeta` types.
2. Implement `loadAllSessionMeta()`, `getSessionMeta()`, `setSessionMeta()`, `updateSessionMeta()`, `removeSessionMeta()`.
3. Use `~/.pi/agent/annovibe-session-meta.json` as sidecar path.
4. Use an in-process Promise lock and temp-file + rename atomic write.
5. Extend `SessionInfo` with `sessionKind`, `createdBy`, and `sessionMeta` fields.

### Task 2: Persist metadata on creation/deletion/fork/tools

**Files:**
- Modify: `app/api/agent/new/route.ts`
- Modify: `app/api/sessions/[id]/route.ts`
- Modify: `lib/rpc-manager.ts`

**Steps:**
1. Accept `workbenchMeta?: { sourcePath?: string; kernel?: "r" | "python" }` in `/api/agent/new`.
2. When `sessionName` starts with `Workbench`, write sidecar metadata with `sessionKind: "workbench"`, `lastToolNames`, `createdBy: "launcher"`, `initialSourcePath`, and `initialKernel`.
3. On session delete, remove sidecar metadata.
4. In `set_tools`, persist `inner.getActiveToolNames()` to sidecar.
5. In fork, copy parent metadata to the new session id with `createdBy: "fork"`.
6. In `startRpcSession`, if `toolNames` is omitted and sidecar `lastToolNames` exists, initialize with those names.

### Task 3: Expose metadata through existing session APIs

**Files:**
- Modify: `lib/session-reader.ts`
- Modify: `app/api/sessions/[id]/route.ts`
- Modify: `hooks/useAgentSession.ts`

**Steps:**
1. Load all metadata once in `listAllSessions()` and enrich each `SessionInfo`.
2. Add `sessionMeta` to `GET /api/sessions/[id]` response.
3. Extend `SessionData` in `useAgentSession.ts` with `sessionMeta`.

### Task 4: Add Workbench visual identity and status bar

**Files:**
- Create: `components/WorkbenchStatusBar.tsx`
- Modify: `components/SessionSidebar.tsx`
- Modify: `components/ChatWindow.tsx`

**Steps:**
1. Add blue chart icon/name styling for `session.sessionKind === "workbench"` in the sidebar.
2. Add `WorkbenchStatusBar` component with dormant/active source/kernel display, Resume and Dismiss buttons.
3. Show the bar for existing Workbench sessions when `toolPreset !== "workbench"`, or when source reload is available.
4. Reset dismissed state when switching sessions.

### Task 5: Implement Resume Workbench action

**Files:**
- Modify: `components/ChatWindow.tsx`
- Modify: `hooks/useAgentSession.ts` if needed for exposed handlers

**Steps:**
1. On Resume, call `handleToolPresetChange("workbench")` to enable Workbench tools.
2. If `initialSourcePath` and `initialKernel` exist, send a normal prompt asking the agent to load only that initial file into the warm runtime.
3. Do not use `steer`, because it is for running-agent interruption.
4. Dismiss keeps the session as a normal chat until the user reopens the session.

### Task 6: Wire launcher metadata

**Files:**
- Modify: `components/AppShell.tsx`

**Steps:**
1. Add `workbenchMeta: { sourcePath, kernel }` to `/api/agent/new` body in `handleLaunchWorkbench`.
2. Keep existing session creation behavior and router flow unchanged.

### Task 7: Validate

**Commands:**
- Run `node_modules/.bin/tsc --noEmit`.
- Manually verify Workbench launch creates metadata, sidebar shows Workbench styling, old Workbench session shows status bar, Resume enables Workbench preset and sends reload prompt.

