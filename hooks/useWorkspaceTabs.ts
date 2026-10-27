"use client";

import { useCallback, useRef, useState } from "react";
import type { Tab } from "@/components/TabBar";
import type { FileViewerState } from "@/lib/file-viewer-state";
import {
  FILES_TAB_ID,
  activeTabAfterClose,
  withTab,
  withoutTab,
} from "@/lib/workspace-tab-model";

/**
 * File tabs for the right panel: open (deduped by path), close, viewer state,
 * and whether the panel is visible. Pure transitions live in
 * `lib/workspace-tab-model.ts` so they can be unit tested without a DOM.
 *
 * Returned callbacks are identity-stable: they are used in render props and
 * effects downstream.
 */
export function useWorkspaceTabs() {
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>(FILES_TAB_ID);
  const [isOpen, setIsOpen] = useState(false);
  const fileTabsRef = useRef<Tab[]>(fileTabs);
  fileTabsRef.current = fileTabs;

  const openFileTab = useCallback((filePath: string, fileName: string) => {
    const tabId = `file:${filePath}`;
    setFileTabs((prev) => withTab(prev, { id: tabId, label: fileName, filePath }));
    setActiveTabId(tabId);
    setIsOpen(true);
  }, []);

  const closeTab = useCallback((tabId: string) => {
    if (tabId === FILES_TAB_ID) return;
    const current = fileTabsRef.current;
    setFileTabs((prev) => withoutTab(prev, tabId));
    setActiveTabId((active) => activeTabAfterClose(current, tabId, active));
  }, []);

  const updateViewerState = useCallback((tabId: string, state: FileViewerState) => {
    setFileTabs((prev) => prev.map((tab) => {
      if (tab.id !== tabId) return tab;
      const current = tab.viewerState;
      if (
        current
        && current.scrollTop === state.scrollTop
        && current.previewMode === state.previewMode
        && current.viewMode === state.viewMode
        && current.wrapLines === state.wrapLines
      ) return tab;
      return { ...tab, viewerState: state };
    }));
  }, []);

  const openToolsTab = useCallback(() => {
    setActiveTabId("tools");
    setIsOpen(true);
  }, []);

  return {
    fileTabs,
    activeTabId,
    isOpen,
    setActiveTabId,
    setIsOpen,
    openFileTab,
    closeTab,
    openToolsTab,
    updateViewerState,
  };
}
