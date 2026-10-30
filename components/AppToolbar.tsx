"use client";

import type { RefObject } from "react";
import type { SessionInfo } from "@/lib/types";
import { TopBarSessionStats } from "./TopBarSessionStats";
import { SessionTitleEditor } from "./SessionTitleEditor";
import { AutoTitleButton, type AutoNameStatus } from "./AutoTitleButton";

interface SessionStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

interface UpdateStatus {
  label: string;
  title: string;
}

interface Props {
  topBarRef: RefObject<HTMLDivElement | null>;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  showChat: boolean;
  isMobile: boolean;
  selectedSession: SessionInfo | null;
  editingTitle: boolean;
  titleDraft: string;
  titleInputRef: RefObject<HTMLInputElement | null>;
  onTitleDraftChange: (value: string) => void;
  onTitleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onSaveTitle: () => void;
  onStartTitleEdit: () => void;
  topBarSessionTitle: string;
  topBarProjectName: string;
  topBarCwd: string;
  autoNameStatus: AutoNameStatus;
  onAutoName: () => void;
  updateStatus: UpdateStatus | null;
  updateCommand: string;
  sessionStats: SessionStats | null;
  contextUsage: ContextUsage | null;
  /** 可选：当前系统提示原文，只给顶层栏的上下文面板做字符数粗估。 */
  systemPrompt?: string | null;
  generativeUI: boolean;
  onGenerativeUIToggle: () => void;
  isDark: boolean;
  onToggleTheme: (origin: { x: number; y: number }) => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
}

export function AppToolbar({
  topBarRef,
  sidebarOpen,
  onToggleSidebar,
  showChat,
  isMobile,
  selectedSession,
  editingTitle,
  titleDraft,
  titleInputRef,
  onTitleDraftChange,
  onTitleKeyDown,
  onSaveTitle,
  onStartTitleEdit,
  topBarSessionTitle,
  topBarProjectName,
  topBarCwd,
  autoNameStatus,
  onAutoName,
  updateStatus,
  updateCommand,
  sessionStats,
  contextUsage,
  systemPrompt,
  generativeUI,
  onGenerativeUIToggle,
  isDark,
  onToggleTheme,
  rightPanelOpen,
  onToggleRightPanel,
}: Props) {
  return (
        <div
          ref={topBarRef}
          className="app-topbar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
            borderBottom: "1px solid var(--border)",
            height: 48,
            padding: "0 8px",
            background: "var(--bg)",
          }}
        >
          <button
            className="topbar-sidebar-toggle"
            onClick={onToggleSidebar}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 32, padding: 0,
              background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
          >
            {sidebarOpen ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
          </button>

          <SessionTitleEditor
            editingTitle={editingTitle}
            selectedSession={selectedSession}
            titleDraft={titleDraft}
            titleInputRef={titleInputRef}
            onTitleDraftChange={onTitleDraftChange}
            onTitleKeyDown={onTitleKeyDown}
            onSaveTitle={onSaveTitle}
            onStartTitleEdit={onStartTitleEdit}
            topBarSessionTitle={topBarSessionTitle}
            showChat={showChat}
            topBarProjectName={topBarProjectName}
            topBarCwd={topBarCwd}
          />
          {showChat && !isMobile && (
            <div className="topbar-chat-tools" style={{ display: "flex", alignItems: "center", gap: 6, height: 28, flexShrink: 0 }}>
              {selectedSession && (
                <a
                  className="topbar-export-button"
                  href={`/api/sessions/${encodeURIComponent(selectedSession.id)}/export`}
                  download
                  title="Export session as HTML"
                  aria-label="Export session as HTML"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 28, height: 28,
                    color: "var(--text-muted)",
                    background: "var(--bg-panel)",
                    border: "1px solid var(--border)",
                    borderRadius: 7,
                    textDecoration: "none",
                    flexShrink: 0,
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </a>
              )}
              <AutoTitleButton
                selectedSession={selectedSession}
                autoNameStatus={autoNameStatus}
                onAutoName={onAutoName}
              />
            </div>
          )}
          {updateStatus && (
            <button
              type="button"
              className="topbar-update-button"
              title={updateStatus.title}
              onClick={() => navigator.clipboard?.writeText(updateCommand).catch(() => {})}
              style={{
                height: 28,
                padding: "0 9px",
                borderRadius: 7,
                border: "1px solid rgba(34,197,94,0.35)",
                background: "rgba(34,197,94,0.10)",
                color: "rgba(34,197,94,0.95)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 650,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {updateStatus.label}
            </button>
          )}
          {showChat && (sessionStats || contextUsage) && (
            <TopBarSessionStats sessionStats={sessionStats} contextUsage={contextUsage} systemPrompt={systemPrompt} />
          )}
          <button
            type="button"
            className="topbar-icon-button topbar-generate-ui-toggle"
            onClick={onGenerativeUIToggle}
            title={`生成式 UI: ${generativeUI ? "on" : "off"}`}
            aria-label={`生成式 UI: ${generativeUI ? "on" : "off"}`}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: generativeUI ? "var(--bg-selected)" : "var(--bg-panel)",
              border: `1px solid ${generativeUI ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
              borderRadius: 7,
              color: generativeUI ? "var(--accent)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = generativeUI ? "var(--accent)" : "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = generativeUI ? "var(--accent)" : "var(--text-muted)";
              e.currentTarget.style.background = generativeUI ? "var(--bg-selected)" : "var(--bg-panel)";
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <path d="M16 17h5" />
              <path d="M18.5 14.5v5" />
            </svg>
          </button>
          <button
            className="topbar-icon-button topbar-theme-toggle"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onToggleTheme({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
            }}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-pressed={isDark}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
          >
            {isDark ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          <button
            className="topbar-icon-button topbar-right-panel-toggle"
            onClick={onToggleRightPanel}
            title={rightPanelOpen ? "Hide right panel" : "Show right panel"}
            aria-label={rightPanelOpen ? "Hide right panel" : "Show right panel"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: rightPanelOpen ? "var(--bg-selected)" : "var(--bg-panel)",
              border: `1px solid ${rightPanelOpen ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
              borderRadius: 7,
              color: rightPanelOpen ? "var(--accent)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = rightPanelOpen ? "var(--accent)" : "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = rightPanelOpen ? "var(--accent)" : "var(--text-muted)";
              e.currentTarget.style.background = rightPanelOpen ? "var(--bg-selected)" : "var(--bg-panel)";
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>
  );
}
