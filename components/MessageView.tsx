"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { LongContentPlainText } from "@/components/LongContentPlainText";
import { shouldFuseMarkdown } from "@/lib/render-limits";
import { AssistantBlockView } from "@/components/MessageViewBlocks";
import {
  AssistantMessageBody,
  AssistantMessageHeader,
  AssistantMessageRoot,
  CustomMessageCard,
  CustomMessageIconRow,
  MessageActionButton,
  MessageCopyButton,
  MessageFooter,
  MessageHoverReveal,
  MessageTimestamp,
  UserMessageBubble,
  UserMessageMedia,
  UserMessageRoot,
} from "@/components/MessageViewParts";
import { ProcessPanel } from "@/components/ProcessPanel";
import { TurnWrittenFiles } from "./TurnWrittenFiles";
import { TerminalOutput } from "@/components/TerminalOutput";
import { extractTurnWrittenFiles } from "@/lib/turn-written-files";
import {
  buildAssistantProcessData,
  buildToolCallDurations,
  estimateAssistantCharCount,
  estimateAssistantTokenCount,
  formatUsage,
  getAssistantTextContent,
} from "@/components/message-view-model";
import { imageContentSrc } from "@/components/ToolResultPreview";
import { isContentBlock, isPaddingBlock } from "@/lib/content-blocks";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  BashExecutionMessage,
  CustomMessage,
  ImageContent,
  TextContent,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";

export interface MessageViewProps {
  message: AgentMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  entryId?: string;
  sessionId?: string | null;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => void;
  prevAssistantEntryId?: string;
  onEditContent?: (content: string) => void;
  onOpenImage?: (src: string, title?: string, gallery?: Array<{ src: string; title?: string }>) => void;
  onSendMessage?: (content: string) => void;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  renderVisualCodeBlocks?: boolean;
  cwd?: string;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
  /** Number of messages folded away by a compaction, when this message is a compaction summary. */
  compactionShadowCount?: number;
  /** Lazily fetch the folded-away history for a compaction summary entry. */
  onLoadShadowed?: (compactionEntryId: string) => Promise<AgentMessage[]>;
  /** Inline fork-fresh suggestion (large context): rendered in the assistant footer. */
  forkFresh?: ForkFreshSuggestion;
}

interface ForkFreshSuggestion {
  show?: boolean;
  busy?: boolean;
  error?: string | null;
  onFork?: () => void;
}

const EMPTY_ASSISTANT_BLOCKS: AssistantContentBlock[] = [];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function formatTime(ts?: number): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (isToday) return time;
  const dateParts = [`${MONTH_LABELS[d.getMonth()]} ${d.getDate()}`];
  if (d.getFullYear() !== now.getFullYear()) {
    dateParts.push(String(d.getFullYear()));
  }
  const date = dateParts.join(", ");
  return `${date} ${time}`;
}

function MessageViewImpl({
  message,
  isStreaming,
  toolResults,
  modelNames,
  entryId,
  sessionId,
  onFork,
  forking,
  onNavigate,
  prevAssistantEntryId,
  onEditContent,
  onSendMessage,
  showTimestamp,
  prevTimestamp,
  renderVisualCodeBlocks,
  cwd,
  onOpenImage,
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
  compactionShadowCount,
  onLoadShadowed,
  forkFresh,
}: MessageViewProps) {
  if (message.role === "user") {
    return (
      <UserMessageView
        message={message}
        entryId={entryId}
        onFork={onFork}
        forking={forking}
        onNavigate={onNavigate}
        prevAssistantEntryId={prevAssistantEntryId}
        onEditContent={onEditContent}
        onOpenImage={onOpenImage}
        compactionShadowCount={compactionShadowCount}
        onLoadShadowed={onLoadShadowed}
      />
    );
  }

  if (message.role === "assistant") {
    return (
      <AssistantMessageView
        message={message}
        isStreaming={isStreaming}
        toolResults={toolResults}
        modelNames={modelNames}
        entryId={entryId}
        sessionId={sessionId}
        onSendMessage={onSendMessage}
        showTimestamp={showTimestamp}
        prevTimestamp={prevTimestamp}
        renderVisualCodeBlocks={renderVisualCodeBlocks}
        cwd={cwd}
        activeFilePath={activeFilePath}
        agentRunning={agentRunning}
        onApplyToFile={onApplyToFile}
        onRunCode={onRunCode}
        onOpenFileAtLine={onOpenFileAtLine}
        onAcceptDiff={onAcceptDiff}
        forkFresh={forkFresh}
      />
    );
  }

  if (message.role === "bashExecution") {
    return <BashExecutionView message={message} />;
  }

  if (message.role === "toolResult") {
    return null;
  }

  if (message.role === "custom") {
    return <CustomMessageView message={message} showTimestamp={showTimestamp} />;
  }

  return null;
}

function plainMessageText(msg: AgentMessage): string {
  const content = (msg as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((block): block is { type: "text"; text: string } =>
        !!block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string")
      .map((block) => block.text)
      .join("\n");
  }
  return "";
}

function isDiskQuotaError(text: string): boolean {
  return /unknown system error -122\b|\berrno\s*-?122\b|\bEDQUOT\b|disk quota exceeded/i.test(text);
}

function UserMessageView({
  message,
  entryId,
  onFork,
  forking,
  onNavigate,
  prevAssistantEntryId,
  onEditContent,
  onOpenImage,
  compactionShadowCount,
  onLoadShadowed,
}: {
  message: UserMessage;
  entryId?: string;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => void;
  prevAssistantEntryId?: string;
  onEditContent?: (content: string) => void;
  onOpenImage?: (src: string, title?: string, gallery?: Array<{ src: string; title?: string }>) => void;
  compactionShadowCount?: number;
  onLoadShadowed?: (compactionEntryId: string) => Promise<AgentMessage[]>;
}) {
  const [hovered, setHovered] = useState(false);
  const [shadowedMessages, setShadowedMessages] = useState<AgentMessage[] | null>(null);
  const [loadingShadowed, setLoadingShadowed] = useState(false);

  const handleExpandShadowed = () => {
    if (loadingShadowed || shadowedMessages !== null) return;
    setLoadingShadowed(true);
    const load = entryId && onLoadShadowed
      ? onLoadShadowed(entryId)
      : Promise.resolve([] as AgentMessage[]);
    load
      .then((msgs) => setShadowedMessages(msgs))
      .catch(() => setShadowedMessages([]))
      .finally(() => setLoadingShadowed(false));
  };

  const content = typeof message.content === "string"
    ? message.content
    : message.content
        .filter((block): block is TextContent => (
          isContentBlock(block) && block.type === "text" && !isPaddingBlock(block) && typeof block.text === "string"
        ))
        .map((block) => block.text)
        .join("\n");

  const imageBlocks: ImageContent[] = typeof message.content === "string"
    ? []
    : message.content.filter((block): block is ImageContent => isContentBlock(block) && block.type === "image");

  const imageGallery = imageBlocks.flatMap((img) => {
    const src = imageContentSrc(img);
    if (!src) return [];
    return [{ src }];
  });

  const time = formatTime(message.timestamp);
  const canFork = !!entryId && !!onFork;
  const canNavigate = !!prevAssistantEntryId && !!onNavigate;

  return (
    <UserMessageRoot hovered={hovered} onHoverChange={setHovered}>
      <UserMessageBubble>
        {imageBlocks.length > 0 && (
          <UserMessageMedia hasBody={!!content}>
            {imageBlocks.map((img, index) => {
              const src = imageContentSrc(img);
              if (!src) return null;
              const isFileUrl = img.path && src.startsWith("/api/files/");
              return (
                <a
                  key={index}
                  href={src}
                  target={isFileUrl || !onOpenImage ? "_blank" : undefined}
                  rel={isFileUrl || !onOpenImage ? "noreferrer" : undefined}
                  title="Open image"
                  style={{
                    display: "block",
                    cursor: "zoom-in",
                  }}
                  onClick={(event) => {
                    if (!onOpenImage) return;
                    event.preventDefault();
                    onOpenImage(src, undefined, imageGallery);
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt=""
                    style={{
                      maxWidth: 240,
                      maxHeight: 240,
                      borderRadius: 6,
                      objectFit: "contain",
                      display: "block",
                      border: "1px solid rgba(59,130,246,0.15)",
                    }}
                  />
                </a>
              );
            })}
          </UserMessageMedia>
        )}
        {content}
      </UserMessageBubble>

      {compactionShadowCount != null && compactionShadowCount > 0 && (
        <div style={{ marginTop: 4, textAlign: "left" }}>
          {shadowedMessages === null ? (
            <button
              onClick={handleExpandShadowed}
              disabled={loadingShadowed}
              style={{
                padding: "5px 12px",
                fontSize: 12,
                color: "var(--accent)",
                background: "var(--bg-panel)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                cursor: loadingShadowed ? "wait" : "pointer",
              }}
            >
              {loadingShadowed ? "Loading…" : `Show ${compactionShadowCount} compacted message${compactionShadowCount === 1 ? "" : "s"}`}
            </button>
          ) : (
            <div style={{ border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)", padding: "8px 10px", maxHeight: 360, overflowY: "auto" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                  Compacted history
                </span>
                <button
                  onClick={() => setShadowedMessages(null)}
                  style={{
                    padding: "2px 8px",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    background: "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: 5,
                    cursor: "pointer",
                  }}
                >
                  Hide
                </button>
              </div>
              {shadowedMessages.length === 0 && (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No earlier messages to show.</div>
              )}
              {shadowedMessages.map((shadowed, i) => {
                const text = plainMessageText(shadowed);
                if (!text.trim()) return null;
                const label = shadowed.role === "user" ? "User" : shadowed.role === "assistant" ? "Assistant" : "Tool";
                return (
                  <div key={i} style={{ marginBottom: 8, paddingBottom: 8, borderBottom: i === shadowedMessages.length - 1 ? "none" : "1px solid var(--border)" }}>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 2 }}>{label}</div>
                    {shouldFuseMarkdown(text)
                      ? <LongContentPlainText content={text} />
                      : <MarkdownRenderer content={text} style={{ fontSize: 12.5 }} />}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <MessageFooter justify="flex-end" style={{ marginTop: 3 }}>
        <MessageHoverReveal visible={hovered}>
          <MessageCopyButton text={content} />
        </MessageHoverReveal>

        {(canFork || canNavigate) && (
          <MessageHoverReveal visible={hovered || !!forking}>
            {canNavigate && (
              <MessageActionButton
                iconOnlyOnMobile
                onClick={() => {
                  onNavigate!(prevAssistantEntryId!);
                  onEditContent?.(content);
                }}
                title="Edit from here — branches within this session"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 10 20 15 15 20" />
                  <path d="M4 4v7a4 4 0 0 0 4 4h12" />
                </svg>
                Edit from here
              </MessageActionButton>
            )}
            {canFork && (
              <MessageActionButton
                iconOnlyOnMobile
                onClick={() => {
                  if (typeof window !== "undefined" && !window.confirm("确认从这条消息分叉？会创建一个独立会话，原会话不变。")) return;
                  onFork!(entryId!);
                }}
                disabled={forking}
                active={!!forking}
                title={forking ? "Creating new session…" : "Fork from here — creates an independent session copy"}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
                {forking ? "Creating…" : "Fork from here"}
              </MessageActionButton>
            )}
          </MessageHoverReveal>
        )}

        {time && <MessageTimestamp>{time}</MessageTimestamp>}
      </MessageFooter>
    </UserMessageRoot>
  );
}

function AssistantMessageView({
  message,
  isStreaming,
  toolResults,
  modelNames,
  entryId,
  sessionId,
  onSendMessage,
  showTimestamp,
  prevTimestamp,
  renderVisualCodeBlocks,
  cwd,
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
  forkFresh,
}: {
  message: AssistantMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  entryId?: string;
  sessionId?: string | null;
  onSendMessage?: (content: string) => void;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  renderVisualCodeBlocks?: boolean;
  cwd?: string;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
  forkFresh?: ForkFreshSuggestion;
}) {
  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const blocks = message.content ?? EMPTY_ASSISTANT_BLOCKS;
  const [hovered, setHovered] = useState(false);
  const streamStartRef = useRef<number | null>(null);
  const blockStartTimesRef = useRef<Map<number, number>>(new Map());
  const blocksRef = useRef(blocks);
  const [tps, setTps] = useState<number | null>(null);
  const [streamingDurations, setStreamingDurations] = useState<Map<number, number>>(new Map());

  blocksRef.current = blocks;

  const thinkingDurationFromFile = useMemo<number | undefined>(() => {
    if (!message.timestamp || !prevTimestamp) return undefined;
    const secs = Math.round((message.timestamp - prevTimestamp) / 1000);
    return secs > 0 ? secs : undefined;
  }, [message.timestamp, prevTimestamp]);

  const toolCallDurations = useMemo(
    () => buildToolCallDurations(toolResults, message.timestamp),
    [toolResults, message.timestamp],
  );

  const processData = useMemo(
    () => buildAssistantProcessData(blocks, streamingDurations, thinkingDurationFromFile, { entryId, sessionId }),
    [blocks, streamingDurations, thinkingDurationFromFile, entryId, sessionId],
  );

  const writtenFiles = useMemo(
    () => extractTurnWrittenFiles(blocks, toolResults, cwd),
    [blocks, toolResults, cwd],
  );

  const textContent = useMemo(() => getAssistantTextContent(blocks), [blocks]);
  const estimatedTokens = useMemo(() => estimateAssistantTokenCount(blocks), [blocks]);

  useEffect(() => {
    if (!isStreaming) {
      const now = Date.now();
      setStreamingDurations((prev) => {
        const next = new Map(prev);
        for (const [idx, start] of blockStartTimesRef.current) {
          if (!next.has(idx)) next.set(idx, Math.round((now - start) / 1000));
        }
        return next;
      });
      streamStartRef.current = null;
      setTps(null);
      return;
    }

    const tick = () => {
      const currentBlocks = blocksRef.current;
      const now = Date.now();

      currentBlocks.forEach((_, index) => {
        if (!blockStartTimesRef.current.has(index)) {
          blockStartTimesRef.current.set(index, now);
        }
      });

      setStreamingDurations((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < currentBlocks.length - 1; i++) {
          if (!next.has(i) && blockStartTimesRef.current.has(i)) {
            const start = blockStartTimesRef.current.get(i)!;
            const nextStart = blockStartTimesRef.current.get(i + 1) ?? now;
            next.set(i, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      const chars = estimateAssistantCharCount(currentBlocks);
      if (chars === 0) return;

      if (streamStartRef.current === null) {
        streamStartRef.current = now;
      }

      const elapsed = (now - streamStartRef.current) / 1000;
      if (elapsed > 0.5) setTps(chars / 4 / elapsed);
    };

    const id = setInterval(tick, 300);
    return () => clearInterval(id);
  }, [isStreaming]);

  return (
    <AssistantMessageRoot hovered={hovered} onHoverChange={setHovered}>
      <AssistantMessageHeader
        provider={message.provider}
        model={message.model}
        modelNames={modelNames}
        isStreaming={isStreaming}
        estimatedTokens={estimatedTokens}
        tps={tps}
      />

      <AssistantMessageBody>
        {!isStreaming && message.stopReason === "error" && message.errorMessage?.trim() && (
          <div
            role="alert"
            data-message-surface="assistant-error"
            style={{
              border: "1px solid rgba(248,113,113,0.35)",
              borderRadius: 6,
              background: "rgba(248,113,113,0.07)",
              padding: "8px 10px",
              color: "#f87171",
              fontSize: 12,
              lineHeight: 1.5,
              overflowWrap: "anywhere",
            }}
          >
            <strong style={{ display: "block", marginBottom: 2, fontWeight: 600 }}>Model response failed</strong>
            {message.errorMessage.trim()}
            {isDiskQuotaError(message.errorMessage) && (
              <div style={{ marginTop: 6, color: "var(--text-muted)" }}>
                This is EDQUOT (disk quota exceeded, errno 122), not a missing file. Free space/quota in your home directory and retry. Useful checks: <code>quota -s</code>, <code>df -h ~</code>, <code>df -i ~</code>, <code>du -sh ~/.pi ~/.npm ~/.cache</code>.
              </div>
            )}
          </div>
        )}

        {(processData.tools.length > 0 || processData.thinkingBlocks.length > 0) && (
          <ProcessPanel
            tools={processData.tools}
            results={toolResults}
            durations={toolCallDurations}
            thinkingBlocks={processData.thinkingBlocks}
            isStreaming={isStreaming}
            cwd={cwd}
          />
        )}

        {processData.visibleBlocks.map((block, index) => (
          <AssistantBlockView
            key={index}
            block={block}
            toolResults={toolResults}
            isStreaming={isStreaming}
            toolCallDurations={toolCallDurations}
            onSendMessage={onSendMessage}
            renderVisualCodeBlocks={renderVisualCodeBlocks}
            cwd={cwd}
            activeFilePath={activeFilePath}
            agentRunning={agentRunning}
            onApplyToFile={onApplyToFile}
            onRunCode={onRunCode}
            onOpenFileAtLine={onOpenFileAtLine}
            onAcceptDiff={onAcceptDiff}
          />
        ))}
      </AssistantMessageBody>

      {!isStreaming && (
        <TurnWrittenFiles
          files={writtenFiles}
          onOpenFile={onOpenFileAtLine
            ? (filePath, fileName) => onOpenFileAtLine(filePath, fileName)
            : undefined}
        />
      )}

      <MessageFooter style={{ gap: 8 }}>
        {message.usage && !isStreaming && (
          <div style={{ fontSize: 11, color: "var(--text-dim)" }}>
            {formatUsage(message.usage)}
          </div>
        )}

        {textContent && !isStreaming && (
          <MessageHoverReveal visible={hovered}>
            <MessageCopyButton text={textContent} />
          </MessageHoverReveal>
        )}

        {forkFresh?.show && !isStreaming && (
          <>
            {forkFresh.error && (
              <span style={{ fontSize: 11, color: "#f87171" }}>{forkFresh.error}</span>
            )}
            <MessageActionButton
              onClick={() => {
                if (typeof window !== "undefined" && !window.confirm("确认从这条消息分叉？会创建一个独立会话，原会话不变。")) return;
                forkFresh.onFork?.();
              }}
              disabled={forkFresh.busy}
              title="Fork 新会话 — 携带精简摘要，避免每次提问都等待模型 prefill 变慢"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <line x1="6" y1="3" x2="6" y2="15" />
                <circle cx="18" cy="6" r="3" />
                <circle cx="6" cy="18" r="3" />
                <path d="M18 9a9 9 0 0 1-9 9" />
              </svg>
              {forkFresh.busy ? "Forking…" : "Fork 新会话"}
            </MessageActionButton>
          </>
        )}

        {time && (
          <MessageTimestamp alignEnd>{time}</MessageTimestamp>
        )}
      </MessageFooter>
    </AssistantMessageRoot>
  );
}

function BashExecutionView({ message }: { message: BashExecutionMessage }) {
  const time = formatTime(message.timestamp);
  const failed = message.exitCode !== undefined && message.exitCode !== 0;
  const status = message.cancelled
    ? "cancelled"
    : message.exitCode !== undefined
      ? `exit ${message.exitCode}`
      : null;

  return (
    <div style={{ marginBottom: 12 }}>
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "hidden",
          background: "var(--bg-panel)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 7,
            padding: "6px 10px",
            borderBottom: "1px solid var(--border)",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.45,
          }}
        >
          <span style={{ color: "var(--accent)", flexShrink: 0 }}>$</span>
          <span style={{ flex: 1, minWidth: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", color: "var(--text)" }}>
            {message.command}
          </span>
          {message.excludeFromContext && (
            <span
              title="Output is not sent to the model on the next turn"
              style={{
                flexShrink: 0,
                padding: "0 5px",
                fontSize: 9.5,
                color: "var(--text-dim)",
                border: "1px solid var(--border)",
                borderRadius: 3,
              }}
            >
              not in context
            </span>
          )}
          {status && (
            <span style={{ flexShrink: 0, fontSize: 10.5, color: failed ? "#f87171" : "var(--text-dim)" }}>
              {status}
            </span>
          )}
        </div>
        <TerminalOutput
          text={message.output || "(no output)"}
          maxHeight={360}
          collapsible
          background="var(--bg)"
          textColor={failed ? "#f87171" : "var(--text-muted)"}
        />
        {message.truncated && message.fullOutputPath && (
          <div style={{ padding: "4px 10px", fontSize: 10.5, color: "var(--text-dim)", borderTop: "1px solid var(--border)" }}>
            Output truncated · {message.fullOutputPath}
          </div>
        )}
      </div>
      {time && (
        <MessageFooter justify="flex-end" style={{ marginTop: 3 }}>
          <MessageTimestamp>{time}</MessageTimestamp>
        </MessageFooter>
      )}
    </div>
  );
}

function CustomMessageView({
  message,
  showTimestamp,
}: {
  message: CustomMessage;
  showTimestamp?: boolean;
}) {
  if (!message.display) return null;

  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const content = typeof message.content === "string"
    ? message.content
    : message.content
        .filter((block): block is TextContent => (
          isContentBlock(block) && block.type === "text" && typeof block.text === "string"
        ))
        .map((block) => block.text)
        .join("\n");

  const isSubagentNotify = message.customType === "subagent-notify";
  const isBranchSummary = message.customType === "branch-summary";
  const bgTaskMatch = content.match(/^Background task (completed|failed|paused):\s*\*\*(.+?)\*\*/);
  const statusIcon = bgTaskMatch
    ? (bgTaskMatch[1] === "completed" ? "✅" : bgTaskMatch[1] === "failed" ? "❌" : "⏸")
    : isBranchSummary ? "⑂"
    : isSubagentNotify ? "🤖" : "ℹ";

  return (
    <div style={{ marginBottom: 12 }}>
      <CustomMessageCard accent={isSubagentNotify ? "subagent" : "default"}>
        <CustomMessageIconRow icon={statusIcon}>
          <div data-message-surface="custom-body">
            {shouldFuseMarkdown(content)
              ? <LongContentPlainText content={content} />
              : <MarkdownRenderer content={content} style={{ fontSize: 13 }} />}
          </div>
        </CustomMessageIconRow>
      </CustomMessageCard>
      {(time || bgTaskMatch) && (
        <MessageFooter justify="flex-end" style={{ marginTop: 3 }}>
          {bgTaskMatch && (
            <MessageTimestamp>
              {bgTaskMatch[2]}
            </MessageTimestamp>
          )}
          {time && <MessageTimestamp>{time}</MessageTimestamp>}
        </MessageFooter>
      )}
    </div>
  );
}

/** toolResults is a fresh Map on every reload: only compare the ids this message uses (O(blocks)). */
function sameToolResults(a: MessageViewProps, b: MessageViewProps, message: AgentMessage): boolean {
  if (a.toolResults === b.toolResults) return true;
  if (!a.toolResults || !b.toolResults) return false;
  if (message.role !== "assistant") return true;
  for (const block of ((message as AssistantMessage).content ?? [])) {
    if (!isContentBlock(block) || block.type !== "toolCall") continue;
    if (a.toolResults.get(block.toolCallId) !== b.toolResults.get(block.toolCallId)) return false;
  }
  return true;
}

/**
 * MEMO_CONTRACT — whitelisted data comparison, never callback identity:
 *  - a new prop must be judged here; if it affects rendering it has to be listed,
 *    otherwise already-rendered messages keep stale content;
 *  - never compare callbacks (onEditContent / forkFresh.onFork are inline arrows);
 *    only compare "does this action exist". Everything their closures capture is
 *    mirrored by a compared data field (activeFilePath / agentRunning /
 *    compactionShadowCount / forkFresh.show|busy).
 */
export function areMessageViewPropsEqual(a: MessageViewProps, b: MessageViewProps): boolean {
  if (a.message !== b.message) return false;
  return a.isStreaming === b.isStreaming
    && sameToolResults(a, b, a.message)
    && a.modelNames === b.modelNames
    && a.entryId === b.entryId
    && a.sessionId === b.sessionId
    && a.forking === b.forking
    && a.prevAssistantEntryId === b.prevAssistantEntryId
    && a.showTimestamp === b.showTimestamp
    && a.prevTimestamp === b.prevTimestamp
    && a.renderVisualCodeBlocks === b.renderVisualCodeBlocks
    && a.cwd === b.cwd
    && a.activeFilePath === b.activeFilePath
    && a.agentRunning === b.agentRunning
    && a.compactionShadowCount === b.compactionShadowCount
    && !!a.onEditContent === !!b.onEditContent
    && !!a.onFork === !!b.onFork
    && !!a.onNavigate === !!b.onNavigate
    && !!a.onLoadShadowed === !!b.onLoadShadowed
    && !!a.onOpenImage === !!b.onOpenImage
    && !!a.onSendMessage === !!b.onSendMessage
    && !!a.onApplyToFile === !!b.onApplyToFile
    && !!a.onRunCode === !!b.onRunCode
    && !!a.onOpenFileAtLine === !!b.onOpenFileAtLine
    && !!a.onAcceptDiff === !!b.onAcceptDiff
    && !!a.forkFresh?.show === !!b.forkFresh?.show
    && !!a.forkFresh?.busy === !!b.forkFresh?.busy
    && (a.forkFresh?.error ?? null) === (b.forkFresh?.error ?? null);
}

export const MessageView = memo(MessageViewImpl, areMessageViewPropsEqual);
MessageView.displayName = "MessageView";
