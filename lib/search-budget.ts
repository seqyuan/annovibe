export const MAX_SEARCH_SESSIONS = 200;
export const MAX_SEARCH_MS = 2000;
export const MAX_SEARCH_FILE_BYTES = 20 * 1024 * 1024;

export function shouldStopSearch(input: {
  startedAt: number;
  now: number;
  scannedSessions: number;
  maxMs?: number;
  maxSessions?: number;
}): boolean {
  const maxMs = input.maxMs ?? MAX_SEARCH_MS;
  const maxSessions = input.maxSessions ?? MAX_SEARCH_SESSIONS;
  if (input.scannedSessions >= maxSessions) return true;
  if (input.now - input.startedAt >= maxMs) return true;
  return false;
}

export function shouldSkipSearchFile(input: {
  scope: "current" | "all";
  sizeBytes: number;
  maxBytes?: number;
}): boolean {
  if (input.scope !== "current" && input.scope !== "all") return true;
  const maxBytes = input.maxBytes ?? MAX_SEARCH_FILE_BYTES;
  return input.sizeBytes > maxBytes;
}

export function takeEntriesWithinSearchBudget<T>(
  entries: readonly T[],
  input: {
    startedAt: number;
    now: () => number;
    scannedSessions: number;
    maxMs?: number;
    maxSessions?: number;
  },
): { entries: T[]; stopped: boolean } {
  const taken: T[] = [];
  for (const entry of entries) {
    if (shouldStopSearch({
      startedAt: input.startedAt,
      now: input.now(),
      scannedSessions: input.scannedSessions,
      maxMs: input.maxMs,
      maxSessions: input.maxSessions,
    })) {
      return { entries: taken, stopped: true };
    }
    taken.push(entry);
  }
  return { entries: taken, stopped: false };
}
