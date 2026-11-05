/**
 * Pure helpers behind the session sidebar.
 *
 * Extracted from components/SessionSidebar.tsx (1900 lines) so the tree
 * building, timestamps and retry jitter can be unit tested without React.
 */

import type { SessionInfo } from "./types";

export interface SessionTreeNode {
  session: SessionInfo;
  children: SessionTreeNode[];
}

export function formatRelativeTime(dateStr: string, now = Date.now()): string {
  const time = new Date(dateStr).getTime();
  if (!Number.isFinite(time)) return "";
  const diff = now - time;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

export function shortenCwd(cwd: string, homeDir?: string): string {
  const path = homeDir && cwd.startsWith(homeDir) ? `~${cwd.slice(homeDir.length)}` : cwd;
  const sep = path.includes("/") ? "/" : "\\";
  const parts = path.split(sep).filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join(sep)}`;
}

export function projectNameFromCwd(cwd: string, homeDir?: string): string {
  if (!cwd) return "No Project";
  const normalized = cwd.replace(/[\\/]+$/, "");
  const sep = normalized.includes("/") ? "/" : "\\";
  const name = normalized.split(sep).filter(Boolean).pop();
  return name || shortenCwd(cwd, homeDir);
}

/** Poll interval jitter (±20%) so several tabs do not poll in lockstep. */
export function jitterMs(ms: number, random = Math.random): number {
  const range = ms * 0.2;
  return ms + (random() * 2 - 1) * range;
}

/** Exponential-ish retry backoff with full jitter. */
export function backoffMs(attempt: number, random = Math.random): number {
  const base = [250, 500, 1000, 2000][Math.min(Math.max(attempt, 0), 3)] ?? 2000;
  return random() * base;
}

export function maxIso(a: string | null | undefined, b: string | null | undefined): string | null {
  const av = a ? new Date(a).getTime() : Number.NEGATIVE_INFINITY;
  const bv = b ? new Date(b).getTime() : Number.NEGATIVE_INFINITY;
  if (!Number.isFinite(av) && !Number.isFinite(bv)) return null;
  return av >= bv ? (a ?? null) : (b ?? null);
}

/**
 * Group sessions into a fork tree. A parent that is not in the list is skipped
 * (the child becomes a root) so deleted ancestors never hide descendants, and
 * parent chains are cycle-guarded.
 */
export function buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
  const byId = new Map<string, SessionTreeNode>();
  for (const session of sessions) {
    byId.set(session.id, { session, children: [] });
  }

  const parentOf = new Map<string, string>();
  for (const session of sessions) {
    // A parent link alone is not a fork: subagent child sessions live inside the
    // parent's directory and may carry `parentSession` too. Only `origin ===
    // "fork"` is a real sidebar edge — otherwise the day a nested scan starts
    // returning `subagent` rows they would silently appear as root nodes,
    // classified as ordinary sessions nobody can open.
    if (session.parentSessionId && session.origin === "fork") {
      parentOf.set(session.id, session.parentSessionId);
    }
  }

  /**
   * Nearest existing ancestor. Corrupt files can point at each other
   * (x -> y -> x); such a chain has no valid ancestor, otherwise both nodes
   * would become children of one another and disappear from the list entirely.
   */
  function resolveAncestor(id: string): string | null {
    const seen = new Set<string>([id]);
    let firstExisting: string | null = null;
    let cur = parentOf.get(id);
    while (cur) {
      // A cycle anywhere in the chain makes the whole chain unusable.
      if (seen.has(cur)) return null;
      seen.add(cur);
      if (!firstExisting && byId.has(cur)) firstExisting = cur;
      cur = parentOf.get(cur);
    }
    return firstExisting;
  }

  const roots: SessionTreeNode[] = [];
  for (const node of byId.values()) {
    const ancestor = resolveAncestor(node.session.id);
    if (ancestor) byId.get(ancestor)!.children.push(node);
    else roots.push(node);
  }

  const sort = (nodes: SessionTreeNode[]) => {
    nodes.sort((a, b) => (b.session.modified || "").localeCompare(a.session.modified || ""));
    nodes.forEach((node) => sort(node.children));
  };
  sort(roots);
  return roots;
}

export function containsSession(node: SessionTreeNode, sessionId: string | null): boolean {
  if (!sessionId) return false;
  if (node.session.id === sessionId) return true;
  return node.children.some((child) => containsSession(child, sessionId));
}
