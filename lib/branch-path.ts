/**
 * Which projected branch row is the current leaf.
 *
 * Runtime-neutral (import type only), so `npm test` can require it.
 * `buildActivePath` still records the surviving node when the leaf was
 * contracted into `compressedEntryIds` — that keeps the row "on path".
 * `isActiveBranchRow` does not: the drawn end of a chain is not the current
 * leaf unless its own id is the leaf.
 */

import type { SessionTreeNode } from "./types";

export function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();
  const target = targetId;
  function search(level: SessionTreeNode[], path: string[]): string[] | null {
    for (const node of level) {
      const next = [...path, node.entry.id];
      if (node.entry.id === target) return next;
      if (node.compressedEntryIds?.includes(target)) return next;
      const found = search(node.children, next);
      if (found) return found;
    }
    return null;
  }
  return new Set(search(nodes, []) ?? []);
}

export function isActiveBranchRow(representativeId: string, activeLeafId: string | null): boolean {
  return activeLeafId != null && representativeId === activeLeafId;
}
