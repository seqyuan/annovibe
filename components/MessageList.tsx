"use client";

import type { RefObject } from "react";
import type { AgentMessage, SessionInfo, ToolResultMessage } from "@/lib/types";
import type { StreamingState } from "@/lib/streaming-message";
import type { AgentPhase } from "@/lib/agent-runtime-phase";
import type { QueuedMessages } from "@/lib/agent-event-model";
import type { SubagentRun } from "./SubagentPanel";
import { SubagentFloatingPanel } from "./SubagentFloatingPanel";
import type { SubagentSnapshot } from "@/lib/subagent-widget";
import type { SubagentDetailBundle, SubagentRunsStatus } from "@/hooks/useSubagentRuns";
import { MessageView } from "./MessageView";
import { MessageErrorBoundary } from "./MessageErrorBoundary";
import { ChatMinimap } from "./ChatMinimap";
import { StreamingStatusBar } from "./StreamingStatusBar";
import { ProjectTrustBanner } from "./ProjectTrustBanner";
import { realEntryId } from "@/lib/session-window";

interface MessageListData {
  sessionId?: string | null;
  info?: { cwd?: string | null; cwdExists?: boolean } | null;
}

interface Props {
  data: MessageListData | null;
  session: SessionInfo | null;
  newSessionCwd: string | null;
  messages: AgentMessage[];
  entryIds: (string | undefined)[];
  streamState: StreamingState;
  agentRunning: boolean;
  agentPhase: AgentPhase;
  agentError: string | null;
  /** Remedy for `agentError`, when the classifier knows one. */
  agentErrorHint?: string | null;
  /** Raw provider payload; only ever shown behind a collapsed details row. */
  agentErrorDetail?: string | null;
  isNew: boolean;
  isMobile: boolean;
  effectiveFilePath: string | null;
  modelNames: Record<string, string>;
  toolResultsMap: Map<string, ToolResultMessage>;
  compactionShadowCounts: Map<string, number>;
  activeSubagentCount: number;
  subagentRuns: SubagentRun[];
  /** 原始异步快照：容器/深度树要用它，合并后的行只剩叶子。 */
  subagentSnapshot?: SubagentSnapshot | null;
  subagentPanelOpen: boolean;
  onToggleSubagentPanel: () => void;
  /** Drill-down plumbing for the subagent drawer (pass-through only). */
  subagentStatus?: SubagentRunsStatus;
  subagentDetail?: SubagentDetailBundle;
  onOpenSubagentDetail?: (runId: string, childIndex: number) => void;
  onCloseSubagentDetail?: () => void;
  hasMoreMessages: boolean;
  loadMoreMessages: () => void;
  totalMessages: number;
  loadedMessagesCount: number;
  loadShadowedMessages: (compactionEntryId: string) => Promise<AgentMessage[]>;
  onFork: ((entryId: string) => void) | undefined;
  forkingEntryId: string | null;
  onNavigate: ((entryId: string) => void) | undefined;
  onEditContent: (content: string) => void;
  onSendMessage: (content: string) => void;
  onOpenImage: (src: string, title?: string, gallery?: Array<{ src: string; title?: string }>) => void;
  onApplyToFile: (code: string, language: string, targetFile?: string) => void;
  onRunCode: (code: string, language: string) => void;
  onOpenFileAtLine: ((filePath: string, fileName: string, line?: number) => void) | undefined;
  onAcceptDiff: (code: string, filePath: string | null) => void;
  showForkSuggestBanner: boolean;
  forkingFresh: boolean;
  forkError: string | null;
  onForkFresh: () => void;
  runStartedAt: number | null;
  queuedMessages: QueuedMessages;
  /** P1：独立手动压缩期间被持有的提交（落定后投递）。 */
  heldSubmissions?: { id: string; text: string }[];
  onClearQueue: () => void;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messagesEndRef: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
}

function phaseLabel(phase: AgentPhase): string {
  if (phase?.kind === "running_tools") {
    const names = phase.tools.map((t) => t.name);
    if (names.length === 0) return "Running tool...";
    if (names.length === 1) {
      const progress = phase.tools[0]?.progress;
      if (progress) {
        const trimmed = progress.length > 90 ? `...${progress.slice(-87)}` : progress;
        return `Running ${names[0]}: ${trimmed}`;
      }
      return `Running ${names[0]}...`;
    }
    if (names.length <= 3) return `Running ${names.join(", ")}...`;
    return `Running ${names.slice(0, 2).join(", ")} (+${names.length - 2})...`;
  }
  if (phase?.kind === "waiting_model") return "Waiting for model...";
  return "Thinking...";
}

export function MessageList({
  data,
  session,
  newSessionCwd,
  messages,
  entryIds,
  streamState,
  agentRunning,
  agentPhase,
  agentError,
  agentErrorHint,
  agentErrorDetail,
  isNew,
  isMobile,
  effectiveFilePath,
  modelNames,
  toolResultsMap,
  compactionShadowCounts,
  activeSubagentCount,
  subagentRuns,
  subagentSnapshot,
  subagentPanelOpen,
  onToggleSubagentPanel,
  subagentStatus,
  subagentDetail,
  onOpenSubagentDetail,
  onCloseSubagentDetail,
  hasMoreMessages,
  loadMoreMessages,
  totalMessages,
  loadedMessagesCount,
  loadShadowedMessages,
  onFork,
  forkingEntryId,
  onNavigate,
  onEditContent,
  onSendMessage,
  onOpenImage,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
  showForkSuggestBanner,
  forkingFresh,
  forkError,
  onForkFresh,
  runStartedAt,
  queuedMessages,
  heldSubmissions,
  onClearQueue,
  scrollContainerRef,
  messagesEndRef,
  messageRefs,
  lastUserMsgRef,
}: Props) {
  const currentProjectCwd = data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? null;

  return (
      <div className="relative flex flex-1 overflow-hidden">
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto pt-4 [scrollbar-width:none]">
          <div
            className="mx-auto max-w-[820px] px-4"
            style={isMobile ? { paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 128px)" } : undefined}
          >

            <ProjectTrustBanner cwd={currentProjectCwd} />

            {(() => {
              let lastUserIdx = -1;
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i].role === "user") { lastUserIdx = i; break; }
              }
              let lastAssistantIdx = -1;
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i].role === "assistant") { lastAssistantIdx = i; break; }
              }
              let refIdx = 0;
              return (
                <>
                  {hasMoreMessages && messages.length > 0 && (
                    <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
                      <button
                        onClick={() => loadMoreMessages()}
                        style={{
                          padding: "6px 16px",
                          fontSize: 11,
                          color: "var(--accent)",
                          background: "var(--bg-panel)",
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                          cursor: "pointer",
                          transition: "background 0.12s",
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-panel)"; }}
                      >
                        Load {totalMessages - loadedMessagesCount} earlier message{totalMessages - loadedMessagesCount === 1 ? "" : "s"}
                      </button>
                    </div>
                  )}
                  {messages.map((msg, idx) => {
                // Stable key: "Load earlier messages" prepends, so an index key
                // remounted every row. The fallback only covers id-less optimistic
                // tail bubbles (a timestamp fallback would collide within a second).
                // NOTE: rows must stay unmemoized and keep re-attaching the inline
                // ref below — messageRefs.current[currentRefIdx] relies on every
                // render re-running the ref callback, so a stable key plus a memo'd
                // row would silently shift the minimap/scroll indexes.
                const projectedEntryId = entryIds[idx];
                const entryId = realEntryId(projectedEntryId) ?? undefined;
                // `:extra:N` already makes projected ids unique — do not fold idx
                // into the key or Load earlier remounts every row.
                const rowKey = projectedEntryId ?? `i${idx}`;
                const prevAssistantEntryId =
                  msg.role === "user" && idx > 0 && messages[idx - 1].role === "assistant"
                    ? (realEntryId(entryIds[idx - 1]) ?? undefined)
                    : undefined;
                const isVisible = msg.role === "user" || msg.role === "assistant";
                const currentRefIdx = isVisible ? refIdx++ : -1;
                let showTimestamp = false;
                if (msg.role === "assistant") {
                  showTimestamp = true;
                  for (let j = idx + 1; j < messages.length; j++) {
                    const r = messages[j].role;
                    if (r === "user") break;
                    if (r === "assistant") { showTimestamp = false; break; }
                  }
                  // Hide on the currently-streaming tail (the streaming bubble owns the live timestamp)
                  if (showTimestamp && streamState.isStreaming && idx === messages.length - 1) {
                    showTimestamp = false;
                  }
                }
                const view = (
                  <MessageErrorBoundary
                    key={rowKey}
                    resetKey={rowKey}
                    role={msg.role}
                    sessionId={data?.sessionId ?? session?.id ?? null}
                  >
                  <MessageView
                    key={rowKey}
                    message={msg}
                    toolResults={toolResultsMap}
                    modelNames={modelNames}
                    entryId={entryId}
                    sessionId={data?.sessionId ?? session?.id ?? null}
                    compactionShadowCount={compactionShadowCounts.get(entryId ?? "")}
                    onLoadShadowed={loadShadowedMessages}
                    onFork={agentRunning || isNew || !entryId || (idx === 0 && msg.role === "user") ? undefined : onFork}
                    forking={forkingEntryId === entryId}
                    onNavigate={agentRunning || !entryId ? undefined : onNavigate}
                    prevAssistantEntryId={agentRunning ? undefined : prevAssistantEntryId}
                    onEditContent={(content) => onEditContent(content)}
                    onSendMessage={onSendMessage}
                    showTimestamp={showTimestamp}
                    prevTimestamp={idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
                    cwd={data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? undefined}
                    onOpenImage={onOpenImage}
                    activeFilePath={effectiveFilePath}
                    agentRunning={agentRunning}
                    onApplyToFile={onApplyToFile}
                    onRunCode={onRunCode}
                    onOpenFileAtLine={onOpenFileAtLine}
                    onAcceptDiff={onAcceptDiff}
                    forkFresh={
                      showForkSuggestBanner && idx === lastAssistantIdx
                        ? { show: true, busy: forkingFresh, error: forkError, onFork: () => void onForkFresh() }
                        : undefined
                    }
                  />
                  </MessageErrorBoundary>
                );
                if (!isVisible) return view;
                return (
                  <div key={rowKey} ref={(el) => {
                    messageRefs.current[currentRefIdx] = el;
                    if (idx === lastUserIdx) { (lastUserMsgRef as { current: HTMLDivElement | null }).current = el; }
                  }} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 100px" }}>
                    {view}
                  </div>
                );
              })}
            </>
          );
            })()}

            {agentRunning && (
              <StreamingStatusBar
                agentPhase={agentPhase}
                startedAt={runStartedAt}
                queuedCount={queuedMessages.steering.length + queuedMessages.followUp.length}
                onClearQueue={onClearQueue}
              />
            )}

            {heldSubmissions && heldSubmissions.length > 0 && (
              <div
                data-held-compaction-send={heldSubmissions.length}
                className="py-1.5 text-[12px]"
                style={{ color: "var(--text-dim)" }}
              >
                <span style={{ color: "var(--text-muted)" }}>压缩结束后发送</span>
                {" · "}{heldSubmissions.length} 条
                {heldSubmissions.map((submission) => (
                  <div key={submission.id} style={{ marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {submission.text}
                  </div>
                ))}
              </div>
            )}

            {streamState.isStreaming && streamState.streamingMessage && (
              <MessageErrorBoundary resetKey="streaming" role="assistant" sessionId={data?.sessionId ?? session?.id ?? null}>
              <MessageView sessionId={data?.sessionId ?? session?.id ?? null} message={streamState.streamingMessage as AgentMessage} isStreaming toolResults={toolResultsMap} modelNames={modelNames} onSendMessage={onSendMessage} cwd={data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? undefined} activeFilePath={effectiveFilePath} agentRunning={agentRunning} onApplyToFile={onApplyToFile} onRunCode={onRunCode} onOpenFileAtLine={onOpenFileAtLine} onAcceptDiff={onAcceptDiff} />
              </MessageErrorBoundary>
            )}

            {agentRunning && !streamState.streamingMessage && (
              <div className="py-2 text-[13px] text-text-muted">
                <span className="animate-[pulse_1.5s_infinite]">{phaseLabel(agentPhase)}</span>
              </div>
            )}

            {data?.info?.cwd && data.info.cwdExists === false && (
              <div className="my-3 rounded-[7px] border border-[rgba(248,113,113,0.35)] bg-[rgba(248,113,113,0.07)] px-3 py-2 text-[12px] leading-relaxed text-red-400">
                Project directory no longer exists: <code className="font-mono">{data.info.cwd}</code>
              </div>
            )}

            {agentError && (
              <div className="my-3 rounded-[7px] border border-[rgba(248,113,113,0.35)] bg-[rgba(248,113,113,0.07)] px-3 py-2 text-[12px] leading-relaxed text-red-400">
                <div>{agentError}</div>
                {agentErrorHint && (
                  <div className="mt-1 text-[11.5px] text-text-muted">{agentErrorHint}</div>
                )}
                {agentErrorDetail && (
                  <details className="mt-1.5">
                    <summary className="cursor-pointer text-[11px] text-text-dim">详情</summary>
                    <pre className="mt-1 max-h-[120px] overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-text-dim">
                      {agentErrorDetail}
                    </pre>
                  </details>
                )}
              </div>
            )}

            {agentRunning && (
              <div style={{ height: scrollContainerRef.current ? scrollContainerRef.current.clientHeight : "80vh" }} />
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>
        {!isMobile && (
          <ChatMinimap
            messages={messages}
            streamingMessage={streamState.streamingMessage}
            scrollContainer={scrollContainerRef}
            messageRefs={messageRefs}
          />
        )}
        <SubagentFloatingPanel
          subagentRuns={subagentRuns}
          snapshot={subagentSnapshot}
          activeSubagentCount={activeSubagentCount}
          isMobile={isMobile}
          open={subagentPanelOpen}
          onToggle={onToggleSubagentPanel}
          sessionId={data?.sessionId ?? null}
          status={subagentStatus}
          detail={subagentDetail}
          onOpenDetail={onOpenSubagentDetail}
          onCloseDetail={onCloseSubagentDetail}
        />
      </div>
  );
}
