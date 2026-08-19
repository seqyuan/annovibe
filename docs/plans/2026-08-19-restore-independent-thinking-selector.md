# Restore Independent Thinking Selector Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Restore a directly visible, independent thinking-level selector beside the model selector, matching the user-confirmed earlier interaction scheme.

**Architecture:** Keep `/api/models`, `thinkingLevels`, `thinkingLevelMaps`, and agent command handling unchanged. Change only `ChatInput` presentation state: the model menu remains model-only, while thinking gets its own trigger and filtered dropdown. The selector remains available whenever `onThinkingLevelChange` exists, so missing model metadata cannot hide the control entirely.

**Tech Stack:** React 19, TypeScript, Next.js 16, Playwright.

---

### Task 1: Restore the independent selector

**Files:**
- Modify: `components/ChatInput.tsx`

**Steps:**
1. Restore `thinkingDropdownOpen`, its ref, outside-click handling, mobile backdrop handling, and mutual exclusion with other menus.
2. Remove thinking-level navigation and the `· effort` suffix from the model menu.
3. Add a standalone thinking trigger beside the model selector on desktop.
4. Add a Thinking card in mobile overflow that opens the standalone mobile sheet.
5. Filter dropdown choices through `availableThinkingLevels`, always preserving `auto`; display mapped provider labels such as `max` for `xhigh`.

### Task 2: Validate

**Files:**
- Test: `components/ChatInput.tsx` through TypeScript and browser behavior.

**Steps:**
1. Run `node_modules/.bin/tsc --noEmit`.
2. Start `next dev` on a non-default port.
3. Use Playwright to verify that the model button no longer contains the effort suffix, the standalone thinking button is visible, and DeepSeek exposes Default/off/high/max.
4. Change the thinking level and verify the trigger label updates.

### Task 3: Release

**Files:**
- Modify: `CHANGELOG.md`
- Modify: `package.json`
- Modify: `package-lock.json`

**Steps:**
1. Add a top changelog entry describing the restored independent selector and its robust visibility behavior.
2. Bump the patch version.
3. Run release typecheck.
4. Commit, create an annotated tag, and push `main` and the tag according to `AGENTS.md`.
