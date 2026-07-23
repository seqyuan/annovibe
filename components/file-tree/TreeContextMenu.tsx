/**
 * TreeContextMenu — right-click context menu for file tree nodes.
 *
 * Actions: Open/Expand, Rename, Delete, Copy Path, Copy Relative Path,
 * @mention in Chat, Reveal in Finder, @explore (h5ad).
 */

"use client";

import React, { useEffect, useRef } from "react";

export interface ContextMenuAction {
  label: string;
  shortcut?: string;
  onClick: () => void;
  separator?: boolean;
  danger?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  actions: ContextMenuAction[];
  onClose: () => void;
}

export function TreeContextMenu({ x, y, actions, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [adjustedX, setAdjustedX] = React.useState(x);
  const [adjustedY, setAdjustedY] = React.useState(y);

  // Adjust position to stay within viewport
  useEffect(() => {
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect();
      let ax = x;
      let ay = y;
      if (ax + rect.width > window.innerWidth - 8) {
        ax = window.innerWidth - rect.width - 8;
      }
      if (ay + rect.height > window.innerHeight - 8) {
        ay = window.innerHeight - rect.height - 8;
      }
      setAdjustedX(ax);
      setAdjustedY(ay);
    }
  }, [x, y]);

  // Close on outside click or Escape
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handle);
      document.addEventListener("keydown", handleKey);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handle);
      document.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  if (actions.length === 0) return null;

  return (
    <div
      ref={ref}
      style={{
        position: "fixed",
        left: adjustedX,
        top: adjustedY,
        zIndex: 1000,
        minWidth: 190,
        padding: "4px 0",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
        fontSize: 12,
      }}
    >
      {actions.map((action, i) => (
        <React.Fragment key={i}>
          {action.separator && i > 0 && (
            <div
              style={{
                height: 1,
                margin: "4px 8px",
                background: "var(--border)",
              }}
            />
          )}
          <div
            onClick={(e) => {
              e.stopPropagation();
              action.onClick();
              onClose();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "6px 12px",
              cursor: "pointer",
              color: action.danger ? "#ef4444" : "var(--text)",
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.background =
                "var(--bg-hover)";
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background =
                "transparent";
            }}
          >
            <span>{action.label}</span>
            {action.shortcut && (
              <span
                style={{
                  marginLeft: 24,
                  fontSize: 10,
                  color: "var(--text-dim)",
                }}
              >
                {action.shortcut}
              </span>
            )}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}
