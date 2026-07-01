"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";

type PlotKernelLanguage = "python" | "r";

export interface WorkbenchRuntimeKernel {
  pid: number;
  ppid: number;
  rssBytes: number;
  language: PlotKernelLanguage;
  command: string;
  cwd: string | null;
  sessionId: string | null;
  lastActivity: string | null;
  source: "process";
}

export interface WorkbenchRuntimeStatus {
  totalBytes: number;
  currentSessionBytes: number;
  kernels: WorkbenchRuntimeKernel[];
  projects: Record<string, number>;
  generatedAt: string;
  precision: "process";
}

interface Props {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  status: WorkbenchRuntimeStatus | null;
  error?: string | null;
  currentSessionId?: string | null;
  currentCwd?: string | null;
  idleTimeoutLabel: string;
  busyPid?: number | null;
  onClose: () => void;
  onRefresh: () => void;
  onReleaseKernels: (kernels: WorkbenchRuntimeKernel[]) => void;
  onOpenSettings: () => void;
  onOpenStatus?: () => void;
}

interface PositionedBox {
  top: number;
  left: number;
}

interface RuntimeGroup {
  id: string;
  kind: "session" | "process";
  sessionId: string | null;
  cwd: string | null;
  kernels: WorkbenchRuntimeKernel[];
  totalBytes: number;
  lastActivity: string | null;
}

interface RuntimeSection {
  id: string;
  title: string;
  subtitle: string;
  groups: RuntimeGroup[];
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0.0G";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}M`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}G`;
}

function shortPath(path: string | null | undefined): string {
  if (!path) return "-";
  const trimmed = path.replace(/\/+$/, "");
  const homeShort = trimmed.replace(/^\/(?:Users|home)\/[^/]+/, "~");
  if (homeShort.length <= 44) return homeShort;
  const parts = homeShort.split("/").filter(Boolean);
  if (parts.length <= 2) return homeShort;
  return `${homeShort.startsWith("/") ? "/" : ""}${parts[0]}/.../${parts[parts.length - 1]}`;
}

function projectName(path: string | null | undefined): string {
  if (!path) return "Unknown project";
  const parts = path.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

function sessionLabel(sessionId: string | null): string {
  return sessionId ? sessionId.slice(0, 8) : "untracked";
}

function latestActivity(kernels: WorkbenchRuntimeKernel[]): string | null {
  let latest = 0;
  for (const kernel of kernels) {
    if (!kernel.lastActivity) continue;
    const time = new Date(kernel.lastActivity).getTime();
    if (Number.isFinite(time)) latest = Math.max(latest, time);
  }
  return latest > 0 ? new Date(latest).toISOString() : null;
}

function activityLabel(value: string | null): string {
  if (!value) return "activity unknown";
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "activity unknown";
  const elapsed = Math.max(0, Date.now() - time);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return "active now";
  if (minutes < 60) return `${minutes}m idle`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h idle`;
  return `${Math.floor(hours / 24)}d idle`;
}

function languageLabel(language: PlotKernelLanguage): string {
  return language === "r" ? "R" : "Python";
}

function groupLanguageLabel(kernels: WorkbenchRuntimeKernel[]): string {
  const languages = [...new Set(kernels.map((kernel) => languageLabel(kernel.language)))];
  return languages.join(" + ");
}

function isSameCwd(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

function sortGroups(groups: RuntimeGroup[]): RuntimeGroup[] {
  return [...groups].sort((a, b) => b.totalBytes - a.totalBytes || a.id.localeCompare(b.id));
}

function buildGroups(kernels: WorkbenchRuntimeKernel[]): RuntimeGroup[] {
  const buckets = new Map<string, WorkbenchRuntimeKernel[]>();
  for (const kernel of kernels) {
    const key = kernel.sessionId ? `session:${kernel.sessionId}` : `process:${kernel.pid}`;
    buckets.set(key, [...(buckets.get(key) ?? []), kernel]);
  }

  return [...buckets.entries()].map(([id, groupKernels]) => ({
    id,
    kind: groupKernels[0]?.sessionId ? "session" : "process",
    sessionId: groupKernels[0]?.sessionId ?? null,
    cwd: groupKernels[0]?.cwd ?? null,
    kernels: groupKernels,
    totalBytes: groupKernels.reduce((sum, kernel) => sum + kernel.rssBytes, 0),
    lastActivity: latestActivity(groupKernels),
  }));
}

function buildSections(
  kernels: WorkbenchRuntimeKernel[],
  currentSessionId?: string | null,
  currentCwd?: string | null,
): RuntimeSection[] {
  const current: RuntimeGroup[] = [];
  const thisProject: RuntimeGroup[] = [];
  const otherProjects: RuntimeGroup[] = [];
  const untracked: RuntimeGroup[] = [];

  for (const group of buildGroups(kernels)) {
    if (currentSessionId && group.sessionId === currentSessionId) {
      current.push(group);
    } else if (group.kind === "process") {
      untracked.push(group);
    } else if (currentCwd && isSameCwd(group.cwd, currentCwd)) {
      thisProject.push(group);
    } else {
      otherProjects.push(group);
    }
  }

  return [
    { id: "current", title: "Current session", subtitle: `${formatBytes(current.reduce((sum, item) => sum + item.totalBytes, 0))} retained`, groups: sortGroups(current) },
    { id: "project", title: "Other sessions in this project", subtitle: `${thisProject.length} session${thisProject.length === 1 ? "" : "s"}`, groups: sortGroups(thisProject) },
    { id: "other", title: "Other projects", subtitle: `${formatBytes(otherProjects.reduce((sum, item) => sum + item.totalBytes, 0))}`, groups: sortGroups(otherProjects) },
    { id: "untracked", title: "Unattributed", subtitle: `${untracked.length} process${untracked.length === 1 ? "" : "es"}`, groups: sortGroups(untracked) },
  ].filter((section) => section.groups.length > 0);
}

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 640px)");
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  return isMobile;
}

function usePopoverPosition(anchorRef: RefObject<HTMLButtonElement | null>, open: boolean, isMobile: boolean): PositionedBox {
  const [position, setPosition] = useState<PositionedBox>({ top: 56, left: 12 });

  useEffect(() => {
    if (!open || isMobile || typeof window === "undefined") return;
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(620, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const top = Math.min(rect.bottom + 8, window.innerHeight - 120);
      setPosition({ top, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, isMobile, open]);

  return position;
}

const quietButton: React.CSSProperties = {
  height: 28,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 600,
  whiteSpace: "nowrap",
};

const releaseButton: React.CSSProperties = {
  ...quietButton,
  color: "#ef4444",
  border: "1px solid rgba(239,68,68,0.35)",
  background: "rgba(239,68,68,0.08)",
};

export function WorkbenchRuntimePopover({
  open,
  anchorRef,
  status,
  error,
  currentSessionId,
  currentCwd,
  idleTimeoutLabel,
  busyPid,
  onClose,
  onRefresh,
  onReleaseKernels,
  onOpenSettings,
  onOpenStatus,
}: Props) {
  const isMobile = useIsMobile();
  const position = usePopoverPosition(anchorRef, open, isMobile);
  const kernels = useMemo(() => status?.kernels ?? [], [status?.kernels]);
  const groups = useMemo(() => buildGroups(kernels), [kernels]);
  const sections = useMemo(() => buildSections(kernels, currentSessionId, currentCwd), [currentCwd, currentSessionId, kernels]);
  const totalBytes = status?.totalBytes ?? 0;
  const currentBytes = status?.currentSessionBytes ?? 0;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const panelStyle: React.CSSProperties = isMobile
    ? {
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        maxHeight: "82dvh",
        borderRadius: "12px 12px 0 0",
      }
    : {
        position: "fixed",
        top: position.top,
        left: position.left,
        width: "min(620px, calc(100vw - 24px))",
        maxHeight: "min(680px, calc(100vh - 72px))",
        borderRadius: 10,
      };

  return (
    <div
      onMouseDown={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900,
        background: isMobile ? "rgba(0,0,0,0.34)" : "transparent",
      }}
    >
      <div
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal={isMobile ? "true" : "false"}
        aria-label="Workbench runtime"
        style={{
          ...panelStyle,
          overflow: "hidden",
          border: "1px solid var(--border)",
          background: "var(--bg)",
          boxShadow: "0 18px 60px rgba(0,0,0,0.26)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, fontWeight: 750, color: "var(--text)" }}>Workbench Runtime</span>
                <span style={{ fontSize: 11, color: currentBytes > 0 ? "var(--accent)" : "var(--text-dim)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
                  {formatBytes(currentBytes)} current / {formatBytes(totalBytes)} total
                </span>
              </div>
              <div style={{ marginTop: 4, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11, color: "var(--text-dim)" }}>
                <span>{groups.length} session{groups.length === 1 ? "" : "s"}</span>
                <span>{kernels.length} kernel{kernels.length === 1 ? "" : "s"}</span>
                <span>idle timeout {idleTimeoutLabel}</span>
                {status?.generatedAt && <span>updated {new Date(status.generatedAt).toLocaleTimeString()}</span>}
              </div>
            </div>
            <button type="button" onClick={onClose} title="Close" aria-label="Close" style={{ ...quietButton, width: 28, padding: 0, fontSize: 18, lineHeight: 1 }}>
              x
            </button>
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 7, flexWrap: "wrap" }}>
            <button type="button" onClick={onRefresh} style={quietButton}>Refresh</button>
            {onOpenStatus && <button type="button" onClick={onOpenStatus} style={quietButton}>Open Status</button>}
            <button type="button" onClick={onOpenSettings} style={quietButton}>Runtime Settings</button>
          </div>
          {error && (
            <div style={{ marginTop: 9, border: "1px solid rgba(248,113,113,0.25)", borderRadius: 7, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11, lineHeight: 1.45, padding: "7px 8px" }}>
              {error}
            </div>
          )}
        </div>

        <div style={{ overflow: "auto", padding: 10 }}>
          {sections.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
              No active Workbench runtime.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {sections.map((section) => (
                <section key={section.id}>
                  <div style={{ marginBottom: 7, display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 750, color: "var(--text)" }}>{section.title}</div>
                    <div style={{ fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>{section.subtitle}</div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    {section.groups.map((group) => {
                      const isCurrent = !!currentSessionId && group.sessionId === currentSessionId;
                      const isBusy = group.kernels.some((kernel) => busyPid === kernel.pid);
                      const pids = group.kernels.map((kernel) => kernel.pid).join(", ");
                      return (
                        <div
                          key={group.id}
                          style={{
                            display: "grid",
                            gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1fr) auto",
                            gap: isMobile ? 9 : 12,
                            alignItems: "center",
                            border: `1px solid ${isCurrent ? "rgba(37,99,235,0.42)" : "var(--border)"}`,
                            borderRadius: 8,
                            background: isCurrent ? "var(--bg-selected)" : "var(--bg-panel)",
                            padding: 10,
                          }}
                        >
                          <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 10 }}>
                            <span style={{
                              minWidth: 42,
                              height: 28,
                              padding: "0 7px",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              borderRadius: 6,
                              border: "1px solid rgba(37,99,235,0.28)",
                              background: "rgba(37,99,235,0.08)",
                              color: "var(--accent)",
                              fontSize: 11,
                              fontWeight: 800,
                              fontFamily: "var(--font-mono)",
                              flexShrink: 0,
                            }}>
                              {groupLanguageLabel(group.kernels)}
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
                                <span style={{ fontSize: 15, fontWeight: 760, color: isCurrent ? "var(--accent)" : "var(--text)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
                                  {formatBytes(group.totalBytes)}
                                </span>
                                <span style={{ fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={group.sessionId ?? undefined}>
                                  {isCurrent ? "Current session" : group.kind === "session" ? `Session ${sessionLabel(group.sessionId)}` : "Unattributed kernel"}
                                </span>
                              </div>
                              <div style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 8, minWidth: 0, color: "var(--text-dim)", fontSize: 11 }}>
                                <span title={group.cwd ?? undefined} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {projectName(group.cwd)}
                                </span>
                                <span title={`pid ${pids}`} style={{ flexShrink: 0 }}>pid {pids}</span>
                                <span style={{ flexShrink: 0 }}>{activityLabel(group.lastActivity)}</span>
                              </div>
                              <div title={group.cwd ?? undefined} style={{ marginTop: 3, color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {shortPath(group.cwd)}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const confirmed = window.confirm("Release this Workbench runtime?\n\nWarm variables and loaded data will be cleared. Saved files and chat history stay.");
                              if (confirmed) onReleaseKernels(group.kernels);
                            }}
                            disabled={isBusy}
                            title="Release this Workbench runtime"
                            style={{
                              ...releaseButton,
                              justifySelf: isMobile ? "stretch" : "end",
                              opacity: isBusy ? 0.55 : 1,
                              cursor: isBusy ? "not-allowed" : "pointer",
                            }}
                          >
                            {isBusy ? "Releasing..." : "Release"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
