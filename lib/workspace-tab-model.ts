/**
 * Pure workspace-tab helpers (no React), so the behaviour can be unit tested
 * with `node --experimental-strip-types` like the rest of `lib/*.test.mjs`.
 */

export interface TabLike {
  id: string;
}

export const FILES_TAB_ID = "files";

/** Append a tab unless a tab with the same id is already open. */
export function withTab<T extends TabLike>(tabs: readonly T[], tab: T): T[] {
  // Re-opening an already-open tab returns the same array so React can skip the
  // re-render. The readonly -> mutable cast is safe because callers never
  // mutate the returned array.
  if (tabs.some((existing) => existing.id === tab.id)) return tabs as T[];
  return [...tabs, tab];
}

export function withoutTab<T extends TabLike>(tabs: readonly T[], tabId: string): T[] {
  return tabs.filter((tab) => tab.id !== tabId);
}

/**
 * Closing the active tab activates the last remaining file tab, or the fixed
 * Files tab when nothing is left. Closing an inactive tab leaves the active one
 * alone. The non-closable Files tab is a no-op.
 */
export function activeTabAfterClose<T extends TabLike>(
  tabs: readonly T[],
  closingId: string,
  activeId: string,
  fallbackId: string = FILES_TAB_ID,
): string {
  if (closingId === fallbackId) return activeId;
  if (activeId !== closingId) return activeId;
  const remaining = withoutTab(tabs, closingId);
  return remaining.length > 0 ? remaining[remaining.length - 1].id : fallbackId;
}
