"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { getFileName, getRelativeFilePath } from "@/lib/file-paths";
import type { SerializedExternalApp } from "@/lib/external-app-types";

type RuntimePhase = "idle" | "waiting_model" | "streaming" | "running_tools" | "compacting";

interface RuntimeSessionStatus {
  sessionId: string;
  sessionFile: string;
  cwd: string | null;
  busy: boolean;
  operations: string[];
  isStreaming: boolean;
  isCompacting: boolean;
  phase: RuntimePhase;
  model: { provider: string; id: string } | null;
  activeTools: Array<{ id: string; name: string }>;
  runStartedAt: string | null;
  firstModelEventAt: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
  uptimeMs: number | null;
  waitingForModelMs: number | null;
  pendingMessageCount: number | null;
  errorMessage: string | null;
}

interface RuntimeStatus {
  busy: boolean;
  activeSessions: number;
  busySessions: RuntimeSessionStatus[];
  sessions: RuntimeSessionStatus[];
}

interface MemoryStatusSummary {
  filePath: string;
  count: number;
  candidateCount: number;
  byType: Record<"fact" | "context" | "preference" | "decision" | "note", number>;
  recent: MemoryStatusItem[];
  topCandidates: MemoryStatusItem[];
}

interface MemoryStatusItem {
  id: string;
  content: string;
  timestamp: string;
  importance: number;
  memoryType: "fact" | "context" | "preference" | "decision" | "note";
  candidate: "none" | "spark" | "project_memory";
  promotedTo: Array<"memory">;
}

interface Props {
  refreshKey?: number;
  visibleAppId?: string | null;
  cwd?: string | null;
  onOpenApp: (app: SerializedExternalApp) => void;
  onAppChanged?: (app: SerializedExternalApp) => void;
  onAppsChanged?: (apps: SerializedExternalApp[]) => void;
  agentRuntimeExtra?: ReactNode;
}

function statusColor(status: SerializedExternalApp["status"]): string {
  if (status === "running") return "#22c55e";
  if (status === "starting") return "rgba(234,179,8,0.95)";
  if (status === "error") return "#ef4444";
  return "var(--text-dim)";
}

function phaseColor(phase: RuntimePhase): string {
  if (phase === "waiting_model") return "rgba(234,179,8,0.95)";
  if (phase === "running_tools") return "#38bdf8";
  if (phase === "streaming") return "#22c55e";
  if (phase === "compacting") return "#a78bfa";
  return "var(--text-dim)";
}

function phaseLabel(phase: RuntimePhase): string {
  if (phase === "waiting_model") return "waiting model";
  if (phase === "running_tools") return "running tools";
  if (phase === "streaming") return "streaming";
  if (phase === "compacting") return "compacting";
  return "idle";
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes)) return "-";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}M`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}G`;
}

function formatDuration(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "-";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function relativePath(app: SerializedExternalApp, cwd?: string | null): string {
  const base = cwd && app.filePath.startsWith(cwd) ? cwd : app.cwd;
  return getRelativeFilePath(app.filePath, base);
}

export function ToolsPanel({ refreshKey = 0, visibleAppId, cwd, onOpenApp, onAppChanged, onAppsChanged, agentRuntimeExtra }: Props) {
  const [apps, setApps] = useState<SerializedExternalApp[]>([]);
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [memory, setMemory] = useState<MemoryStatusSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [memoryActionError, setMemoryActionError] = useState<string | null>(null);
  const [busyMemoryAction, setBusyMemoryAction] = useState<string | null>(null);
  const [busyAppId, setBusyAppId] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [expandedLogs, setExpandedLogs] = useState<string | null>(null);

  const sortedApps = useMemo(() => {
    return [...apps].sort((a, b) => {
      const ar = a.running ? 1 : 0;
      const br = b.running ? 1 : 0;
      if (ar !== br) return br - ar;
      return Date.parse(b.lastActivity) - Date.parse(a.lastActivity);
    });
  }, [apps]);

  const loadApps = useCallback(async () => {
    try {
      const res = await fetch("/api/apps", { cache: "no-store" });
      const data = await res.json() as { apps?: SerializedExternalApp[]; error?: string };
      if (!res.ok || !Array.isArray(data.apps)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setApps(data.apps);
      onAppsChanged?.(data.apps);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [onAppsChanged]);

  const loadRuntime = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (cwd) params.set("cwd", cwd);
      const res = await fetch(`/api/agent/runtime${params.toString() ? `?${params}` : ""}`, { cache: "no-store" });
      const data = await res.json() as RuntimeStatus & { memory?: MemoryStatusSummary | null; error?: string };
      if (!res.ok || !Array.isArray(data.sessions)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setRuntime(data);
      setMemory(data.memory ?? null);
      setRuntimeError(null);
    } catch (err) {
      setRuntimeError(err instanceof Error ? err.message : String(err));
    }
  }, [cwd]);

  useEffect(() => {
    void loadApps();
    void loadRuntime();
  }, [loadApps, loadRuntime, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadApps();
      void loadRuntime();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadApps, loadRuntime]);

  const stopApp = useCallback(async (app: SerializedExternalApp) => {
    setBusyAppId(app.id);
    setError(null);
    try {
      const res = await fetch("/api/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", appId: app.id }),
      });
      const data = await res.json() as { app?: SerializedExternalApp; error?: string };
      if (!res.ok || !data.app) throw new Error(data.error ?? `HTTP ${res.status}`);
      setApps((prev) => prev.map((item) => item.id === data.app!.id ? data.app! : item));
      onAppChanged?.(data.app);
      await loadApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAppId(null);
    }
  }, [loadApps, onAppChanged]);

  const abortSession = useCallback(async (session: RuntimeSessionStatus) => {
    setBusySessionId(session.sessionId);
    setRuntimeError(null);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(session.sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "abort" }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadRuntime();
    } catch (err) {
      setRuntimeError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySessionId(null);
    }
  }, [loadRuntime]);

  const promoteMemory = useCallback(async (memoryId: string, target: "memory") => {
    if (!cwd) return;
    const actionId = `${memoryId}:${target}`;
    setBusyMemoryAction(actionId);
    setMemoryActionError(null);
    try {
      const res = await fetch("/api/memory/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, memoryId, target }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadRuntime();
    } catch (err) {
      setMemoryActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMemoryAction(null);
    }
  }, [cwd, loadRuntime]);

  const dismissCandidate = useCallback(async (memoryId: string) => {
    if (!cwd) return;
    const actionId = `dismiss:${memoryId}`;
    setBusyMemoryAction(actionId);
    setMemoryActionError(null);
    try {
      const res = await fetch("/api/memory/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, memoryId }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadRuntime();
    } catch (err) {
      setMemoryActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMemoryAction(null);
    }
  }, [cwd, loadRuntime]);

  const runningCount = apps.filter((app) => app.running).length;
  const totalBytes = apps.reduce((sum, app) => sum + (app.running ? app.rssBytes ?? 0 : 0), 0);
  const runtimeSessions = runtime?.sessions ?? [];
  const busySessions = runtimeSessions.filter((session) => session.busy);
  const waitingSessions = busySessions.filter((session) => session.phase === "waiting_model");

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)", overflow: "hidden" }}>
      <div style={{ padding: "10px 12px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Status</div>
            <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)" }}>
              {busySessions.length} agent running · {runningCount} explore · {formatBytes(totalBytes)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => { void loadApps(); void loadRuntime(); }}
            style={buttonStyle}
            title="Refresh status"
          >
            Refresh
          </button>
        </div>
        {error && (
          <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11 }}>
            {error}
          </div>
        )}
        {runtimeError && (
          <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11 }}>
            {runtimeError}
          </div>
        )}
        {memoryActionError && (
          <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11 }}>
            {memoryActionError}
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflow: "auto", padding: 10 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <section>
            <SectionHeader
              title="Agent Runtime"
              subtitle={waitingSessions.length > 0 ? `${waitingSessions.length} waiting for model first token` : `${busySessions.length} active chat${busySessions.length === 1 ? "" : "s"}`}
            />
            {agentRuntimeExtra}
            {runtimeSessions.length === 0 ? (
              <EmptyState label="No agent runtime is active." />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {runtimeSessions.map((session) => {
                  const model = session.model ? `${session.model.provider}/${session.model.id}` : "-";
                  const project = session.cwd ? getFileName(session.cwd) || session.cwd : "-";
                  const tools = session.activeTools.map((tool) => tool.name).join(", ");
                  return (
                    <div key={session.sessionId} style={{
                      border: `1px solid ${session.busy ? "rgba(37,99,235,0.35)" : "var(--border)"}`,
                      borderRadius: 8,
                      background: session.busy ? "var(--bg-selected)" : "var(--bg-panel)",
                      padding: 10,
                    }}>
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: phaseColor(session.phase), marginTop: 5, flexShrink: 0 }} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: phaseColor(session.phase), textTransform: "uppercase", flexShrink: 0 }}>{phaseLabel(session.phase)}</span>
                            <span style={{ fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={model}>
                              {model}
                            </span>
                          </div>
                          <div title={session.cwd ?? undefined} style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {project} · {session.sessionId.slice(0, 8)}
                          </div>
                        </div>
                      </div>

                      <div style={{ marginTop: 9, display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "5px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                        <Metric label="uptime" value={formatDuration(session.uptimeMs)} />
                        <Metric label="wait" value={formatDuration(session.waitingForModelMs)} color={session.phase === "waiting_model" ? phaseColor(session.phase) : undefined} />
                        <Metric label="pending" value={session.pendingMessageCount === null ? "-" : String(session.pendingMessageCount)} />
                        <Metric label="event" value={session.lastEventType ?? "-"} />
                        <Metric label="tools" value={tools || "-"} />
                        <Metric label="ops" value={session.operations.join(", ") || "-"} />
                      </div>

                      {session.phase === "waiting_model" && (session.waitingForModelMs ?? 0) > 8000 && (
                        <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(234,179,8,0.25)", borderRadius: 6, background: "rgba(234,179,8,0.08)", color: "rgba(234,179,8,0.95)", fontSize: 11, lineHeight: 1.45 }}>
                          Waiting before the first model token. If another chat uses the same provider or gateway, the upstream may be queueing requests.
                        </div>
                      )}

                      {session.errorMessage && (
                        <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11, lineHeight: 1.45 }}>
                          {session.errorMessage}
                        </div>
                      )}

                      <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          onClick={() => void abortSession(session)}
                          disabled={!session.busy || busySessionId === session.sessionId}
                          style={{
                            ...buttonStyle,
                            border: "1px solid rgba(239,68,68,0.35)",
                            color: "#ef4444",
                            background: "rgba(239,68,68,0.08)",
                            opacity: !session.busy || busySessionId === session.sessionId ? 0.55 : 1,
                          }}
                        >
                          Abort
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <SectionHeader
              title="Memory"
              subtitle={memory ? `${memory.count} stored · ${memory.candidateCount} candidates` : cwd ? "loading" : "No project selected"}
            />
            {!cwd ? (
              <EmptyState label="Select a project to inspect memory status." />
            ) : !memory ? (
              <EmptyState label="Memory status unavailable." />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  background: "var(--bg-panel)",
                  padding: 10,
                }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "5px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                    <Metric label="fact" value={String(memory.byType.fact)} />
                    <Metric label="context" value={String(memory.byType.context)} />
                    <Metric label="decision" value={String(memory.byType.decision)} />
                    <Metric label="preference" value={String(memory.byType.preference)} />
                    <Metric label="note" value={String(memory.byType.note)} />
                    <Metric label="candidates" value={String(memory.candidateCount)} color={memory.candidateCount > 0 ? "var(--accent)" : undefined} />
                  </div>
                  <div title={memory.filePath} style={{ marginTop: 8, fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {getRelativeFilePath(memory.filePath, cwd)}
                  </div>
                </div>

                <MemoryList
                  title="Promotion Candidates"
                  emptyLabel="No promotion candidates yet."
                  items={memory.topCandidates}
                  onPromote={promoteMemory}
                  onDismiss={dismissCandidate}
                  busyAction={busyMemoryAction}
                />
                <MemoryList title="Recent Memory" emptyLabel="No memory stored for this project." items={memory.recent} />
              </div>
            )}
          </section>

          <section>
            <SectionHeader title="Explore Tools" subtitle={`${runningCount} running · ${formatBytes(totalBytes)}`} />
            {sortedApps.length === 0 ? (
              <EmptyState label="No explore tools are running." />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {sortedApps.map((app) => {
              const isVisible = visibleAppId === app.id;
              const logsOpen = expandedLogs === app.id;
              return (
                <div
                  key={app.id}
                  style={{
                    border: `1px solid ${isVisible ? "rgba(37,99,235,0.5)" : "var(--border)"}`,
                    borderRadius: 8,
                    background: isVisible ? "var(--bg-selected)" : "var(--bg-panel)",
                    overflow: "hidden",
                  }}
                >
                  <div style={{ padding: 10 }}>
                    <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: statusColor(app.status), marginTop: 5, flexShrink: 0 }} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)", textTransform: "uppercase", flexShrink: 0 }}>{app.appType}</span>
                          <span style={{ fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={app.filePath}>
                            {getFileName(app.filePath)}
                          </span>
                        </div>
                        <div title={app.filePath} style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {relativePath(app, cwd)}
                        </div>
                      </div>
                    </div>

                    <div style={{ marginTop: 9, display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "5px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                      <Metric label="status" value={app.status} color={statusColor(app.status)} />
                      <Metric label="pid" value={app.pid ? String(app.pid) : "-"} />
                      <Metric label="memory" value={formatBytes(app.rssBytes)} />
                      <Metric label="uptime" value={formatDuration(app.uptimeMs)} />
                      <Metric label="port" value={String(app.port)} />
                      <Metric label="session" value={app.sessionId ? app.sessionId.slice(0, 8) : "-"} />
                    </div>

                    <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <button type="button" onClick={() => onOpenApp(app)} style={buttonStyle}>
                        Open
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedLogs((cur) => cur === app.id ? null : app.id)}
                        style={{ ...buttonStyle, background: logsOpen ? "var(--bg-selected)" : "var(--bg)" }}
                      >
                        Logs
                      </button>
                      <button
                        type="button"
                        onClick={() => void stopApp(app)}
                        disabled={!app.running || busyAppId === app.id}
                        style={{
                          ...buttonStyle,
                          border: "1px solid rgba(239,68,68,0.35)",
                          color: "#ef4444",
                          background: "rgba(239,68,68,0.08)",
                          opacity: !app.running || busyAppId === app.id ? 0.55 : 1,
                        }}
                      >
                        Stop
                      </button>
                    </div>
                  </div>

                  {logsOpen && (
                    <pre style={{ maxHeight: 220, overflow: "auto", margin: 0, padding: 10, borderTop: "1px solid var(--border)", background: "var(--bg)", color: "var(--text-muted)", fontSize: 11, lineHeight: 1.45, fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap" }}>
                      {app.logs.join("\n") || "No logs yet."}
                    </pre>
                  )}
                </div>
              );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function SectionHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div style={{ marginBottom: 8, display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>{title}</div>
      <div style={{ fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{subtitle}</div>
    </div>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", padding: "18px 10px", color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
      {label}
    </div>
  );
}

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 5 }}>
      <span style={{ color: "var(--text-dim)", flexShrink: 0 }}>{label}</span>
      <span style={{ color: color ?? "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>{value}</span>
    </div>
  );
}

function MemoryList({
  title,
  emptyLabel,
  items,
  onPromote,
  onDismiss,
  busyAction,
}: {
  title: string;
  emptyLabel: string;
  items: MemoryStatusItem[];
  onPromote?: (memoryId: string, target: "memory") => void;
  onDismiss?: (memoryId: string) => void;
  busyAction?: string | null;
}) {
  return (
    <div style={{
      border: "1px solid var(--border)",
      borderRadius: 8,
      background: "var(--bg-panel)",
      overflow: "hidden",
    }}>
      <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border)", fontSize: 12, fontWeight: 700, color: "var(--text)" }}>
        {title}
      </div>
      {items.length === 0 ? (
        <div style={{ padding: "14px 10px", fontSize: 12, color: "var(--text-dim)", textAlign: "center" }}>
          {emptyLabel}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {items.map((item, index) => (
            <div
              key={item.id}
              style={{
                padding: "9px 10px",
                borderTop: index === 0 ? "none" : "1px solid var(--border)",
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span style={{
                  fontSize: 10,
                  color: item.candidate === "project_memory" ? "#f59e0b" : item.candidate === "spark" ? "var(--accent)" : "var(--text-dim)",
                  fontWeight: 700,
                  textTransform: "uppercase",
                  flexShrink: 0,
                }}>
                  {item.candidate === "none" ? item.memoryType : item.candidate}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>
                  {item.importance.toFixed(2)}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {new Date(item.timestamp).toLocaleString()}
                </span>
              </div>
              <div
                title={item.content}
                style={{
                  fontSize: 12,
                  color: "var(--text)",
                  lineHeight: 1.45,
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {item.content}
              </div>
              {(onPromote || onDismiss) && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {onPromote && (
                    <button
                      type="button"
                      disabled={item.promotedTo.includes("memory") || busyAction === `${item.id}:memory`}
                      onClick={() => void onPromote(item.id, "memory")}
                      style={{
                        ...buttonStyle,
                        height: 24,
                        padding: "0 8px",
                        opacity: item.promotedTo.includes("memory") || busyAction === `${item.id}:memory` ? 0.55 : 1,
                      }}
                    >
                      {item.promotedTo.includes("memory") ? "In MEMORY.md" : busyAction === `${item.id}:memory` ? "Saving..." : "To MEMORY.md"}
                    </button>
                  )}
                  {onDismiss && (
                    <button
                      type="button"
                      disabled={busyAction === `dismiss:${item.id}` || busyAction === `${item.id}:memory`}
                      onClick={() => void onDismiss(item.id)}
                      style={{
                        ...buttonStyle,
                        height: 24,
                        padding: "0 8px",
                        opacity: busyAction === `dismiss:${item.id}` || busyAction === `${item.id}:memory` ? 0.55 : 1,
                        borderColor: "var(--text-dim)",
                        color: "var(--text-dim)",
                      }}
                    >
                      {busyAction === `dismiss:${item.id}` ? "Dismissing…" : "Ignore"}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const buttonStyle: React.CSSProperties = {
  height: 28,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 550,
};
