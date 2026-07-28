/**
 * FileExplorer — virtualized file tree with in-memory cache.
 *
 * Key improvements over the original recursive approach:
 * - In-memory cache with O(1) lookups (useTreeStore)
 * - Manual virtual scrolling (only render visible rows)
 * - Right-click context menu (rename, delete, copy path, reveal, @mention, @explore)
 * - Keyboard shortcuts (F2 rename, Delete, arrow navigation)
 * - Dimmed secondary directories
 * - File operations via useFileOps + API endpoints
 * - Preserved: drag-and-drop upload, @mention, @explore (h5ad)
 */

"use client";

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import { TreeNode as TreeNodeRow } from "./file-tree/TreeNode";
import { TreeContextMenu, type ContextMenuAction } from "./file-tree/TreeContextMenu";
import { useTreeStore } from "./file-tree/useTreeStore";
import { useFileOps } from "./file-tree/hooks/useFileOps";
import { encodeFilePathForApi, getRelativeFilePath } from "@/lib/file-paths";
import type { TreeNode, FlatNode } from "./file-tree/types";

// --- Upload types ---
type UploadPhase = "uploading" | "success" | "warning" | "error";

interface UploadState {
  phase: UploadPhase;
  targetPath: string;
  fileCount: number;
  loaded: number;
  total: number;
  message: string;
  details?: string[];
}

interface UploadResponse {
  error?: string;
  uploaded?: Array<{ originalName: string; name: string; path: string; size: number }>;
  failed?: Array<{ name: string; error: string }>;
}

// --- Props ---
interface Props {
  cwd: string;
  onOpenFile: (filePath: string, fileName: string) => void;
  onExploreFile?: (filePath: string, fileName: string) => void;
  refreshKey?: number;
  onAtMention?: (relativePath: string) => void;
  searchQuery?: string;
  watchEnabled?: boolean;
}

// --- Constants ---
const ROW_HEIGHT = 26;
const OVERSCAN = 10;

// --- Helpers ---
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

function getTargetLabel(targetPath: string, cwd: string): string {
  return targetPath === cwd ? "." : getRelativeFilePath(targetPath, cwd);
}

function hasDraggedFiles(dataTransfer: DataTransfer): boolean {
  if (Array.from(dataTransfer.types).includes("Files")) return true;
  return Array.from(dataTransfer.items).some((item) => item.kind === "file");
}

function getDroppedFiles(dataTransfer: DataTransfer): File[] {
  return Array.from(dataTransfer.files).filter((file) => !!file.name);
}

function nodeMatchesSearch(node: TreeNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (node.name.toLowerCase().includes(q)) return true;
  return (node.children ?? []).some((child) => nodeMatchesSearch(child, q));
}

function isH5adFile(name: string): boolean {
  return name.toLowerCase().endsWith(".h5ad");
}

function flattenSearchResults(
  nodes: TreeNode[],
  query: string,
  depth: number,
): FlatNode[] {
  const q = query.trim().toLowerCase();
  const result: FlatNode[] = [];
  for (const node of nodes) {
    const nameMatches = node.name.toLowerCase().includes(q);
    const childrenMatch = (node.children ?? []).some((c) => nodeMatchesSearch(c, q));
    if (nameMatches || childrenMatch) {
      result.push({ node, depth, isExpanded: true });
      if (node.children && childrenMatch) {
        result.push(
          ...flattenSearchResults(node.children, query, depth + 1),
        );
      }
    }
  }
  return result;
}

// --- Component ---
export function FileExplorer({
  cwd,
  onOpenFile,
  onExploreFile,
  refreshKey,
  onAtMention,
  searchQuery = "",
  watchEnabled = true,
}: Props) {
  const store = useTreeStore();
  const fileOps = useFileOps(cwd);

  // Refs
  const containerRef = useRef<HTMLDivElement>(null);
  const prevCwdRef = useRef<string | null>(null);
  const uploadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragDepthRef = useRef(0);

  // State
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploadTargetPath, setUploadTargetPath] = useState<string | null>(null);
  const [uploadState, setUploadState] = useState<UploadState | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    targetPath: string;
  } | null>(null);
  const [focusIndex, setFocusIndex] = useState(-1);
  const [notification, setNotification] = useState<string | null>(null);
  const [documentVisible, setDocumentVisible] = useState(false);

  const searching = searchQuery.trim().length > 0;

  useEffect(() => {
    const syncVisibility = () => setDocumentVisible(document.visibilityState !== "hidden");
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  // Initialize load
  useEffect(() => {
    const cwdChanged = prevCwdRef.current !== cwd;
    prevCwdRef.current = cwd;

    if (cwdChanged) {
      store.loadRoot(cwd);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, store.loadRoot]);

  // Handle refreshKey changes
  useEffect(() => {
    if (refreshKey !== undefined) {
      store.refresh(cwd);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // Cleanup upload timer
  useEffect(() => {
    return () => {
      if (uploadTimerRef.current) clearTimeout(uploadTimerRef.current);
    };
  }, []);

  // SSE: real-time file watcher connection
  useEffect(() => {
    if (!cwd || !watchEnabled || !documentVisible) return;

    const es = new EventSource(`/api/file-watch?cwd=${encodeURIComponent(cwd)}`);

    es.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as {
          updatedDirs: Array<{ dirPath: string; children: Array<{ name: string; isDir: boolean; size: number; modified: string }> }>;
        };
        if (payload.updatedDirs?.length > 0) {
          store.applyWatcherEvent(payload.updatedDirs);
        }
      } catch {
        // ignore malformed events
      }
    };

    es.onerror = () => {
      // EventSource will auto-reconnect
    };

    return () => {
      es.close();
    };
  }, [cwd, documentVisible, store.applyWatcherEvent, watchEnabled]);

  // Auto-hide notification
  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => setNotification(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  // --- Computed flat node list ---
  const visibleNodes = (() => {
    if (searching) {
      const cache = store.getChildren(store.workspaceRoot);
      if (!cache) return [];
      return flattenSearchResults(cache, searchQuery, 0);
    }
    return store.flatNodes;
  })();

  // --- Virtual scrolling ---
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerHeight(entry.contentRect.height);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const virtualItems = useMemo(() => {
    const totalHeight = visibleNodes.length * ROW_HEIGHT;
    const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const endIndex = Math.min(
      visibleNodes.length,
      Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + OVERSCAN,
    );

    const items: Array<{ index: number; top: number }> = [];
    for (let i = startIndex; i < endIndex; i++) {
      items.push({ index: i, top: i * ROW_HEIGHT });
    }

    return { items, totalHeight, startIndex };
  }, [visibleNodes, scrollTop, containerHeight]);

  // --- Click handlers ---
  const handleNodeClick = useCallback(
    (path: string, isDir: boolean) => {
      if (isDir) {
        store.toggleExpand(path);
      } else {
        const node = store.getNode(path);
        if (node) {
          onOpenFile(path, node.name);
        }
      }
      store.select(path);
      setFocusIndex(visibleNodes.findIndex((n) => n.node.path === path));
    },
    [store, onOpenFile, visibleNodes],
  );

  const handleNodeDoubleClick = useCallback(
    (path: string) => {
      const node = store.getNode(path);
      if (node && node.type === "file") {
        onOpenFile(path, node.name);
      }
    },
    [store, onOpenFile],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, path: string) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, targetPath: path });
      store.select(path);
      setFocusIndex(visibleNodes.findIndex((n) => n.node.path === path));
    },
    [store, visibleNodes],
  );

  // --- Context menu actions ---
  const contextMenuActions = useMemo((): ContextMenuAction[] => {
    if (!contextMenu) return [];
    const node = store.getNode(contextMenu.targetPath);
    if (!node) return [];

    const actions: ContextMenuAction[] = [
      {
        label: node.type === "folder" ? "Expand / Collapse" : "Open",
        shortcut: node.type === "folder" ? "→" : "Enter",
        onClick: () => handleNodeClick(node.path, node.type === "folder"),
      },
    ];

    // @explore for h5ad files
    if (onExploreFile && node.type === "file" && isH5adFile(node.name)) {
      actions.push({
        label: "Explore H5AD",
        shortcut: "@explore",
        onClick: () => onExploreFile(node.path, node.name),
      });
    }

    if (onAtMention) {
      actions.push({
        label: "Mention in Chat",
        shortcut: "@",
        onClick: () => onAtMention(getRelativeFilePath(node.path, cwd)),
      });
    }

    actions.push({ label: "", onClick: () => {}, separator: true });

    actions.push({
      label: "Rename",
      shortcut: "F2",
      onClick: () => store.startRename(node.path),
    });

    actions.push({
      label: "Delete",
      shortcut: "Del",
      onClick: async () => {
        const confirmed = window.confirm(
          `Are you sure you want to delete "${node.name}"?`,
        );
        if (!confirmed) return;
        const result = await fileOps.deleteFile(node.path);
        if (result.success) {
          store.onFileDeleted(node.path);
          setNotification(`Deleted "${node.name}"`);
        } else if (result.error) {
          setNotification(result.error);
        }
      },
      danger: true,
    });

    actions.push({ label: "", onClick: () => {}, separator: true });

    actions.push({
      label: "Copy Path",
      onClick: () => {
        navigator.clipboard.writeText(node.path).catch(() => {});
        setNotification("Copied path");
      },
    });

    actions.push({
      label: "Copy Relative Path",
      onClick: () => {
        const rel = getRelativeFilePath(node.path, cwd);
        navigator.clipboard.writeText(rel).catch(() => {});
        setNotification("Copied relative path");
      },
    });

    actions.push({
      label: "Reveal in Finder",
      onClick: () => fileOps.revealInFinder(node.path),
    });

    return actions;
  }, [contextMenu, store, fileOps, handleNodeClick, onAtMention, onExploreFile, cwd]);

  // --- Rename handler ---
  const handleRenameSubmit = useCallback(
    async (path: string, newName: string) => {
      store.stopRename();
      const node = store.getNode(path);
      if (!node || newName === node.name) return;

      const result = await fileOps.renameFile(path, newName);
      if (result.success && result.resolvedPath) {
        store.onFileRenamed(path, result.resolvedPath, newName);
        setNotification(`Renamed to "${newName}"`);
      } else if (result.error) {
        setNotification(result.error);
      }
    },
    [store, fileOps],
  );

  // --- New file / folder ---
  const handleNewFile = useCallback(async () => {
    const selectedNodes = [...store.selectedPaths]
      .map((p) => store.getNode(p))
      .filter(Boolean) as TreeNode[];
    const targetFolder =
      selectedNodes.find((n) => n.type === "folder")?.path ?? cwd;

    const name = `untitled.txt`;
    const result = await fileOps.createFile(targetFolder, name);
    if (result.success && result.resolvedPath) {
      const newNode: TreeNode = {
        id: result.resolvedPath,
        name,
        path: result.resolvedPath,
        relativePath: getRelativeFilePath(result.resolvedPath, cwd),
        type: "file",
        extension: "txt",
        depth: 0,
        childrenLoaded: true,
        isOptimistic: true,
      };
      store.onFileCreated(targetFolder, newNode);
      if (!store.expandedPaths.has(targetFolder)) {
        store.toggleExpand(targetFolder);
      }
      setTimeout(() => store.startRename(result.resolvedPath!), 50);
    } else if (result.error) {
      setNotification(result.error);
    }
  }, [store, fileOps, cwd]);

  const handleNewFolder = useCallback(async () => {
    const selectedNodes = [...store.selectedPaths]
      .map((p) => store.getNode(p))
      .filter(Boolean) as TreeNode[];
    const targetFolder =
      selectedNodes.find((n) => n.type === "folder")?.path ?? cwd;

    const name = `new-folder`;
    const result = await fileOps.createFolder(targetFolder, name);
    if (result.success && result.resolvedPath) {
      const newNode: TreeNode = {
        id: result.resolvedPath,
        name,
        path: result.resolvedPath,
        relativePath: getRelativeFilePath(result.resolvedPath, cwd),
        type: "folder",
        extension: "",
        depth: 0,
        children: [],
        childrenLoaded: true,
        isOptimistic: true,
      };
      store.onFileCreated(targetFolder, newNode);
      if (!store.expandedPaths.has(targetFolder)) {
        store.toggleExpand(targetFolder);
      }
      setTimeout(() => store.startRename(result.resolvedPath!), 50);
    } else if (result.error) {
      setNotification(result.error);
    }
  }, [store, fileOps, cwd]);

  // --- Keyboard shortcuts ---
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIndex((prev) => Math.min(prev + 1, visibleNodes.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIndex((prev) => Math.max(prev - 1, 0));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const node = visibleNodes[focusIndex]?.node;
        if (node?.type === "folder" && !store.expandedPaths.has(node.path)) {
          store.toggleExpand(node.path);
          store.select(node.path);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const node = visibleNodes[focusIndex]?.node;
        if (node?.type === "folder" && store.expandedPaths.has(node.path)) {
          store.toggleExpand(node.path);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const node = visibleNodes[focusIndex]?.node;
        if (node) {
          handleNodeClick(node.path, node.type === "folder");
        }
      } else if (e.key === "F2") {
        e.preventDefault();
        const node = visibleNodes[focusIndex]?.node;
        if (node) {
          store.select(node.path);
          store.startRename(node.path);
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        const node = visibleNodes[focusIndex]?.node;
        if (node) {
          const confirmed = window.confirm(
            `Delete "${node.name}"?`,
          );
          if (confirmed) {
            fileOps.deleteFile(node.path).then((result) => {
              if (result.success) {
                store.onFileDeleted(node.path);
                setNotification(`Deleted "${node.name}"`);
              }
            });
          }
        }
      }
    },
    [visibleNodes, focusIndex, store, handleNodeClick, fileOps],
  );

  // Scroll focused node into view
  useEffect(() => {
    if (focusIndex >= 0 && containerRef.current) {
      const targetTop = focusIndex * ROW_HEIGHT;
      const { scrollTop: st, clientHeight: ch } = containerRef.current;
      if (targetTop < st || targetTop > st + ch - ROW_HEIGHT) {
        containerRef.current.scrollTop = Math.max(
          0,
          targetTop - Math.floor(ch / 2),
        );
      }
    }
  }, [focusIndex]);

  // --- Drag-and-drop upload ---
  const scheduleUploadNoticeClear = useCallback(() => {
    if (uploadTimerRef.current) clearTimeout(uploadTimerRef.current);
    uploadTimerRef.current = setTimeout(() => setUploadState(null), 5000);
  }, []);

  const uploadFiles = useCallback(
    (files: File[], targetPath: string) => {
      if (files.length === 0) return;

      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      if (uploadTimerRef.current) clearTimeout(uploadTimerRef.current);
      const total = files.reduce((sum, file) => sum + file.size, 0);
      const targetLabel = getTargetLabel(targetPath, cwd);
      setUploadTargetPath(targetPath);
      setUploadState({
        phase: "uploading",
        targetPath,
        fileCount: files.length,
        loaded: 0,
        total,
        message: `Uploading ${files.length} file${files.length === 1 ? "" : "s"} to ${targetLabel}`,
      });

      const formData = new FormData();
      files.forEach((file) => formData.append("files", file, file.name));

      const xhr = new XMLHttpRequest();
      const encoded = encodeFilePathForApi(targetPath);
      xhr.open("POST", `/api/files/${encoded}?type=upload`);

      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return;
        setUploadState((prev) =>
          prev
            ? {
                ...prev,
                loaded: event.loaded,
                total: event.total,
              }
            : prev,
        );
      };

      xhr.onload = () => {
        setUploadTargetPath(null);
        let data: UploadResponse = {};
        try {
          data = JSON.parse(xhr.responseText) as UploadResponse;
        } catch {
          data = {};
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          const uploaded = data.uploaded ?? [];
          const failed = data.failed ?? [];
          const renamed = uploaded.filter(
            (item) => item.name !== item.originalName,
          );
          const details = [
            ...renamed
              .slice(0, 3)
              .map((item) => `${item.originalName} saved as ${item.name}`),
            ...failed
              .slice(0, 3)
              .map((item) => `${item.name}: ${item.error}`),
          ];
          setUploadState({
            phase: failed.length > 0 ? "warning" : "success",
            targetPath,
            fileCount: files.length,
            loaded: total,
            total,
            message:
              failed.length > 0
                ? `Uploaded ${uploaded.length}, ${failed.length} failed`
                : `Uploaded ${uploaded.length} file${
                    uploaded.length === 1 ? "" : "s"
                  } to ${targetLabel}`,
            details,
          });
          store.invalidateDir(targetPath);
          if (store.expandedPaths.has(targetPath)) {
            store.loadChildren(targetPath);
          }
          scheduleUploadNoticeClear();
        } else {
          const message = data.error ?? `Upload failed (HTTP ${xhr.status})`;
          setUploadState({
            phase: "error",
            targetPath,
            fileCount: files.length,
            loaded: 0,
            total,
            message,
          });
          scheduleUploadNoticeClear();
        }
      };

      xhr.onerror = () => {
        setUploadTargetPath(null);
        setUploadState({
          phase: "error",
          targetPath,
          fileCount: files.length,
          loaded: 0,
          total,
          message: "Upload failed due to a network error",
        });
        scheduleUploadNoticeClear();
      };

      xhr.onabort = () => {
        setUploadTargetPath(null);
        setUploadState({
          phase: "error",
          targetPath,
          fileCount: files.length,
          loaded: 0,
          total,
          message: "Upload canceled",
        });
        scheduleUploadNoticeClear();
      };

      xhr.send(formData);
    },
    [cwd, store, scheduleUploadNoticeClear],
  );

  // Frame-level drop handlers
  const handleFrameDragEnter = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingFiles(true);
    },
    [],
  );

  const handleFrameDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [],
  );

  const handleFrameDragLeave = useCallback(() => {
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    }
  }, []);

  const handleFrameDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      const files = getDroppedFiles(event.dataTransfer);
      if (files.length > 0) uploadFiles(files, cwd);
    },
    [cwd, uploadFiles],
  );

  // Node-level drop (for directories)
  const handleNodeDrop = useCallback(
    (targetPath: string) => (event: React.DragEvent) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const files = getDroppedFiles(event.dataTransfer);
      if (files.length > 0) {
        uploadFiles(files, targetPath);
        if (!store.expandedPaths.has(targetPath)) {
          store.toggleExpand(targetPath);
        }
      }
    },
    [uploadFiles, store],
  );

  // --- Upload progress colors ---
  const progress = uploadState && uploadState.total > 0
    ? Math.max(0, Math.min(100, Math.round((uploadState.loaded / uploadState.total) * 100)))
    : uploadState?.phase === "uploading" ? 8 : 100;
  const statusColor = uploadState?.phase === "success"
    ? "#22c55e"
    : uploadState?.phase === "warning"
      ? "#f59e0b"
      : uploadState?.phase === "error"
        ? "#ef4444"
        : "var(--accent)";

  // --- Render ---
  if (store.loadFailed) {
    return (
      <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>
        Could not load files
      </div>
    );
  }

  return (
    <div
      onDragEnter={handleFrameDragEnter}
      onDragOver={handleFrameDragOver}
      onDragLeave={handleFrameDragLeave}
      onDrop={handleFrameDrop}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        outline: isDraggingFiles
          ? "1px solid rgba(37,99,235,0.45)"
          : "none",
        outlineOffset: -1,
        background: isDraggingFiles
          ? "rgba(37,99,235,0.04)"
          : undefined,
        transition: "background 0.12s, outline-color 0.12s",
      }}
    >
      {/* Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          padding: "4px 6px",
          borderBottom: "1px solid var(--border)",
          flexShrink: 0,
          minHeight: 30,
        }}
      >
        <button
          onClick={handleNewFile}
          title="New File"
          style={toolbarButtonStyle}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="12" y1="18" x2="12" y2="12" />
            <line x1="9" y1="15" x2="15" y2="15" />
          </svg>
        </button>
        <button
          onClick={handleNewFolder}
          title="New Folder"
          style={toolbarButtonStyle}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            <line x1="12" y1="11" x2="12" y2="17" />
            <line x1="9" y1="14" x2="15" y2="14" />
          </svg>
        </button>
        <button
          onClick={() => store.refresh(cwd)}
          title="Refresh"
          style={toolbarButtonStyle}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
        </button>
        <button
          onClick={() => {
            store.deselectAll();
          }}
          title="Collapse All"
          style={toolbarButtonStyle}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <polyline points="4 14 10 14 10 20" />
            <polyline points="20 10 14 10 14 4" />
            <line x1="14" y1="10" x2="21" y2="3" />
            <line x1="3" y1="21" x2="10" y2="14" />
          </svg>
        </button>
        <div style={{ flex: 1 }} />
        <span
          style={{
            fontSize: 10,
            color: "var(--text-dim)",
            paddingRight: 4,
          }}
        >
          {visibleNodes.length} items
        </span>
      </div>

      {/* Notification bar */}
      {notification && (
        <div
          style={{
            padding: "4px 10px",
            fontSize: 11,
            color: "var(--text)",
            background: "var(--bg-selected)",
            borderBottom: "1px solid var(--border)",
          }}
        >
          {notification}
        </div>
      )}

      {/* Virtual tree */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        style={{
          flex: 1,
          overflow: "auto",
          position: "relative",
        }}
      >
        {!store.hasLoaded ? (
          <div
            style={{
              padding: "8px 12px",
              fontSize: 11,
              color: "var(--text-dim)",
            }}
          >
            Loading files...
          </div>
        ) : visibleNodes.length === 0 ? (
          <div
            style={{
              padding: "8px 12px",
              fontSize: 11,
              color: "var(--text-dim)",
            }}
          >
            {searching ? "No matching files" : "No files found"}
          </div>
        ) : (
          <div style={{ height: virtualItems.totalHeight, position: "relative" }}>
            {virtualItems.items.map((item: { index: number; top: number }) => {
              const { index, top } = item;
              const { node, depth, isExpanded } = visibleNodes[index];
              const isFocused = index === focusIndex;
              return (
                <div
                  key={node.id}
                  style={{
                    position: "absolute",
                    top,
                    left: 0,
                    right: 0,
                    height: ROW_HEIGHT,
                    outline: isFocused ? "1px solid var(--accent)" : "none",
                    outlineOffset: -1,
                    borderRadius: 4,
                  }}
                >
                  <TreeNodeRow
                    node={node}
                    depth={depth}
                    isExpanded={isExpanded}
                    isLoading={store.loadingPaths.has(node.path)}
                    isSelected={store.selectedPaths.has(node.path)}
                    isRenaming={store.renamingPath === node.path}
                    isUploadTarget={uploadTargetPath === node.path}
                    onClick={handleNodeClick}
                    onDoubleClick={handleNodeDoubleClick}
                    onContextMenu={handleContextMenu}
                    onRenameSubmit={handleRenameSubmit}
                    onRenameCancel={() => store.stopRename()}
                    onDrop={
                      node.type === "folder"
                        ? handleNodeDrop(node.path)
                        : undefined
                    }
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* Drag overlay */}
        {isDraggingFiles && (
          <div
            style={{
              pointerEvents: "none",
              position: "absolute",
              inset: 6,
              top: 0,
              border: "1px dashed rgba(37,99,235,0.62)",
              borderRadius: 8,
              background: "rgba(37,99,235,0.07)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 2,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "7px 10px",
                border: "1px solid var(--border)",
                borderRadius: 6,
                background: "var(--bg-panel)",
                color: "var(--text)",
                fontSize: 12,
                boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              Drop to upload into {getTargetLabel(cwd, cwd)}
            </div>
          </div>
        )}
      </div>

      {/* Upload progress bar */}
      {uploadState && (
        <div
          style={{
            margin: "6px",
            padding: "7px 8px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            background: "var(--bg-panel)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              minWidth: 0,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: statusColor,
                flexShrink: 0,
              }}
            />
            <span
              title={uploadState.message}
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--text)",
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {uploadState.message}
            </span>
            <span
              style={{
                color: "var(--text-dim)",
                fontSize: 10,
                flexShrink: 0,
              }}
            >
              {uploadState.phase === "uploading"
                ? `${progress}%`
                : formatBytes(uploadState.total)}
            </span>
          </div>
          <div
            style={{
              marginTop: 6,
              height: 3,
              borderRadius: 999,
              background: "var(--bg)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${progress}%`,
                height: "100%",
                borderRadius: 999,
                background: statusColor,
                transition: "width 0.15s ease",
              }}
            />
          </div>
          {uploadState.details && uploadState.details.length > 0 && (
            <div style={{ marginTop: 5, display: "grid", gap: 2 }}>
              {uploadState.details.map((detail) => (
                <div
                  key={detail}
                  title={detail}
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: "var(--text-dim)",
                    fontSize: 10,
                  }}
                >
                  {detail}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Context menu (portal) */}
      {contextMenu && (
        <TreeContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          actions={contextMenuActions}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

const toolbarButtonStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  border: "none",
  borderRadius: 4,
  background: "transparent",
  color: "var(--text-dim)",
  cursor: "pointer",
  flexShrink: 0,
  transition: "background 0.08s, color 0.08s",
};
