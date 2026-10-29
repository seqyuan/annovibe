/**
 * Pure helpers for the client-side session message window.
 * No imports so node:test can load this file on its own.
 */

export interface WindowAppendResult<T> {
  messages: T[];
  entryIds: string[];
  appended: number;
  windowCount: number;
}

/**
 * Append page messages whose entryIds are not already in the window.
 * New ids are appended at the end (newest rows from a tail page).
 */
export function appendUnseenPageEntries<T>(
  currentMessages: readonly T[],
  currentEntryIds: readonly string[],
  pageMessages: readonly T[],
  pageEntryIds: readonly string[],
): WindowAppendResult<T> {
  const seen = new Set(currentEntryIds);
  const addMessages: T[] = [];
  const addIds: string[] = [];
  for (let i = 0; i < pageEntryIds.length; i += 1) {
    const id = pageEntryIds[i];
    if (!id || seen.has(id)) continue;
    if (i >= pageMessages.length) continue;
    seen.add(id);
    addIds.push(id);
    addMessages.push(pageMessages[i] as T);
  }
  if (addIds.length === 0) {
    return {
      messages: currentMessages as T[],
      entryIds: currentEntryIds as string[],
      appended: 0,
      windowCount: currentEntryIds.length,
    };
  }
  const entryIds = [...currentEntryIds, ...addIds];
  return {
    messages: [...currentMessages, ...addMessages],
    entryIds,
    appended: addIds.length,
    windowCount: entryIds.length,
  };
}

/**
 * Prepend older page rows. Dedupes by entryId. windowCount is always the
 * merged entryIds length — callers must not trust a separately computed count.
 */
export function prependOlderPageEntries<T>(
  currentMessages: readonly T[],
  currentEntryIds: readonly string[],
  olderMessages: readonly T[],
  olderEntryIds: readonly string[],
): WindowAppendResult<T> {
  const seen = new Set(currentEntryIds);
  const addMessages: T[] = [];
  const addIds: string[] = [];
  for (let i = 0; i < olderEntryIds.length; i += 1) {
    const id = olderEntryIds[i];
    if (!id || seen.has(id)) continue;
    if (i >= olderMessages.length) continue;
    seen.add(id);
    addIds.push(id);
    addMessages.push(olderMessages[i] as T);
  }
  const entryIds = [...addIds, ...currentEntryIds];
  return {
    messages: [...addMessages, ...currentMessages],
    entryIds,
    appended: addIds.length,
    windowCount: entryIds.length,
  };
}

export const PENDING_ENTRY_ID_PREFIX = "pending:";

export function pendingEntryId(localId: string): string {
  return `${PENDING_ENTRY_ID_PREFIX}${localId}`;
}

export function isPendingEntryId(entryId: string | null | undefined): boolean {
  return typeof entryId === "string" && entryId.startsWith(PENDING_ENTRY_ID_PREFIX);
}

export function realEntryId(entryId: string | undefined | null): string | null {
  if (!entryId || isPendingEntryId(entryId)) return null;
  const idx = entryId.indexOf(":extra:");
  return idx >= 0 ? entryId.slice(0, idx) : entryId;
}

export function fileEntryCount(entryIds: readonly string[]): number {
  let count = 0;
  for (const id of entryIds) {
    if (realEntryId(id)) count += 1;
  }
  return count;
}

export function withOptimisticUserEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  localId: string,
): { messages: T[]; entryIds: string[] } {
  return {
    messages: [...messages, message],
    entryIds: [...entryIds, pendingEntryId(localId)],
  };
}

export function withCompletedAssistantEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  entryId: string | null,
): { messages: T[]; entryIds: string[] } {
  return {
    messages: [...messages, message],
    entryIds: entryId ? [...entryIds, entryId] : [...entryIds],
  };
}

export function dropOptimisticUserEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  localId: string,
): { messages: T[]; entryIds: string[] } {
  const placeholder = pendingEntryId(localId);
  return {
    messages: messages.filter((candidate) => candidate !== message),
    entryIds: entryIds.filter((id) => id !== placeholder),
  };
}
