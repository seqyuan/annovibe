/**
 * useFileOps — file operation helpers for the tree.
 *
 * Creates, renames, and deletes files/folders via the API.
 * Returns success/failure so the caller can update the cache optimistically.
 */

"use client";

import { useCallback } from "react";

export interface FileOpsResult {
  success: boolean;
  error?: string;
  resolvedPath?: string;
}

export function useFileOps(cwd: string) {
  const createFile = useCallback(
    async (parentPath: string, name: string): Promise<FileOpsResult> => {
      try {
        const fullPath =
          parentPath === cwd
            ? `${cwd}/${name}`
            : `${parentPath}/${name}`;
        const res = await fetch("/api/file-tree/write", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: fullPath, content: "" }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { success: false, error: (data as { error?: string }).error ?? `HTTP ${res.status}` };
        }
        return { success: true, resolvedPath: fullPath };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    },
    [cwd],
  );

  const createFolder = useCallback(
    async (parentPath: string, name: string): Promise<FileOpsResult> => {
      try {
        const fullPath =
          parentPath === cwd
            ? `${cwd}/${name}`
            : `${parentPath}/${name}`;
        const res = await fetch("/api/file-tree/mkdir", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: fullPath }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { success: false, error: (data as { error?: string }).error ?? `HTTP ${res.status}` };
        }
        return { success: true, resolvedPath: fullPath };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    },
    [cwd],
  );

  const renameFile = useCallback(
    async (oldPath: string, newName: string): Promise<FileOpsResult> => {
      try {
        const lastSep = Math.max(
          oldPath.lastIndexOf("/"),
          oldPath.lastIndexOf("\\"),
        );
        const parentPath = lastSep > 0 ? oldPath.slice(0, lastSep) : cwd;
        const newPath = `${parentPath}/${newName}`;
        const res = await fetch("/api/file-tree/rename", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ oldPath, newPath }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { success: false, error: (data as { error?: string }).error ?? `HTTP ${res.status}` };
        }
        return { success: true, resolvedPath: newPath };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    },
    [cwd],
  );

  const deleteFile = useCallback(
    async (targetPath: string): Promise<FileOpsResult> => {
      try {
        const res = await fetch("/api/file-tree/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: targetPath }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { success: false, error: (data as { error?: string }).error ?? `HTTP ${res.status}` };
        }
        return { success: true, resolvedPath: targetPath };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    },
    [],
  );

  const moveFile = useCallback(
    async (oldPath: string, newParentPath: string): Promise<FileOpsResult> => {
      try {
        const name = oldPath.slice(
          Math.max(oldPath.lastIndexOf("/"), oldPath.lastIndexOf("\\")) + 1,
        );
        const newPath = `${newParentPath}/${name}`;
        const res = await fetch("/api/file-tree/rename", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ oldPath, newPath }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { success: false, error: (data as { error?: string }).error ?? `HTTP ${res.status}` };
        }
        return { success: true, resolvedPath: newPath };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    },
    [],
  );

  const revealInFinder = useCallback(
    async (targetPath: string): Promise<void> => {
      try {
        await fetch("/api/file-tree/reveal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: targetPath }),
        });
      } catch {
        // ignore reveal failures
      }
    },
    [],
  );

  return {
    createFile,
    createFolder,
    renameFile,
    deleteFile,
    moveFile,
    revealInFinder,
  };
}
