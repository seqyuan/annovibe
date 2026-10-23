"use client";

import { useEffect, useMemo, useState } from "react";
import { deriveToolStatus } from "@/components/ToolStatusBadge";
import {
  ProcessContextGroup,
  ProcessPanelContent,
  ProcessPanelGroup,
  ProcessPanelRoot,
  ProcessPanelSummary,
  ProcessPanelThinking,
  ProcessPanelTool,
  ProcessSummaryHeader,
  ProcessThinkingRow,
  ProcessToolRow,
} from "@/components/ProcessPanelParts";
import { buildProcessSummaryParts, getProcessToolMeta, groupProcessDisplayItems } from "@/components/process-panel-model";
import type { ProcessItem, ThinkingItem, ToolItem } from "@/components/process-panel-types";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

export interface ProcessPanelProps {
  tools: ToolCallContent[];
  results?: Map<string, ToolResultMessage>;
  durations?: Map<string, number>;
  thinkingBlocks?: ThinkingItem[];
  isStreaming?: boolean;
  cwd?: string;
}

const EMPTY_THINKING_BLOCKS: ThinkingItem[] = [];

function useIsMobile(breakpoint = 768): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [breakpoint]);

  return isMobile;
}

export function ProcessPanel({ tools, results, durations, thinkingBlocks = EMPTY_THINKING_BLOCKS, isStreaming, cwd }: ProcessPanelProps) {
  const isMobile = useIsMobile();
  const items = useMemo<ProcessItem[]>(() => {
    const next: ProcessItem[] = [];
    thinkingBlocks.forEach((block, index) => {
      next.push({
        type: "thinking",
        key: `thinking-${index}`,
        content: block.content,
        duration: block.duration,
        deferred: block.deferred,
        blockIndex: block.blockIndex,
        entryId: block.entryId,
        sessionId: block.sessionId,
      });
    });
    tools.forEach((tool) => {
      const result = results?.get(tool.toolCallId);
      next.push({
        type: "tool",
        tool,
        result,
        status: deriveToolStatus(result, isStreaming),
        duration: durations?.get(tool.toolCallId),
        meta: getProcessToolMeta(tool),
      });
    });
    return next;
  }, [durations, isStreaming, results, thinkingBlocks, tools]);

  const displayItems = useMemo(() => groupProcessDisplayItems(items, isStreaming), [isStreaming, items]);
  const toolItems = items.filter((item): item is ToolItem => item.type === "tool");
  const runningTools = toolItems.filter((item) => item.status === "running");
  const hasRunning = runningTools.length > 0;
  const [manuallyExpanded, setManuallyExpanded] = useState<boolean | null>(null);
  const defaultExpanded = isMobile ? false : (!!isStreaming || hasRunning);
  const expanded = manuallyExpanded ?? defaultExpanded;
  const total = toolItems.length + thinkingBlocks.length;
  const runningDescription = runningTools[runningTools.length - 1]?.meta.summary;

  if (total === 0) return null;

  const summaryParts = buildProcessSummaryParts(toolItems, thinkingBlocks);

  return (
    <ProcessPanelRoot>
      <ProcessSummaryHeader
        expanded={expanded}
        total={total}
        summary={summaryParts.join(" · ")}
        runningDescription={runningDescription}
        onToggle={() => setManuallyExpanded((value) => !(value ?? defaultExpanded))}
      />

      {expanded && (
        <ProcessPanelContent>
          {displayItems.map((item) => {
            if (item.type === "thinking") return <ProcessThinkingRow key={item.key} item={item} isStreaming={!!isStreaming} />;
            if (item.type === "contextGroup") return <ProcessContextGroup key={item.key} item={item} cwd={cwd} />;
            return <ProcessToolRow key={item.tool.toolCallId} item={item} cwd={cwd} />;
          })}
        </ProcessPanelContent>
      )}
    </ProcessPanelRoot>
  );
}

export {
  ProcessPanelContent,
  ProcessPanelGroup,
  ProcessPanelRoot,
  ProcessPanelSummary,
  ProcessPanelThinking,
  ProcessPanelTool,
};
