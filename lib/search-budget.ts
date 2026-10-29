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
