/**
 * Per-workspace "last open session" memory.
 *
 * Switching projects should return to the session the user had open there,
 * instead of always landing on a blank new-chat page. Stored in localStorage;
 * best-effort so private mode / quota errors never break navigation.
 */

const STORAGE_KEY = "annovibe:last-open-by-workspace";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function normalizeCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed) return "";
  const normalized = trimmed.replace(/\\/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function readMap(storage: StorageLike): Record<string, string | undefined> {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, string | undefined>
      : {};
  } catch {
    return {};
  }
}

function writeMap(storage: StorageLike, map: Record<string, string | undefined>): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Best-effort persistence.
  }
}

export function getLastSessionForCwd(cwd: string | null | undefined, storage = getStorage()): string | null {
  if (!storage || !cwd) return null;
  const key = normalizeCwd(cwd);
  if (!key) return null;
  return readMap(storage)[key] ?? null;
}

export function rememberSessionForCwd(
  cwd: string | null | undefined,
  sessionId: string | null | undefined,
  storage = getStorage(),
): void {
  if (!storage || !cwd || !sessionId) return;
  const key = normalizeCwd(cwd);
  if (!key) return;
  const map = readMap(storage);
  if (map[key] === sessionId) return;
  map[key] = sessionId;
  writeMap(storage, map);
}

/** Remove the remembered session, optionally only when it still points at `sessionId`. */
export function forgetSessionForCwd(
  cwd: string | null | undefined,
  sessionId?: string | null,
  storage = getStorage(),
): void {
  if (!storage || !cwd) return;
  const key = normalizeCwd(cwd);
  if (!key) return;
  const map = readMap(storage);
  if (!(key in map)) return;
  if (sessionId && map[key] !== sessionId) return;
  delete map[key];
  writeMap(storage, map);
}
