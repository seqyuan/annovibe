import { realEntryId } from "./session-window.ts";

export type SessionReadKind = "info" | "raw-tree" | "full" | "tail";

export type SessionLoadMergeMode = "replace" | "keep-append";

export function classifySessionRead(input: {
  infoOnly: boolean;
  includeState: boolean;
  treeViewFull: boolean;
  /** Missing, NaN, or <= 0 is treated as "not a tail window". */
  limit: number;
}): SessionReadKind {
  if (input.infoOnly && !input.includeState) return "info";
  if (input.treeViewFull) return "raw-tree";
  if (input.limit > 0) return "tail";
  return "full";
}

/**
 * Decide how a session fetch should land on the already-rendered list.
 *
 * - `replace`: the response is the new window (mount, soft refresh before any
 *   Load earlier, and authoritative reloads like bash_done / compaction).
 * - `keep-append`: keep the expanded window; only append entryIds the page
 *   carries that the client has not seen yet (idle poll after Load earlier,
 *   or a live entry that has not hit the file yet).
 */
export function decideSessionLoadMerge(input: {
  replace: boolean;
  includeState: boolean;
  loadedEarlier: boolean;
  missingLiveEntry: boolean;
}): SessionLoadMergeMode {
  if (input.replace || input.includeState) return "replace";
  if (input.loadedEarlier || input.missingLiveEntry) return "keep-append";
  return "replace";
}

/** Query value for GET /api/sessions/:id. Null omits `leafId` and means the file tip. */
export function leafIdForSessionFetch(entryId: string | null | undefined): string | null {
  return realEntryId(entryId);
}

export interface LeafReloadDecision {
  requestLeafId: string | null;
}

/** The hook clears the pin after a successful prompt. This function only reads the pin. */
export function decideLeafReload(pinnedLeafId: string | null | undefined): LeafReloadDecision {
  return { requestLeafId: leafIdForSessionFetch(pinnedLeafId) };
}

export interface AdoptedSessionLeaf {
  leafId: string | null;
  /** False：响应是另一支叶子，调用方保留屏幕上的消息和 pin。 */
  replaceMessages: boolean;
  nextPin: string | null;
}

export function adoptSessionLeaf(input: {
  pinnedLeafId: string | null | undefined;
  responseLeafId: string | null | undefined;
}): AdoptedSessionLeaf {
  const pin = leafIdForSessionFetch(input.pinnedLeafId);
  if (!pin) {
    return {
      leafId: input.responseLeafId ?? null,
      replaceMessages: true,
      nextPin: null,
    };
  }
  if ((input.responseLeafId ?? null) === pin) {
    return { leafId: pin, replaceMessages: true, nextPin: pin };
  }
  return { leafId: pin, replaceMessages: false, nextPin: pin };
}

/**
 * Limit sent when an authoritative reload must cover the already-loaded window.
 * Past the route hard cap we still request `hardCap` (never drop `limit`) so
 * completion-sync cannot fall back to a full-context download.
 */
export function replaceFetchLimit(windowMessageCount: number, pageSize = 50, hardCap = 200): number {
  const count = Math.max(0, Math.floor(windowMessageCount));
  if (count <= pageSize) return pageSize;
  if (count <= hardCap) return count;
  return hardCap;
}

function deferFlags(): string {
  return "deferThinking=1&deferMedia=1";
}

export function sessionFetchPath(
  sessionId: string,
  mode: "mount" | "page" | "replace",
  offsetOrWindowCount?: number,
  leafId?: string | null,
): string {
  const leaf = leafIdForSessionFetch(leafId);
  const leafQuery = leaf ? `&leafId=${encodeURIComponent(leaf)}` : "";
  const base = `/api/sessions/${encodeURIComponent(sessionId)}`;
  if (mode === "mount") {
    // Optional window hint: remount after Load earlier should cover the
    // already-expanded client window instead of always snapping back to 50.
    const limit = replaceFetchLimit(offsetOrWindowCount ?? 50);
    return `${base}?includeState&limit=${limit}&offset=0&${deferFlags()}${leafQuery}`;
  }
  if (mode === "replace") {
    const limit = replaceFetchLimit(offsetOrWindowCount ?? 50);
    return `${base}?limit=${limit}&offset=0&${deferFlags()}${leafQuery}`;
  }
  const off = offsetOrWindowCount ?? 0;
  return `${base}?limit=50&offset=${off}&${deferFlags()}${leafQuery}`;
}

export interface BranchLeafPinSnapshot {
  branchLeafPin?: string | null;
  followsFileTip?: boolean;
}

/**
 * 同一个会话重新挂载时 sessionIdRef 已经等于 session.id，leaf ref 仍是 null。
 * 会话没变且 ref 里有真实 id 时沿用 ref；否则只读该会话缓存。
 * followsFileTip 且 pin 为空表示跟随文件尖。
 */
export function decideBranchLeafPinRestore(input: {
  sessionChanged: boolean;
  currentRefPin: string | null;
  cached: BranchLeafPinSnapshot | null | undefined;
}): string | null {
  const livePin = realEntryId(input.currentRefPin);
  if (!input.sessionChanged && livePin) return livePin;
  const cachedPin = realEntryId(input.cached?.branchLeafPin ?? null);
  if (input.cached?.followsFileTip === true && cachedPin === null) return null;
  return cachedPin;
}

