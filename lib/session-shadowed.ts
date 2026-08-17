import type { AgentMessage, SessionEntry, ShadowedMessageGroup } from "./types";

/**
 * Collect the messages folded away by compaction(s) on the current leaf's path.
 * pi keeps pre-compaction entries in the log (they are shadowed, not deleted);
 * buildSessionContext collapses them into a single summary. This returns the
 * original history so the UI can expand a compaction summary on demand.
 *
 * Kept dependency-free (type-only imports) so it is unit-testable under
 * `node --test`, which resolves extensionless value imports but erases types.
 */
export function buildShadowedGroups(
  entries: SessionEntry[],
  leafId?: string | null,
): ShadowedMessageGroup[] {
  const byId = new Map<string, SessionEntry>();
  for (const e of entries) byId.set(e.id, e);

  let leaf: SessionEntry | undefined;
  if (leafId) leaf = byId.get(leafId);
  if (!leaf) leaf = entries[entries.length - 1];
  if (!leaf) return [];

  const path: SessionEntry[] = [];
  let cur: SessionEntry | undefined = leaf;
  while (cur) {
    path.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }

  const groups: ShadowedMessageGroup[] = [];
  for (let i = 0; i < path.length; i++) {
    const entry = path[i];
    if (entry.type !== "compaction") continue;
    const firstKeptEntryId = (entry as { firstKeptEntryId?: string }).firstKeptEntryId ?? "";
    const firstKeptIdx = firstKeptEntryId
      ? path.findIndex((p, idx) => idx < i && p.id === firstKeptEntryId)
      : -1;
    const shadowStart = firstKeptIdx >= 0 ? firstKeptIdx : i;
    const messages: AgentMessage[] = [];
    const groupEntryIds: string[] = [];
    for (let j = 0; j < shadowStart; j++) {
      const p = path[j];
      if (p.type === "message" && p.message) {
        messages.push(p.message);
        groupEntryIds.push(p.id);
      }
    }
    if (messages.length > 0) {
      groups.push({
        compactionEntryId: entry.id,
        firstKeptEntryId,
        messages,
        entryIds: groupEntryIds,
      });
    }
  }
  return groups;
}
