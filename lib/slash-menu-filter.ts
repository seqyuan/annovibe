/**
 * Slash menu type-to-filter (work package A).
 *
 * The menu is rendered as three fixed sections (native / prompt shortcuts / skills &
 * extension commands). Ranking is **per section**: a global sort of the flattened list
 * would pull `/compact` into the middle of the skill list and destroy the section
 * semantics — the callers keep the section order and only ask this module to filter and
 * stably order the rows inside one section.
 */

export interface SlashFilterable {
  /** `/skill:gzh-design` — the inserted text, and the "name" that ranking looks at. */
  command: string;
  label: string;
  description?: string;
  source?: string;
  dormant?: boolean;
}

/** trim + strip leading "/" + lowercase. An empty result means "do not filter". */
export function normalizeSlashQuery(query: string): string {
  if (typeof query !== "string") return "";
  return query.trim().replace(/^\/+/, "").toLowerCase();
}

/** 0 = name prefix · 1 = name substring · 2 = description only · -1 = no match */
export function rankSlashItem(item: SlashFilterable, normalizedQuery: string): -1 | 0 | 1 | 2 {
  if (!normalizedQuery) return 0;
  // The query already lost its leading slashes (`/comp` → `comp`), so the name must lose
  // them too — comparing `comp` against `/compact` would make rank 0 unreachable.
  const name = normalizeSlashQuery(item.command ?? "");
  if (name.startsWith(normalizedQuery)) return 0;
  if (name.includes(normalizedQuery)) return 1;
  const description = (item.description ?? "").toLowerCase();
  if (description.includes(normalizedQuery)) return 2;
  return -1;
}

/**
 * Filter + stably re-order one section. **Section order stays with the caller.**
 * An empty (normalized) query returns the very same reference, so an untouched menu
 * never re-renders because of a new array identity.
 */
export function filterSlashSection<T extends SlashFilterable>(items: readonly T[], query: string): readonly T[] {
  const normalized = normalizeSlashQuery(query);
  if (!normalized) return items;

  const ranked: Array<{ item: T; rank: number; index: number }> = [];
  items.forEach((item, index) => {
    const rank = rankSlashItem(item, normalized);
    if (rank >= 0) ranked.push({ item, rank, index });
  });
  // Explicit `index` tie-break: `Array.prototype.sort` is stable in V8, but the order of
  // equal-ranked rows is part of the keyboard contract (ArrowDown walks what is drawn).
  ranked.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
  return ranked.map((entry) => entry.item);
}
