/**
 * In-memory tree cache.
 *
 * Design (adapted from annodex / hello-halo artifact-cache.service.ts):
 * - dirCache:  Map<dirPath, TreeNode[]>   — ordered children per directory
 * - pathIndex: Map<path, TreeNode>        — O(1) lookup by absolute path
 * - loadedDirs: Set<dirPath>              — directories we've already fetched
 * - revision: number                       — bump to signal "data changed"
 *
 * All mutations happen IN PLACE on the Maps/Sets. The revision counter
 * signals React to re-evaluate derived data (flat list, virtualizer range).
 * This avoids deep-cloning the entire tree on every update.
 */

import type { TreeNode } from "./types";

export interface TreeCache {
  dirCache: Map<string, TreeNode[]>;
  pathIndex: Map<string, TreeNode>;
  loadedDirs: Set<string>;
  revision: number;
  workspaceRoot: string;
}

export function createTreeCache(workspaceRoot: string): TreeCache {
  return {
    dirCache: new Map(),
    pathIndex: new Map(),
    loadedDirs: new Set(),
    revision: 0,
    workspaceRoot,
  };
}

/** Index every node in the array into pathIndex (non-recursive) */
export function indexNodes(nodes: TreeNode[], index: Map<string, TreeNode>): void {
  for (const node of nodes) {
    index.set(node.path, node);
  }
}

/** Remove a node and its entire expanded subtree from the index */
export function removeSubtreeFromIndex(node: TreeNode, index: Map<string, TreeNode>): void {
  index.delete(node.path);
  if (node.children) {
    for (const child of node.children) {
      removeSubtreeFromIndex(child, index);
    }
  }
}

/**
 * Merge incoming children with existing children.
 *
 * Preserves:
 * - node identity (children that already exist keep their children/childrenLoaded)
 * - react key stability
 *
 * Removes deleted nodes from pathIndex.
 */
export function mergeChildren(
  incoming: TreeNode[],
  existing: TreeNode[] | undefined,
  index: Map<string, TreeNode>,
): TreeNode[] {
  const existingByPath = new Map<string, TreeNode>();
  if (existing) {
    for (const n of existing) {
      existingByPath.set(n.path, n);
    }
  }

  // Remove deleted nodes from index
  if (existing) {
    const incomingPaths = new Set(incoming.map((n) => n.path));
    for (const node of existing) {
      if (!incomingPaths.has(node.path)) {
        removeSubtreeFromIndex(node, index);
      }
    }
  }

  return incoming.map((node) => {
    const prev = existingByPath.get(node.path);
    if (prev) {
      // Preserve id for virtualizer key stability
      node.id = prev.id;
      // Preserve expanded state
      if (prev.childrenLoaded && prev.children) {
        node.children = prev.children;
        node.childrenLoaded = true;
      } else if (prev.childrenLoaded && !prev.children) {
        // It was loaded but empty — keep loaded flag
        node.childrenLoaded = true;
      }
    }
    index.set(node.path, node);
    return node;
  });
}

/** Set children for a directory in the cache, merging with existing */
export function setDirChildren(
  cache: TreeCache,
  dirPath: string,
  children: TreeNode[],
): void {
  const existing = cache.dirCache.get(dirPath);
  const merged = mergeChildren(children, existing, cache.pathIndex);
  cache.dirCache.set(dirPath, merged);
  cache.loadedDirs.add(dirPath);
}

/** Add/update a single node in its parent directory */
export function upsertNodeInParent(
  cache: TreeCache,
  parentPath: string,
  node: TreeNode,
): void {
  const siblings = cache.dirCache.get(parentPath);
  if (!siblings) return;

  const idx = siblings.findIndex((n) => n.path === node.path);
  if (idx !== -1) {
    // Preserve expanded state
    const existing = siblings[idx];
    if (existing.type === "folder" && node.type === "folder") {
      (node as TreeNode).children = existing.children;
      (node as TreeNode).childrenLoaded = existing.childrenLoaded;
    }
    siblings[idx] = node;
  } else {
    siblings.push(node);
    siblings.sort(sortTreeNodes);
  }
  cache.pathIndex.set(node.path, node);
}

/** Remove a node from its parent directory and the index */
export function removeNodeFromParent(
  cache: TreeCache,
  parentPath: string,
  nodePath: string,
): void {
  const siblings = cache.dirCache.get(parentPath);
  if (siblings) {
    cache.dirCache.set(
      parentPath,
      siblings.filter((n) => n.path !== nodePath),
    );
  }
  const node = cache.pathIndex.get(nodePath);
  if (node) {
    removeSubtreeFromIndex(node, cache.pathIndex);
  }
  // If it was a directory, clean up its entries from dirCache and loadedDirs
  cache.dirCache.delete(nodePath);
  cache.loadedDirs.delete(nodePath);
}

/** Clear the entire cache */
export function clearCache(cache: TreeCache): void {
  cache.dirCache.clear();
  cache.pathIndex.clear();
  cache.loadedDirs.clear();
}

/** Sort: folders first, then alphabetical by name */
export function sortTreeNodes(a: TreeNode, b: TreeNode): number {
  if (a.type === "folder" && b.type !== "folder") return -1;
  if (a.type !== "folder" && b.type === "folder") return 1;
  return a.name.localeCompare(b.name);
}

/** Get parent directory path from a file path */
export function getParentPath(filePath: string): string {
  const lastSep = Math.max(
    filePath.lastIndexOf("/"),
    filePath.lastIndexOf("\\"),
  );
  return lastSep > 0 ? filePath.slice(0, lastSep) : filePath;
}

// Secondary directories that should be visually dimmed
const DIMMED_DIR_NAMES = new Set([
  "node_modules", "vendor", "venv", ".venv", "Pods",
  "dist", "build", "out", "target", ".output", "bin", "obj",
  ".next", ".nuxt", ".cache", ".turbo", ".parcel-cache",
  ".git", ".svn", ".hg",
  ".idea", ".vscode", ".vs",
  "coverage", ".nyc_output", "__pycache__", ".pytest_cache",
  ".mypy_cache", ".tox",
  "logs", "tmp", "temp",
  ".annodex-uploads",
]);

/** Returns true if the node represents a secondary/utility directory */
export function isDimmed(name: string): boolean {
  if (name.startsWith(".")) return true;
  return DIMMED_DIR_NAMES.has(name);
}

/**
 * Apply watcher tree-update payload to the cache.
 * Only updates directories that are already loaded (tracked in loadedDirs).
 * Unloaded directories are skipped — they'll be fetched fresh on next expand.
 */
export interface DirChildrenPayload {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
}

export function applyWatchDirs(
  cache: TreeCache,
  updatedDirs: Array<{ dirPath: string; children: DirChildrenPayload[] }>,
): boolean {
  let changed = false;

  for (const { dirPath, children } of updatedDirs) {
    // Only update directories already tracked in cache
    if (!cache.loadedDirs.has(dirPath)) continue;

    const nodes: TreeNode[] = children.map((c) => {
      const fullPath = dirPath === cache.workspaceRoot
        ? `${cache.workspaceRoot}/${c.name}`
        : `${dirPath}/${c.name}`;
      return {
        id: fullPath,
        name: c.name,
        path: fullPath,
        relativePath: fullPath.startsWith(cache.workspaceRoot + "/")
          ? fullPath.slice(cache.workspaceRoot.length + 1)
          : c.name,
        type: c.isDir ? "folder" : "file",
        extension: c.isDir ? "" : (c.name.includes(".") ? c.name.split(".").pop()?.toLowerCase() ?? "" : ""),
        size: c.size,
        modified: c.modified,
        depth: 0,
        children: c.isDir ? [] : undefined,
        childrenLoaded: !c.isDir,
      };
    });
    nodes.sort(sortTreeNodes);

    const existing = cache.dirCache.get(dirPath);
    const merged = mergeChildren(nodes, existing, cache.pathIndex);
    cache.dirCache.set(dirPath, merged);
    changed = true;
  }

  return changed;
}
