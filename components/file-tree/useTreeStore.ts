/**
 * useTreeStore — the single hook that owns the file tree cache and
 * orchestrates loading, expansion, and incremental updates.
 *
 * All cache mutations happen via the cache.ts helpers, which mutate
 * in place. A `revision` counter signals React to re-evaluate.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FileEntry, TreeNode, FlatNode } from "./types";
import type { DirChildrenPayload } from "./cache";
import {
  createTreeCache,
  setDirChildren,
  clearCache,
  removeNodeFromParent,
  upsertNodeInParent,
  sortTreeNodes,
  applyWatchDirs,
} from "./cache";
import { encodeFilePathForApi, joinFilePath, getRelativeFilePath } from "@/lib/file-paths";

export interface TreeStore {
  /** Revision counter — bump after every cache mutation */
  revision: number;
  /** The workspace root */
  workspaceRoot: string;
  /** Whether the initial load has completed */
  hasLoaded: boolean;
  /** Whether the initial load failed */
  loadFailed: boolean;
  /** Currently loading directory paths */
  loadingPaths: Set<string>;
  /** Expanded directory paths */
  expandedPaths: Set<string>;
  /** Set of selected node paths */
  selectedPaths: Set<string>;
  /** The path of the node being renamed (null = none) */
  renamingPath: string | null;

  /** Flat array of visible nodes (expanded tree → flat list) */
  flatNodes: FlatNode[];

  /** Load root directory entries */
  loadRoot: (cwd: string) => Promise<void>;
  /** Lazy-load children of a directory */
  loadChildren: (dirPath: string) => Promise<void>;
  /** Toggle expanded state */
  toggleExpand: (path: string) => void;
  /** Select a node */
  select: (path: string, multi?: boolean) => void;
  /** Deselect all */
  deselectAll: () => void;
  /** Start renaming a node */
  startRename: (path: string) => void;
  /** Stop renaming */
  stopRename: () => void;
  /** Force refresh the entire tree */
  refresh: (cwd: string) => Promise<void>;

  /** Look up a node by path */
  getNode: (path: string) => TreeNode | undefined;
  /** Get children of a directory from cache */
  getChildren: (dirPath: string) => TreeNode[] | undefined;

  /** Called after a file op (create/rename/delete) to update cache optimistically */
  onFileCreated: (parentPath: string, node: TreeNode) => void;
  onFileRenamed: (oldPath: string, newPath: string, newName: string) => void;
  onFileDeleted: (path: string) => void;
  /** Invalidate a dir so next expand re-fetches */
  invalidateDir: (dirPath: string) => void;
  /** Apply watcher events to the cache (SSE real-time update) */
  applyWatcherEvent: (updatedDirs: Array<{ dirPath: string; children: DirChildrenPayload[] }>) => void;
}

async function fetchEntries(dirPath: string): Promise<FileEntry[]> {
  const encoded = encodeFilePathForApi(dirPath);
  const res = await fetch(`/api/files/${encoded}?type=list`);
  if (!res.ok) return [];
  const data = (await res.json()) as { entries?: FileEntry[] };
  return data.entries ?? [];
}

function entryToTreeNode(
  entry: FileEntry,
  dirPath: string,
  cwd: string,
  depth: number,
): TreeNode {
  const fullPath = joinFilePath(dirPath, entry.name);
  return {
    id: fullPath,
    name: entry.name,
    path: fullPath,
    relativePath: getRelativeFilePath(fullPath, cwd),
    type: entry.isDir ? "folder" : "file",
    extension: entry.isDir
      ? ""
      : (entry.name.includes(".") ? entry.name.split(".").pop()?.toLowerCase() ?? "" : ""),
    size: entry.size,
    modified: entry.modified,
    depth,
    children: entry.isDir ? [] : undefined,
    childrenLoaded: !entry.isDir,
  };
}

/**
 * Flatten visible tree nodes into a renderable list.
 *
 * IMPORTANT: Children are looked up from dirCache, NOT from node.children.
 * This is because lazy-loading (loadChildren) stores children in the cache
 * but does not update the parent node's .children reference.
 */
function flattenTree(
  nodes: TreeNode[],
  expandedPaths: Set<string>,
  depth: number,
  dirCache: Map<string, TreeNode[]>,
): FlatNode[] {
  const result: FlatNode[] = [];
  for (const node of nodes) {
    const isExpanded = node.type === "folder" && expandedPaths.has(node.path);
    result.push({ node, depth, isExpanded });
    if (isExpanded) {
      const children = dirCache.get(node.path) ?? [];
      result.push(...flattenTree(children, expandedPaths, depth + 1, dirCache));
    }
  }
  return result;
}

export function useTreeStore(): TreeStore {
  const cacheRef = useRef(createTreeCache(""));
  const [revision, setRevision] = useState(0);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set());
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [flatNodes, setFlatNodes] = useState<FlatNode[]>([]);

  // Rebuild flat list whenever cache or expandedPaths change
  const rebuildFlat = useCallback(() => {
    const c = cacheRef.current;
    const roots = c.dirCache.get(c.workspaceRoot) ?? [];
    const flat = flattenTree(roots, expandedPaths, 0, c.dirCache);
    setFlatNodes(flat);
  }, [expandedPaths]);

  useEffect(() => {
    rebuildFlat();
  }, [revision, expandedPaths, rebuildFlat]);

  const loadRoot = useCallback(async (cwd: string) => {
    setHasLoaded(false);
    setLoadFailed(false);
    const cache = createTreeCache(cwd);
    cacheRef.current = cache;

    try {
      const entries = await fetchEntries(cwd);
      const nodes = entries.map((e) => entryToTreeNode(e, cwd, cwd, 0));
      nodes.sort(sortTreeNodes);
      setDirChildren(cache, cwd, nodes);
      setWorkspaceRoot(cwd);
      setHasLoaded(true);
      setRevision((r) => r + 1);
    } catch {
      setLoadFailed(true);
      setHasLoaded(true);
    }
  }, []);

  const loadChildren = useCallback(async (dirPath: string) => {
    const cache = cacheRef.current;
    if (cache.loadedDirs.has(dirPath)) return;

    setLoadingPaths((prev) => new Set(prev).add(dirPath));

    try {
      const entries = await fetchEntries(dirPath);
      const nodes = entries.map((e) =>
        entryToTreeNode(e, dirPath, cache.workspaceRoot, 0),
      );
      nodes.sort(sortTreeNodes);

      if (!cache.loadedDirs.has(dirPath)) {
        setDirChildren(cache, dirPath, nodes);
        setRevision((r) => r + 1);
      }
    } catch {
      // swallow
    } finally {
      setLoadingPaths((prev) => {
        const next = new Set(prev);
        next.delete(dirPath);
        return next;
      });
    }
  }, []);

  const toggleExpand = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
    const cache = cacheRef.current;
    if (!cache.loadedDirs.has(path)) {
      void loadChildren(path);
    }
  }, [loadChildren]);

  const select = useCallback((path: string, multi?: boolean) => {
    setSelectedPaths((prev) => {
      if (multi) {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      }
      return new Set([path]);
    });
  }, []);

  const deselectAll = useCallback(() => {
    setSelectedPaths(new Set());
  }, []);

  const startRename = useCallback((path: string) => {
    setRenamingPath(path);
  }, []);

  const stopRename = useCallback(() => {
    setRenamingPath(null);
  }, []);

  const refresh = useCallback(async (cwd: string) => {
    const cache = cacheRef.current;
    clearCache(cache);
    setExpandedPaths(new Set());
    await loadRoot(cwd);
  }, [loadRoot]);

  const getNode = useCallback(
    (path: string) => cacheRef.current.pathIndex.get(path),
    [],
  );

  const getChildren = useCallback(
    (dirPath: string) => cacheRef.current.dirCache.get(dirPath),
    [],
  );

  const onFileCreated = useCallback(
    (parentPath: string, node: TreeNode) => {
      const cache = cacheRef.current;
      upsertNodeInParent(cache, parentPath, node);
      setRevision((r) => r + 1);
    },
    [],
  );

  const onFileRenamed = useCallback(
    (oldPath: string, newPath: string, newName: string) => {
      const cache = cacheRef.current;
      const oldNode = cache.pathIndex.get(oldPath);
      if (!oldNode) return;

      const parentPath =
        cache.workspaceRoot === oldPath
          ? cache.workspaceRoot
          : oldPath.substring(
              0,
              Math.max(
                oldPath.lastIndexOf("/"),
                oldPath.lastIndexOf("\\"),
              ),
            );

      removeNodeFromParent(cache, parentPath, oldPath);

      const newNode: TreeNode = {
        ...oldNode,
        id: newPath,
        name: newName,
        path: newPath,
        relativePath: getRelativeFilePath(newPath, cache.workspaceRoot),
        extension: oldNode.type === "file" && newName.includes(".")
          ? (newName.split(".").pop()?.toLowerCase() ?? "")
          : "",
      };
      upsertNodeInParent(cache, parentPath, newNode);
      setRevision((r) => r + 1);
    },
    [],
  );

  const onFileDeleted = useCallback((path: string) => {
    const cache = cacheRef.current;
    const parentPath =
      cache.workspaceRoot === path
        ? cache.workspaceRoot
        : path.substring(
            0,
            Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")),
          );
    removeNodeFromParent(cache, parentPath, path);
    setRevision((r) => r + 1);
  }, []);

  const invalidateDir = useCallback((dirPath: string) => {
    const cache = cacheRef.current;
    cache.loadedDirs.delete(dirPath);
    cache.dirCache.delete(dirPath);
  }, []);

  const applyWatcherEvent = useCallback(
    (updatedDirs: Array<{ dirPath: string; children: DirChildrenPayload[] }>) => {
      const cache = cacheRef.current;
      if (applyWatchDirs(cache, updatedDirs)) {
        setRevision((r) => r + 1);
      }
    },
    [],
  );

  return {
    revision,
    workspaceRoot,
    hasLoaded,
    loadFailed,
    loadingPaths,
    expandedPaths,
    selectedPaths,
    renamingPath,
    flatNodes,
    loadRoot,
    loadChildren,
    toggleExpand,
    select,
    deselectAll,
    startRename,
    stopRename,
    refresh,
    getNode,
    getChildren,
    onFileCreated,
    onFileRenamed,
    onFileDeleted,
    invalidateDir,
    applyWatcherEvent,
  };
}
