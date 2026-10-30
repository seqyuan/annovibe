/**
 * File watch manager for SSE-based real-time file tree updates.
 *
 * Uses Node.js built-in fs.watch (recursive on macOS/Linux).
 * Watchers are stored on globalThis to survive Next.js dev-mode hot-reload.
 * Reference counting ensures watchers are cleaned up when no clients are connected.
 *
 * Architecture:
 *   Browser ── SSE ──► /api/file-watch ──► fs.watch(cwd, { recursive: true })
 *                         │
 *                         ├─ dedup by parent dir
 *                         ├─ debounce 300ms
 *                         └─ push { updatedDirs: [{ dirPath, children }] }
 */

import fs from "fs";
import path from "path";

// --- Types ---

export interface FileWatchEvent {
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
  path: string;
}

export interface TreeUpdatePayload {
  updatedDirs: Array<{
    dirPath: string;
    children: Array<{
      name: string;
      isDir: boolean;
      size: number;
      modified: string;
    }>;
  }>;
  events: FileWatchEvent[];
}

// --- Watcher wrapper ---

interface WatcherEntry {
  watcher: fs.FSWatcher;
  listeners: Set<(event: FileWatchEvent) => void>;
  refCount: number;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  pendingEvents: Map<string, FileWatchEvent>; // keyed by path, last wins
}

declare global {
  var __piFileWatchers: Map<string, WatcherEntry> | undefined;
}

function getWatchers(): Map<string, WatcherEntry> {
  if (!globalThis.__piFileWatchers) {
    globalThis.__piFileWatchers = new Map();
  }
  return globalThis.__piFileWatchers;
}

const DEBOUNCE_MS = 300;

const IGNORED_PATTERNS = [
  /[/\\]node_modules[/\\]/,
  /[/\\]\.git[/\\]/,
  /[/\\]\.next[/\\]/,
  /[/\\]dist[/\\]/,
  /[/\\]build[/\\]/,
  /[/\\]__pycache__[/\\]/,
  /[/\\]\.cache[/\\]/,
  /[/\\]\.turbo[/\\]/,
  /[/\\]vendor[/\\]/,
  /[/\\]target[/\\]/,
  /\.pyc$/,
  /\.DS_Store$/,
];

function isIgnored(filePath: string): boolean {
  return IGNORED_PATTERNS.some((re) => re.test(filePath));
}

function getParentDir(filePath: string): string {
  const lastSep = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return lastSep > 0 ? filePath.slice(0, lastSep) : filePath;
}

function listDirSafe(dirPath: string): Array<{ name: string; isDir: boolean; size: number; modified: string }> {
  try {
    const names = fs.readdirSync(dirPath);
    return names
      .filter((name) => !isIgnored(path.join(dirPath, name)))
      .map((name) => {
        try {
          const full = path.join(dirPath, name);
          const s = fs.statSync(full);
          return {
            name,
            isDir: s.isDirectory(),
            size: s.isFile() ? s.size : 0,
            modified: s.mtime.toISOString(),
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as Array<{ name: string; isDir: boolean; size: number; modified: string }>;
  } catch {
    return [];
  }
}

function dedupEvent(entry: WatcherEntry, event: FileWatchEvent): void {
  entry.pendingEvents.set(event.path, event);

  if (entry.debounceTimer) clearTimeout(entry.debounceTimer);

  entry.debounceTimer = setTimeout(() => {
    // Collect unique parent directories from all pending events
    const parentDirs = new Set<string>();
    for (const [, ev] of entry.pendingEvents) {
      parentDirs.add(getParentDir(ev.path));
    }

    // Build the payload: for each affected parent dir, list its current children
    const updatedDirs: TreeUpdatePayload["updatedDirs"] = [];
    for (const dirPath of parentDirs) {
      updatedDirs.push({
        dirPath,
        children: listDirSafe(dirPath),
      });
    }

    const payload: TreeUpdatePayload = {
      updatedDirs,
      events: Array.from(entry.pendingEvents.values()),
    };

    entry.pendingEvents.clear();

    // Push to all listeners
    for (const listener of entry.listeners) {
      try {
        listener(payload as unknown as FileWatchEvent);
      } catch {
        // ignore listener errors
      }
    }
  }, DEBOUNCE_MS);
}

/**
 * Start watching a directory. Returns an unsubscribe function.
 * The watcher is shared across all subscribers to the same cwd.
 */
export function subscribe(cwd: string, onEvent: (payload: TreeUpdatePayload) => void): () => void {
  const watchers = getWatchers();
  let entry = watchers.get(cwd);

  if (!entry) {
    try {
      const watcher = fs.watch(cwd, { recursive: true }, (eventType, filename) => {
        if (!filename) return;
        const filePath = path.join(cwd, filename);
        if (isIgnored(filePath)) return;

        const evType: FileWatchEvent["type"] =
          eventType === "rename" ? (fs.existsSync(filePath) ? "add" : "unlink") :
          eventType === "change" ? "change" : "change";

        dedupEvent(entry!, { type: evType, path: filePath });
      });

      watcher.on("error", () => {
        // Watcher may fail on deleted directories — clean up
        watchers.delete(cwd);
      });

      entry = {
        watcher,
        listeners: new Set(),
        refCount: 0,
        debounceTimer: null,
        pendingEvents: new Map(),
      };
      watchers.set(cwd, entry!);
    } catch {
      // Directory may not exist or be unwatchable
      return () => {};
    }
  }

  entry.refCount++;

  // Wrap the callback to match the expected signature
  const listener = (event: FileWatchEvent | TreeUpdatePayload) => {
    // Dedup events push FileWatchEvent, but debounce flush pushes TreeUpdatePayload
    if ("updatedDirs" in event) {
      onEvent(event as TreeUpdatePayload);
    }
  };

  const owner = entry as WatcherEntry;
  owner.listeners.add(listener);

  // Idempotent: callers unsubscribe from the enqueue catch *and* the abort
  // listener, so a second call must not decrement again or delete a live entry.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owner.listeners.delete(listener);
    owner.refCount--;

    if (owner.refCount <= 0) {
      owner.watcher.close();
      if (owner.debounceTimer !== null) {
        clearTimeout(owner.debounceTimer as unknown as number);
      }
      if (watchers.get(cwd) === owner) watchers.delete(cwd);
    }
  };
}
