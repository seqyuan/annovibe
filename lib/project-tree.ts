/**
 * Response-side projection of a session tree.
 *
 * A long linear session produces one tree node per entry: a 600-entry session
 * serializes to ~53 MB (every node carries its full `entry`, including tool
 * output), and a >2000-entry linear session overflows `JSON.stringify`
 * entirely (the route then falls back to the iterative serializer for every
 * request).
 *
 * The UI only renders roots, branch points and leaves (`BranchNavigator`
 * already collapses single-child chains into a `+N` counter), so the response
 * keeps exactly those and contracts the chains in between into
 * `compressedEntryIds` + `branchPreview`. Nothing is mutated: the cached tree
 * stays raw, so `?treeView=full` can still serve the unprojected shape and
 * `tree[i].entry` stays the same object as `cached.entries[i]` (per-block media
 * lookups depend on that identity).
 *
 * Runtime-neutral (only `import type`), so `npm test` can require it.
 */

import type { BranchPreview, SessionEntry, SessionTreeNode } from "./types";

/**
 * Front-end recursion safety line. Pathological nesting is flattened beyond
 * this depth instead of producing a response the renderer cannot walk.
 */
export const MAX_PROJECTED_TREE_DEPTH = 200;
/** Same truncation `BranchNavigator.getLabel` applies. */
const PREVIEW_MAX = 40;

function previewFor(entry: SessionEntry | undefined): BranchPreview | undefined {
  if (!entry || entry.type !== "message") return undefined;
  const message = entry.message as unknown as { role?: unknown; content?: unknown };
  if (!message || typeof message.role !== "string") return undefined;
  const parts: unknown[] = typeof message.content === "string"
    ? [message.content]
    : Array.isArray(message.content) ? message.content : [];
  let text = "";
  let hasImage = false;
  for (const part of parts) {
    if (typeof part === "string") {
      text += (text ? " " : "") + part.slice(0, PREVIEW_MAX * 8);
    } else if (part && typeof part === "object") {
      const block = part as { type?: string; text?: unknown };
      if (block.type === "image") hasImage = true;
      if (block.type === "text" && typeof block.text === "string") {
        text += (text ? " " : "") + block.text.slice(0, PREVIEW_MAX * 8);
      }
    }
    if (text.length > PREVIEW_MAX) break;
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > PREVIEW_MAX) text = `${text.slice(0, PREVIEW_MAX)}…`;
  if (!text) text = hasImage ? "[image]" : message.role === "assistant" ? "[assistant]" : "message";
  const role = message.role === "user" || message.role === "assistant" ? message.role : undefined;
  return role ? { role, text } : { text };
}

function cloneNode(
  node: SessionTreeNode,
  compressedEntryIds: string[],
  preview?: BranchPreview,
): SessionTreeNode {
  const copy: SessionTreeNode = { ...node, children: [] };
  if (compressedEntryIds.length > 0) copy.compressedEntryIds = compressedEntryIds;
  else delete copy.compressedEntryIds;
  if (preview) copy.branchPreview = preview;
  else delete copy.branchPreview;
  return copy;
}

/** Collect the contracted ids from `start` down to the next kept node. */
function contract(start: SessionTreeNode, keep: Set<SessionTreeNode>): {
  node: SessionTreeNode | null;
  ids: string[];
  preview?: BranchPreview;
} {
  let node = start;
  const ids: string[] = [];
  const seen = new Set<SessionTreeNode>();
  // Keep the LAST message preview seen in the chain: it is only used when the
  // surviving node is not itself a message (e.g. an auto-title `session_info`
  // entry appended after the final reply), and a branch row must describe the
  // tip of that branch, exactly like a message leaf does.
  let preview = previewFor(node.entry);
  while (!keep.has(node) && node.children.length === 1) {
    if (seen.has(node)) return { node: null, ids, preview };
    seen.add(node);
    ids.push(node.entry.id);
    node = node.children[0];
    preview = previewFor(node.entry) ?? preview;
  }
  if (!keep.has(node)) return { node: null, ids, preview };
  return { node, ids, preview };
}

/** Keep roots + branch points + leaves; contract single-child chains. Never mutates input. */
export function projectTreeForResponse(nodes: SessionTreeNode[]): SessionTreeNode[] {
  if (nodes.length === 0) return [];
  const roots = new Set(nodes);
  const keep = new Set<SessionTreeNode>();
  const seen = new Set<SessionTreeNode>();
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    if (roots.has(node) || node.children.length !== 1) keep.add(node);
    for (const child of node.children) stack.push(child);
  }

  const out = nodes.map((node) => cloneNode(node, []));
  const queue = nodes.map((src, index) => ({ src, dst: out[index], depth: 1 }));
  while (queue.length > 0) {
    const { src, dst, depth } = queue.pop()!;
    for (const start of src.children) {
      const { node, ids, preview } = contract(start, keep);
      if (!node) continue; // defensive: a chain always ends on a leaf
      const projected = cloneNode(node, ids, ids.length > 0 ? preview : undefined);
      dst.children.push(projected);
      if (depth >= MAX_PROJECTED_TREE_DEPTH) {
        // Flatten the remainder instead of emitting a tree the renderer would
        // have to walk recursively without a bound.
        const pending = [...node.children];
        const visited = new Set<SessionTreeNode>();
        while (pending.length > 0) {
          const child = pending.shift()!;
          if (visited.has(child)) continue;
          visited.add(child);
          const contracted = contract(child, keep);
          if (!contracted.node) continue;
          projected.children.push(cloneNode(
            contracted.node,
            contracted.ids,
            contracted.ids.length > 0 ? contracted.preview : undefined,
          ));
          pending.push(...contracted.node.children);
        }
      } else {
        queue.push({ src: node, dst: projected, depth: depth + 1 });
      }
    }
  }
  return out;
}
