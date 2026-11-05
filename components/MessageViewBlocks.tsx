"use client";

import { useMemo } from "react";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { LongContentPlainText } from "@/components/LongContentPlainText";
import { shouldFuseMarkdown } from "@/lib/render-limits";
import { SurfaceShimmer } from "@/components/Shimmer";
import { Thinking } from "@/components/ThinkingPanel";
import { ToolCall } from "@/components/ToolCallPanel";
import { deriveToolStatus, getToolStatusColor } from "@/components/ToolStatusBadge";
import {
  extractLocalImagePreviewPaths,
  ImagePreviewGrid,
  LocalImagePathPreviewGrid,
} from "@/components/ToolResultPreview";
import { WidgetRenderer } from "@/components/WidgetRenderer";
import { hasWidgetFence, parseShowWidgets } from "@/lib/widget-utils";
import type {
  AssistantContentBlock,
  TextContent,
  ThinkingContent,
  ToolCallContent,
  ToolResultMessage,
} from "@/lib/types";

interface AssistantBlockViewProps {
  block: AssistantContentBlock;
  toolResults?: Map<string, ToolResultMessage>;
  isStreaming?: boolean;
  streamingDuration?: number;
  toolCallDurations?: Map<string, number>;
  onSendMessage?: (content: string) => void;
  renderVisualCodeBlocks?: boolean;
  cwd?: string;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
}

export function AssistantBlockView({
  block,
  toolResults,
  isStreaming,
  streamingDuration,
  toolCallDurations,
  onSendMessage,
  renderVisualCodeBlocks,
  cwd,
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
}: AssistantBlockViewProps) {
  // Padding slots (head-truncated stream) render as nothing.
  if ((block as { padding?: unknown }).padding === true) return null;
  if (block.type === "text") {
    return (
      <TextBlock
        block={block}
        isStreaming={isStreaming}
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
    );
  }

  if (block.type === "image") {
    return <ImagePreviewGrid images={[block]} />;
  }

  if (block.type === "thinking") {
    return <ThinkingBlock block={block} duration={streamingDuration} isStreaming={isStreaming} />;
  }

  // Unknown block types must not fall through to the tool-call card: a future pi
  // block (or a client-side off-by-one) would render as a bogus tool call with an
  // undefined `toolCallId`. Degrade to nothing instead.
  if (block.type !== "toolCall") return null;

  const result = toolResults?.get(block.toolCallId);
  const duration = toolCallDurations?.get(block.toolCallId);
  return (
    <ToolCallBlock
      block={block}
      result={result}
      duration={duration}
      isStreaming={isStreaming}
      cwd={cwd}
    />
  );
}

function TextBlock({
  block,
  isStreaming,
  onSendMessage,
  renderVisualCodeBlocks,
  cwd,
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
}: {
  block: TextContent;
  isStreaming?: boolean;
  onSendMessage?: (content: string) => void;
  renderVisualCodeBlocks?: boolean;
  cwd?: string;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
}) {
  const displayText = block.text;
  // Long-content fuse: skip parseShowWidgets / markdown / mermaid / diff / Shiki
  // entirely (no hooks run before this point, so the early return is safe).
  if (shouldFuseMarkdown(displayText)) {
    return <LongContentPlainText content={displayText} followTail={isStreaming} />;
  }
  const segments = parseShowWidgets(displayText);
  const hasWidgets = segments.some((segment) => segment.type === "widget");

  if (!hasWidgets) {

    if (isStreaming && hasWidgetFence(displayText)) {
      const text = segments
        .filter((segment) => segment.type === "text")
        .map((segment) => segment.content)
        .join("\n\n");

      return (
        <>
          {text && (
            <TextBlockMarkdown
              text={text}
              isStreaming={isStreaming}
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
          )}
          <WidgetLoadingPlaceholder />
        </>
      );
    }

    return (
      <TextBlockMarkdown
        text={displayText}
        isStreaming={isStreaming}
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
    );
  }

  return (
    <>
      {segments.map((segment, index) =>
        segment.type === "text" ? (
          <TextBlockMarkdown
            key={index}
            text={segment.content}
            isStreaming={isStreaming}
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
        ) : (
          <WidgetRenderer
            key={index}
            code={segment.code}
            isStreaming={!!segment.partial}
            title={segment.title}
            showOverlay={segment.showOverlay}
            onSendMessage={onSendMessage}
          />
        ),
      )}
    </>
  );
}

function TextBlockMarkdown({
  text,
  isStreaming,
  onSendMessage,
  renderVisualCodeBlocks,
  cwd,
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
}: {
  text: string;
  isStreaming?: boolean;
  onSendMessage?: (content: string) => void;
  renderVisualCodeBlocks?: boolean;
  cwd?: string;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
}) {
  const imagePaths = useMemo(() => extractLocalImagePreviewPaths(text, cwd), [cwd, text]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: imagePaths.length > 0 ? 8 : 0 }}>
      <MarkdownRenderer
        content={text}
        cwd={cwd}
        onWidgetSendMessage={onSendMessage}
        renderVisualCodeBlocks={renderVisualCodeBlocks}
        isStreaming={isStreaming}
        renderer="streamdown"
        activeFilePath={activeFilePath}
        agentRunning={agentRunning}
        onApplyToFile={onApplyToFile}
        onRunCode={onRunCode}
        onOpenFileAtLine={onOpenFileAtLine}
        onAcceptDiff={onAcceptDiff}
      />
      {imagePaths.length > 0 && <LocalImagePathPreviewGrid imagePaths={imagePaths} />}
    </div>
  );
}

function WidgetLoadingPlaceholder() {
  return <SurfaceShimmer height={88} style={{ border: "1px solid var(--border)" }} />;
}

function ThinkingBlock({
  block,
  duration,
  isStreaming,
}: {
  block: ThinkingContent;
  duration?: number;
  isStreaming?: boolean;
}) {
  return (
    <Thinking
      content={block.thinking}
      durationLabel={duration !== undefined ? `${duration}s` : null}
      isStreaming={isStreaming}
      buttonStyle={{
        width: "100%",
        padding: "6px 10px",
        fontSize: 12,
      }}
      containerStyle={{ fontSize: 13 }}
      contentStyle={{ background: "var(--bg-panel)" }}
    />
  );
}

function ToolCallBlock({
  block,
  result,
  duration,
  isStreaming,
  cwd,
}: {
  block: ToolCallContent;
  result?: ToolResultMessage;
  duration?: number;
  isStreaming?: boolean;
  cwd?: string;
}) {
  const status = deriveToolStatus(result, isStreaming);
  const statusColor = getToolStatusColor(status);
  const isBash = block.toolName === "bash";

  return (
    <ToolCall
      tool={block}
      result={result}
      status={status}
      durationLabel={duration !== undefined ? `${duration}s` : null}
      cwd={cwd}
      titleStyle={{ color: statusColor }}
      collapsedPreviewBackground={`color-mix(in srgb, ${statusColor} 5%, transparent)`}
      buttonStyle={{
        display: "flex",
        alignItems: "center",
        gap: 7,
        width: "100%",
        padding: "6px 10px",
        background: "none",
        border: "none",
        color: "var(--text-muted)",
        cursor: "pointer",
        fontSize: 12,
        textAlign: "left",
        minWidth: 0,
      }}
      containerStyle={{
        border: `1px solid color-mix(in srgb, ${statusColor} 38%, transparent)`,
        background: `color-mix(in srgb, ${statusColor} 8%, transparent)`,
      }}
      notebookStyle={isBash}
    />
  );
}
