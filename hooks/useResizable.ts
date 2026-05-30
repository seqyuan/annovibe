"use client";

import { useRef, useCallback, useEffect, useState } from "react";

interface UseResizableOptions {
  initialWidth: number;
  minWidth: number;
  maxWidth: number;
  storageKey: string;
  /** "left" = right panel (drag left to expand), "right" = left sidebar (drag right to expand) */
  direction?: "left" | "right";
}

/**
 * Hook for resizable panel width with localStorage persistence.
 * Returns width state plus delta-based resize actions for a drag handle.
 */
export function useResizable({ initialWidth, minWidth, maxWidth, storageKey, direction = "right" }: UseResizableOptions) {
  const [width, setWidth] = useState(initialWidth);
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(initialWidth);

  const applyWidth = useCallback((nextWidth: number) => {
    const newWidth = Math.max(minWidth, Math.min(maxWidth, nextWidth));
    setWidth(newWidth);
    widthRef.current = newWidth;
    document.documentElement.style.setProperty(storageKey, `${newWidth}px`);
  }, [minWidth, maxWidth, storageKey]);

  // Load persisted width and set CSS variable
  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const w = parseInt(stored, 10);
        if (!isNaN(w) && w >= minWidth && w <= maxWidth) {
          applyWidth(w);
          return;
        }
      }
    } catch { /* ignore */ }
    applyWidth(widthRef.current);
  }, [storageKey, minWidth, maxWidth, applyWidth]);

  const beginResize = useCallback(() => {
    setIsResizing(true);
  }, []);

  const resizeBy = useCallback((delta: number) => {
    const sign = direction === "left" ? -1 : 1;
    applyWidth(widthRef.current + delta * sign);
  }, [applyWidth, direction]);

  const endResize = useCallback(() => {
    setIsResizing(false);
    try { localStorage.setItem(storageKey, String(widthRef.current)); } catch { /* ignore */ }
  }, [storageKey]);

  return { beginResize, endResize, isResizing, resizeBy, width, widthRef };
}
