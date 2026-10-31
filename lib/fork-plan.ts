/**
 * Fork branch decision — pure, no SDK imports.
 *
 * Extracted from `case "fork"` in `lib/rpc-manager.ts`. The wrapper keeps the
 * session creation, the id assignment and the load-bearing `destroy()` call;
 * only "which of the two fork shapes is this?" lives here.
 */

export type ForkPlan =
  | { kind: "branched"; fromEntryId: string }
  | { kind: "empty"; parentSession: string };

/**
 * `entry.parentId` present → fork after some history: copy the path up to (but
 * not including) the fork point, i.e. branch from the parent of the selected
 * entry. Absent (`null` / `undefined` / `""`, matching the original
 * `if (!entry.parentId)` truthiness test) → fork before the first message:
 * create an empty session whose `parentSession` points back at this file.
 */
export function planFork(
  entry: { parentId?: string | null },
  sourceSessionFile: string,
): ForkPlan {
  return entry.parentId
    ? { kind: "branched", fromEntryId: entry.parentId }
    : { kind: "empty", parentSession: sourceSessionFile };
}
