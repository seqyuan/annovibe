"use client";

/**
 * Sidebar project switcher (trigger + dropdown + pin toggle).
 *
 * Extracted from SessionSidebar; the parent keeps open state so its
 * outside-click handler can close it.
 */

import { useState } from "react";
import type { RefObject } from "react";
import type { ProjectInfo } from "@/lib/types";
import { projectNameFromCwd, shortenCwd } from "@/lib/session-sidebar-model";

function ProjectPinButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={pinned ? "Unpin project" : "Pin project to sidebar"}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 32,
        height: "auto",
        padding: 0,
        border: "1px solid var(--border)",
        borderRadius: 7,
        background: pinned ? "rgba(234,179,8,0.12)" : "var(--bg-hover)",
        color: pinned ? "#ca8a04" : "var(--text-muted)",
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 17v5" />
        <path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" />
      </svg>
    </button>
  );
}

function ProjectSwitcherRow({ project, homeDir, isCurrent, onSelect, onTogglePinned }: {
  project: ProjectInfo;
  homeDir: string;
  isCurrent: boolean;
  onSelect: () => void;
  onTogglePinned: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const label = project.displayName || projectNameFromCwd(project.cwd, homeDir);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        background: isCurrent ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "none",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <span style={{ width: 10, marginLeft: 6, flexShrink: 0 }} />
      <button
        type="button"
        onClick={onSelect}
        title={project.cwd}
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "8px 10px 8px 0",
          background: "none",
          border: "none",
          color: isCurrent ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          fontSize: 11,
          fontFamily: "var(--font-mono)",
        }}
      >
        {isCurrent ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <polyline points="1.5 5 4 7.5 8.5 2.5" />
          </svg>
        ) : (
          <span style={{ width: 10, flexShrink: 0 }} />
        )}
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {label}
        </span>
        {!project.exists && <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>missing</span>}
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onTogglePinned();
        }}
        title="Pin to sidebar"
        tabIndex={hovered ? 0 : -1}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 28,
          height: 28,
          marginRight: 4,
          padding: 0,
          border: "none",
          borderRadius: 5,
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          flexShrink: 0,
          opacity: hovered ? 1 : 0,
          pointerEvents: hovered ? "auto" : "none",
        }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 17v5" />
          <path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" />
        </svg>
      </button>
    </div>
  );
}

export interface SidebarProjectSwitcherProps {
  dropdownRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  effectiveCwd: string | null;
  /** Display name of the current project, if the list knows it. */
  effectiveName: string | null;
  projects: ProjectInfo[];
  homeDir: string;
  onChooseProject: (cwd: string) => void;
  onTogglePinned: (cwd: string, pinned: boolean) => void;
}

export function SidebarProjectSwitcher({
  dropdownRef,
  open,
  onToggle,
  onClose,
  effectiveCwd,
  effectiveName,
  projects,
  homeDir,
  onChooseProject,
  onTogglePinned,
}: SidebarProjectSwitcherProps) {
  return (
      <div ref={dropdownRef} style={{ position: "relative", marginTop: 8, padding: "0 10px", display: "flex", alignItems: "stretch", gap: 4 }}>
  <button
    type="button"
    onClick={() => onToggle()}
    style={{
      flex: 1,
      minWidth: 0,
      display: "flex",
      alignItems: "center",
      gap: 6,
      padding: "6px 10px",
      background: effectiveCwd ? "var(--bg-hover)" : "rgba(37,99,235,0.06)",
      border: effectiveCwd ? "1px solid var(--border)" : "1px solid rgba(37,99,235,0.4)",
      borderRadius: 7,
      cursor: "pointer",
      fontSize: 12,
      color: "var(--text)",
      textAlign: "left",
    }}
    title={effectiveCwd ?? "Select project"}
    className="sidebar-project-trigger"
  >
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--accent)" }}>
      <path d="M1.5 5A1.5 1.5 0 0 1 3 3.5h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6.5L13.6 11A1.5 1.5 0 0 1 12.1 12.5H3A1.5 1.5 0 0 1 1.5 11V5Z" />
    </svg>
    <span
      style={{
        flex: 1,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        color: effectiveCwd ? "var(--text)" : "var(--text-dim)",
      }}
    >
      {effectiveCwd
        ? ((projects.find((p) => p.cwd === effectiveCwd)?.displayName) ?? effectiveName ?? shortenCwd(effectiveCwd, homeDir))
        : "Select project…"}
    </span>
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
      <polyline points="2 3.5 5 6.5 8 3.5" />
    </svg>
  </button>
  {effectiveCwd && (
    <ProjectPinButton
      pinned={projects.find((p) => p.cwd === effectiveCwd)?.pinned === true}
      onToggle={() => onTogglePinned(effectiveCwd, !(projects.find((p) => p.cwd === effectiveCwd)?.pinned === true))}
    />
  )}
  {open && (
    <div
      style={{
        position: "absolute",
        top: "calc(100% + 4px)",
        left: 10,
        right: 10,
        zIndex: 100,
        background: "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
        overflow: "hidden",
        maxHeight: 280,
        overflowY: "auto",
      }}
    >
      {projects.length === 0 && (
        <div style={{ padding: "10px 12px", color: "var(--text-dim)", fontSize: 11 }}>
          No projects yet
        </div>
      )}
      {projects.map((project) => {
        const isCurrent = project.cwd === effectiveCwd;
        return (
          <ProjectSwitcherRow
            key={project.cwd}
            project={project}
            homeDir={homeDir}
            isCurrent={isCurrent}
            onSelect={() => {
              onChooseProject(project.cwd);
              onClose();
            }}
            onTogglePinned={() => onTogglePinned(project.cwd, !(project.pinned === true))}
          />
        );
      })}
    </div>
  )}
</div>
  );
}
