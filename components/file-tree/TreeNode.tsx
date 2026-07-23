/**
 * TreeNode — single memo'd tree row.
 *
 * Renders one row: expand arrow, folder/file icon, name, and optional
 * loading spinner. Supports click, double-click, right-click, and drag-drop.
 * Dimmed styling for secondary directories.
 */

"use client";

import React, { useCallback } from "react";
import type { TreeNode as TreeNodeType } from "./types";
import { isDimmed } from "./cache";
import { getFileIcon, FolderIcon } from "@/components/FileIcons";

interface TreeNodeProps {
  node: TreeNodeType;
  depth: number;
  isExpanded: boolean;
  isLoading: boolean;
  isSelected: boolean;
  isRenaming: boolean;
  isUploadTarget: boolean;
  onClick: (path: string, isDir: boolean) => void;
  onDoubleClick: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, path: string) => void;
  onRenameSubmit: (path: string, newName: string) => void;
  onRenameCancel: () => void;
  onDragEnter?: (e: React.DragEvent) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
}

export const TreeNode = React.memo(function TreeNode({
  node,
  depth,
  isExpanded,
  isLoading,
  isSelected,
  isRenaming,
  isUploadTarget,
  onClick,
  onDoubleClick,
  onContextMenu,
  onRenameSubmit,
  onRenameCancel,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
}: TreeNodeProps) {
  const dimmed = isDimmed(node.name);
  const [hovered, setHovered] = React.useState(false);
  const [renameValue, setRenameValue] = React.useState(node.name);
  const renameInputRef = React.useRef<HTMLInputElement>(null);

  // Focus rename input when entering rename mode
  React.useEffect(() => {
    if (isRenaming && renameInputRef.current) {
      const dotIdx = node.name.lastIndexOf(".");
      if (node.type === "file" && dotIdx > 0) {
        renameInputRef.current.setSelectionRange(0, dotIdx);
      } else {
        renameInputRef.current.select();
      }
      renameInputRef.current.focus();
    }
  }, [isRenaming, node.name, node.type]);

  const handleClick = useCallback(() => {
    if (!isRenaming) {
      onClick(node.path, node.type === "folder");
    }
  }, [isRenaming, node.path, node.type, onClick]);

  const handleDoubleClick = useCallback(() => {
    if (!isRenaming) {
      onDoubleClick(node.path);
    }
  }, [isRenaming, node.path, onDoubleClick]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!isRenaming) {
        onContextMenu(e, node.path);
      }
    },
    [isRenaming, node.path, onContextMenu],
  );

  const handleRenameKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const trimmed = renameValue.trim();
        if (trimmed && trimmed !== node.name) {
          onRenameSubmit(node.path, trimmed);
        } else {
          onRenameCancel();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        onRenameCancel();
      }
    },
    [renameValue, node.name, node.path, onRenameSubmit, onRenameCancel],
  );

  const handleRenameBlur = useCallback(() => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== node.name) {
      onRenameSubmit(node.path, trimmed);
    } else {
      onRenameCancel();
    }
  }, [renameValue, node.name, node.path, onRenameSubmit, onRenameCancel]);

  // Compute colors
  const bgColor = isUploadTarget
    ? "rgba(37,99,235,0.14)"
    : isSelected
      ? "var(--bg-selected)"
      : hovered
        ? "var(--bg-hover)"
        : "transparent";
  const textColor = dimmed ? "var(--text-dim)" : "var(--text)";
  const textOpacity = dimmed ? 0.65 : 1;

  return (
    <div
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8 + depth * 14,
        paddingRight: 8,
        height: 26,
        cursor: "pointer",
        background: bgColor,
        outline: isUploadTarget
          ? "1px solid rgba(37,99,235,0.42)"
          : "none",
        outlineOffset: -1,
        borderRadius: 4,
        userSelect: "none",
        transition: "background 0.08s",
        opacity: textOpacity,
      }}
    >
      {/* Expand arrow */}
      {node.type === "folder" ? (
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="var(--text-dim)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            flexShrink: 0,
            transform: isExpanded ? "rotate(90deg)" : "none",
            transition: "transform 0.1s",
          }}
        >
          <polyline points="3 2 7 5 3 8" />
        </svg>
      ) : (
        <span style={{ width: 10, flexShrink: 0 }} />
      )}

      {/* Loading spinner */}
      {isLoading ? (
        <span style={{ flexShrink: 0, width: 14, height: 14, display: "flex", alignItems: "center" }}>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="var(--text-dim)"
            strokeWidth="2"
            strokeLinecap="round"
            style={{ animation: "spin 1s linear infinite" }}
          >
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        </span>
      ) : (
        <span
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
          }}
        >
          {node.type === "folder" ? (
            <FolderIcon size={14} open={isExpanded} />
          ) : (
            getFileIcon(node.name, 14)
          )}
        </span>
      )}

      {/* Name or rename input */}
      {isRenaming ? (
        <input
          ref={renameInputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={handleRenameKeyDown}
          onBlur={handleRenameBlur}
          style={{
            flex: 1,
            minWidth: 0,
            height: 22,
            padding: "0 4px",
            fontSize: 12,
            fontFamily: "inherit",
            color: "var(--text)",
            background: "var(--bg-input, var(--bg))",
            border: "1px solid var(--accent)",
            borderRadius: 3,
            outline: "none",
          }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        />
      ) : (
        <span
          style={{
            fontSize: 12,
            color: textColor,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
          }}
          title={node.path}
        >
          {node.name}
        </span>
      )}
    </div>
  );
});
