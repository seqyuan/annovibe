"use client";

import type { RefObject } from "react";
import type { SessionInfo } from "@/lib/types";

interface Props {
  editingTitle: boolean;
  selectedSession: SessionInfo | null;
  titleDraft: string;
  titleInputRef: RefObject<HTMLInputElement | null>;
  onTitleDraftChange: (value: string) => void;
  onTitleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onSaveTitle: () => void;
  onStartTitleEdit: () => void;
  topBarSessionTitle: string;
  showChat: boolean;
  topBarProjectName: string;
  topBarCwd: string;
}

/** Session title (inline rename) plus the project crumb. */
export function SessionTitleEditor({
  editingTitle,
  selectedSession,
  titleDraft,
  titleInputRef,
  onTitleDraftChange,
  onTitleKeyDown,
  onSaveTitle,
  onStartTitleEdit,
  topBarSessionTitle,
  showChat,
  topBarProjectName,
  topBarCwd,
}: Props) {
  return (

          <div className="topbar-title-area" style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
            <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 6 }}>
              {editingTitle && selectedSession ? (
                <input
                  ref={titleInputRef}
                  value={titleDraft}
                  onChange={(e) => onTitleDraftChange(e.target.value)}
                  onKeyDown={onTitleKeyDown}
                  onBlur={() => void onSaveTitle()}
                  style={{
                    width: "min(360px, 34vw)",
                    height: 28,
                    boxSizing: "border-box",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    padding: "0 8px",
                    fontSize: 13,
                    fontWeight: 500,
                    outline: "none",
                  }}
                />
              ) : (
                <>
                  <div
                    className="topbar-session-title"
                    title={topBarSessionTitle}
                    style={{
                      minWidth: 0,
                      maxWidth: "min(420px, 36vw)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      color: showChat ? "var(--text)" : "var(--text-muted)",
                      fontSize: 14,
                      fontWeight: 600,
                      lineHeight: 1.2,
                    }}
                  >
                    {topBarSessionTitle}
                  </div>
                  {selectedSession && (
                    <button
                      type="button"
                      className="topbar-rename-button"
                      onClick={onStartTitleEdit}
                      title="Rename session"
                      style={{
                        width: 22,
                        height: 22,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 0,
                        border: "none",
                        borderRadius: 5,
                        background: "transparent",
                        color: "var(--text-dim)",
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  )}
                </>
              )}
            </div>
            {topBarProjectName && (
              <>
                <span className="topbar-project-crumb" style={{ color: "var(--text-dim)", fontSize: 12, flexShrink: 0 }}>/</span>
                <span
                  className="topbar-project-crumb"
                  title={topBarCwd || topBarProjectName}
                  style={{
                    minWidth: 0,
                    maxWidth: "min(280px, 24vw)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: "var(--text-muted)",
                    fontSize: 12,
                    lineHeight: 1.2,
                  }}
                >
                  {topBarProjectName}
                </span>
              </>
            )}
          </div>
  );
}
