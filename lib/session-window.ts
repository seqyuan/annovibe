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

/** Real entry id for Fork / Continue (strip `:extra:N` projection suffixes). */
export function realEntryId(entryId: string | undefined | null): string | null {
  if (!entryId) return null;
  const idx = entryId.indexOf(":extra:");
  return idx >= 0 ? entryId.slice(0, idx) : entryId;
}
