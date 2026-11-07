"use client";

/**
 * Disk-side subagent facts for the panel: the run list
 * (`GET /api/sessions/[id]/subagents`) and one run's drill-down pages
 * (`GET /api/sessions/[id]/subagents/[runId]`).
 *
 * Five rules this hook exists to keep, each one a way to hammer the server:
 *
 * 1. **Nothing is requested while the panel is closed.** `enabled` is derived
 *    from the drawer being open; a closed panel costs zero requests even though
 *    the transcript keeps re-rendering.
 * 2. **Two pages, two requests.** `view=full` is timeline + up to 32 KB of output
 *    in one body (measured 36.5 KB worst case, see the 2026-11-05 plan §11), so the
 *    detail view asks for `view=timeline` (40 items) and, only when its tab is
 *    opened, `view=output`. Opening the output tab never re-reads the child JSONL.
 * 3. **`setTimeout` chain, not `setInterval`.** The next poll is scheduled after
 *    the previous response settles, so a slow server can never stack requests.
 *    Polling only happens while something is running.
 * 4. **Every teardown aborts.** Session switch, panel close, detail close and
 *    unmount all `abort()` in-flight requests, so a late response can never write
 *    another session's rows into this one.
 * 5. **Identity-stable callbacks.** Everything here ends up in a dependency array
 *    somewhere (see AGENTS.md "Hook callbacks must be identity-stable"); the whole
 *    input is mirrored into refs and every returned function is a `useCallback`
 *    with no caller-supplied value in its deps.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SubagentDiskRun,
  SubagentRunDetailRecord,
  SubagentRunDetailResponse,
  SubagentRunsResponse,
  SubagentTimelineItem,
} from "@/lib/types";

/** List poll interval while a run is still going. */
const POLL_MS = 3_000;
/** Items per timeline page. The route caps `limit` at 100; 40 is one 256 KB chunk. */
const TIMELINE_LIMIT = 40;

export type SubagentDetailView = "timeline" | "output";

export interface UseSubagentRunsInput {
  sessionId: string | null | undefined;
  /** Panel open. While false, no request is made at all. */
  enabled: boolean;
  /** Drives polling: `0` means "nothing running", which stops the chain. */
  runningCount: number;
}

/** `runId#child` — the key every detail record uses. */
export function subagentRunKey(runId: string, child: number): string {
  return `${runId}#${child}`;
}

/** Request-level state the panel shows above the list (one line + retry). */
export interface SubagentRunsStatus {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

/** Everything the panel needs to render one open detail row. */
export interface SubagentDetailBundle {
  detail: Record<string, SubagentRunDetailRecord>;
  detailView: Record<string, SubagentDetailView>;
  detailError: Record<string, string>;
  /** Timeline page (a no-op when it is already loaded). */
  onLoadDetail: (runId: string, child: number) => void;
  onLoadEarlier: (runId: string, child: number, offset: number) => void;
  onLoadOutput: (runId: string, child: number) => void;
}

export interface UseSubagentRunsResult {
  diskRuns: SubagentDiskRun[] | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  /** Keyed by `subagentRunKey(runId, child)`. */
  detail: Record<string, SubagentRunDetailRecord>;
  detailView: Record<string, SubagentDetailView>;
  detailError: Record<string, string>;
  loadDetail: (runId: string, child: number) => void;
  loadEarlier: (runId: string, child: number, offset: number) => void;
  loadOutput: (runId: string, child: number) => void;
  closeDetail: () => void;
}

export function useSubagentRuns({
  sessionId,
  enabled,
  runningCount,
}: UseSubagentRunsInput): UseSubagentRunsResult {
  const [diskRuns, setDiskRuns] = useState<SubagentDiskRun[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, SubagentRunDetailRecord>>({});
  const [detailView, setDetailView] = useState<Record<string, SubagentDetailView>>({});
  const [detailError, setDetailError] = useState<Record<string, string>>({});

  // Everything below is read inside callbacks that must not change identity, so
  // the current values live in refs (the `useBashLive` pattern).
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const runningCountRef = useRef(runningCount);
  runningCountRef.current = runningCount;
  const diskRunsRef = useRef(diskRuns);
  diskRunsRef.current = diskRuns;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const detailErrorRef = useRef(detailError);
  detailErrorRef.current = detailError;

  const listAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** One in-flight drill-down request per `runId#child`: a tab switch replaces it. */
  const detailAbortsRef = useRef<Map<string, AbortController>>(new Map());

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const abortList = useCallback(() => {
    listAbortRef.current?.abort();
    listAbortRef.current = null;
  }, []);

  const abortAllDetails = useCallback(() => {
    for (const controller of detailAbortsRef.current.values()) controller.abort();
    detailAbortsRef.current.clear();
  }, []);

  /**
   * `force` adds `?refresh=1` and is **only** used by the explicit retry button:
   * a poll eats the route's in-process memo, which is exactly what keeps a 3 s
   * cadence cheap.
   */
  const fetchList = useCallback(async (force: boolean) => {
    const sid = sessionIdRef.current;
    if (!sid || !enabledRef.current) return;
    abortList();
    const controller = new AbortController();
    listAbortRef.current = controller;
    // A poll must not flash the spinner; only the first load and a retry do.
    if (force || diskRunsRef.current === null) setLoading(true);
    try {
      const query = force ? "?refresh=1" : "";
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/subagents${query}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as SubagentRunsResponse;
      if (controller.signal.aborted) return;
      setDiskRuns(Array.isArray(body?.runs) ? body.runs : []);
      setError(null);
    } catch (err) {
      // An abort is our own teardown, not a failure to report.
      if (controller.signal.aborted) return;
      setError(errorMessage(err));
    } finally {
      if (listAbortRef.current === controller) {
        listAbortRef.current = null;
        setLoading(false);
      }
    }
  }, [abortList]);

  const refresh = useCallback(() => {
    void fetchList(true);
  }, [fetchList]);

  /**
   * Schedule the next poll off the *last settled* request. The chain dies by
   * itself when nothing is running, the panel closes or the session goes away —
   * there is no `setInterval` to forget to clear.
   */
  const tickRef = useRef<() => void>(() => {});
  const schedulePoll = useCallback(() => {
    clearPollTimer();
    if (!enabledRef.current || !sessionIdRef.current) return;
    if (runningCountRef.current <= 0) return;
    pollTimerRef.current = setTimeout(() => {
      pollTimerRef.current = null;
      tickRef.current();
    }, POLL_MS);
  }, [clearPollTimer]);
  tickRef.current = () => {
    void fetchList(false).finally(() => schedulePoll());
  };

  const isPageCached = useCallback((key: string, view: SubagentDetailView) => {
    // A failed page is retried on the next tab click; `unreadable` / `no-artifact`
    // are facts and must not be re-requested on every toggle.
    if (detailErrorRef.current[key]) return false;
    const record = detailRef.current[key];
    if (!record) return false;
    const degraded = record.degraded;
    // `no-session` is the one transient degradation: the child directory appears
    // when a running child starts writing, so opening the row again may succeed.
    const timelineSettled = record.timeline !== null
      || (degraded?.timeline !== undefined && degraded.timeline !== "no-session");
    return view === "timeline"
      ? timelineSettled
      : record.output !== null || degraded?.output !== undefined;
  }, []);

  const fetchDetailPage = useCallback(async (
    runId: string,
    child: number,
    view: SubagentDetailView,
    offset: number,
    prepend: boolean,
  ) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const key = subagentRunKey(runId, child);
    detailAbortsRef.current.get(key)?.abort();
    const controller = new AbortController();
    detailAbortsRef.current.set(key, controller);

    // `view=full` would stack the two pages into one body; one request per page.
    const query = view === "output"
      ? `child=${child}&view=output`
      : `child=${child}&view=timeline&limit=${TIMELINE_LIMIT}${offset > 0 ? `&offset=${offset}` : ""}`;
    const url = `/api/sessions/${encodeURIComponent(sid)}/subagents/${encodeURIComponent(runId)}?${query}`;

    try {
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as SubagentRunDetailResponse;
      if (controller.signal.aborted) return;
      setDetail((prev) => ({ ...prev, [key]: mergeDetailPage(prev[key], body, prepend) }));
      setDetailError((prev) => removeKey(prev, key));
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = errorMessage(err);
      // A detail failure stays on its own row: the panel and the other rows must
      // survive it (the list-level `error` is a different channel).
      setDetailError((prev) => ({ ...prev, [key]: message }));
    } finally {
      if (detailAbortsRef.current.get(key) === controller) detailAbortsRef.current.delete(key);
    }
  }, []);

  /** Open (or re-open) the timeline tab. An already loaded page is not re-fetched. */
  const loadDetail = useCallback((runId: string, child: number) => {
    const key = subagentRunKey(runId, child);
    setDetailView((prev) => (prev[key] === "timeline" ? prev : { ...prev, [key]: "timeline" }));
    if (isPageCached(key, "timeline")) return;
    void fetchDetailPage(runId, child, "timeline", 0, false);
  }, [fetchDetailPage, isPageCached]);

  const loadOutput = useCallback((runId: string, child: number) => {
    const key = subagentRunKey(runId, child);
    setDetailView((prev) => (prev[key] === "output" ? prev : { ...prev, [key]: "output" }));
    if (isPageCached(key, "output")) return;
    void fetchDetailPage(runId, child, "output", 0, false);
  }, [fetchDetailPage, isPageCached]);

  /**
   * Prepend the next older timeline page.
   *
   * The offset is derived from what is on screen (`items.length`), not trusted
   * from the caller: the route pages back from the newest entry, so a `offset`
   * larger than the loaded count would skip entries into a hole. Re-fetching an
   * overlap is harmless — `mergeTimelineItems()` de-duplicates.
   *
   * `stalled` is the deadlock guard: when the byte budget stopped the walk short
   * of this offset, the same request can only ever return the same empty page,
   * so it is not sent again (`docs/tech-debt.md` §20 item 2). The last earlier
   * page stays on screen and `SubagentRunDetail` explains why.
   */
  const loadEarlier = useCallback((runId: string, child: number, offset: number) => {
    const key = subagentRunKey(runId, child);
    const record = detailRef.current[key];
    const loaded = record?.timeline?.items.length ?? 0;
    if (loaded <= 0) return; // nothing loaded yet: there is no "earlier" to append to
    if (record?.stalled === true) return; // budget-blocked depth: retrying it is a loop
    const hint = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : loaded;
    setDetailView((prev) => (prev[key] === "timeline" ? prev : { ...prev, [key]: "timeline" }));
    void fetchDetailPage(runId, child, "timeline", Math.min(hint, loaded), true);
  }, [fetchDetailPage]);

  const closeDetail = useCallback(() => {
    abortAllDetails();
    setDetail({});
    setDetailView({});
    setDetailError({});
  }, [abortAllDetails]);

  // Fetch when the panel opens for this session; tear everything down when it
  // closes, the session changes or the hook unmounts.
  const previousSessionRef = useRef<string | null>(null);
  const sessionKey = sessionId ?? null;
  useEffect(() => {
    const previous = previousSessionRef.current;
    previousSessionRef.current = sessionKey;
    if (previous !== null && previous !== sessionKey) {
      // Another session's rows and detail records are not ours to keep showing.
      abortAllDetails();
      setDiskRuns(null);
      setError(null);
      setDetail({});
      setDetailView({});
      setDetailError({});
    }
    if (!enabled || !sessionKey) {
      abortList();
      clearPollTimer();
      return;
    }
    void fetchList(false);
  }, [enabled, sessionKey, fetchList, abortList, clearPollTimer, abortAllDetails]);

  // Start / stop the poll chain when the number of running lanes changes.
  useEffect(() => {
    if (!enabled || !sessionKey || runningCount <= 0) {
      clearPollTimer();
      return;
    }
    schedulePoll();
    return clearPollTimer;
  }, [enabled, sessionKey, runningCount, schedulePoll, clearPollTimer]);

  useEffect(() => () => {
    abortList();
    clearPollTimer();
    abortAllDetails();
  }, [abortList, clearPollTimer, abortAllDetails]);

  return {
    diskRuns,
    loading,
    error,
    refresh,
    detail,
    detailView,
    detailError,
    loadDetail,
    loadEarlier,
    loadOutput,
    closeDetail,
  };
}

/**
 * Fold one page into the record for a run/child.
 *
 * A page request only fills the half it asked for (`view=output` returns
 * `timeline: null`), so the other half is carried over — otherwise switching to
 * the output tab would blank the timeline the user just scrolled.
 *
 * `stalled` is set when an *empty* page comes back with `degraded.timeline ===
 * "budget"`: that page exists only because a read budget stopped the walk, and
 * the same offset can never return anything else. `timeline.hasEarlier` is
 * preserved in that case (instead of trusting a `false` to overwrite it) so the
 * row keeps saying "there is more, read on the disk" rather than "this is all
 * there ever was" (`docs/tech-debt.md` §20 item 2).
 */
function mergeDetailPage(
  previous: SubagentRunDetailRecord | undefined,
  incoming: SubagentRunDetailResponse,
  prepend: boolean,
): SubagentRunDetailRecord {
  const degraded: NonNullable<SubagentRunDetailResponse["degraded"]> = {
    ...(previous?.degraded ?? {}),
    ...(incoming.degraded ?? {}),
  };

  let timeline = incoming.timeline ?? previous?.timeline ?? null;
  let stalled = previous?.stalled === true;
  if (incoming.timeline) {
    const page = incoming.timeline;
    // This page answered for the timeline. `no-session` / `unreadable` no longer
    // hold; `budget` is a statement about *this* page, so it is carried.
    if (incoming.degraded?.timeline === undefined) delete degraded.timeline;
    const blockedByBudget = page.items.length === 0 && incoming.degraded?.timeline === "budget";
    if (prepend && previous?.timeline) {
      timeline = {
        ...page,
        items: mergeTimelineItems(page.items, previous.timeline.items),
        hasEarlier: blockedByBudget
          ? previous.timeline.hasEarlier || page.hasEarlier
          : page.hasEarlier,
      };
    }
    if (blockedByBudget) {
      stalled = true;
    } else if (page.items.length > 0) {
      // A page that actually brought rows clears the guard: the next click is a
      // fresh question about a deeper offset, not a retry of the blocked one.
      stalled = false;
    }
  }
  if (incoming.output) delete degraded.output;

  const merged: SubagentRunDetailRecord = {
    sessionId: incoming.sessionId,
    runId: incoming.runId,
    child: incoming.child,
    summary: incoming.summary ?? previous?.summary ?? null,
    timeline,
    output: incoming.output ?? previous?.output ?? null,
  };
  if (Object.keys(degraded).length > 0) merged.degraded = degraded;
  if (stalled) merged.stalled = true;
  return merged;
}

/** Older page first, duplicated entries dropped (`entryId` + size + timestamp). */
function mergeTimelineItems(
  older: readonly SubagentTimelineItem[],
  newer: readonly SubagentTimelineItem[],
): SubagentTimelineItem[] {
  const seen = new Set<string>();
  const items: SubagentTimelineItem[] = [];
  for (const item of [...older, ...newer]) {
    const key = `${item.entryId}\u0000${item.bytes}\u0000${item.ts ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

function removeKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "请求失败";
}
