"use client";

import { useMemo } from "react";
import { CodeBlock, CodeBlockHeader, CodeBlockHeaderAction } from "@/components/CodeBlock";
import { FileDiffView, type FileDiffLine } from "@/components/FileViewerParts";
import { parseUnifiedDiff } from "@/lib/diff-parser";

interface DiffBlockProps {
  code: string;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
  agentRunning?: boolean;
}

function estimateDiffStats(lines: FileDiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "added") added++;
    if (line.type === "removed") removed++;
  }
  return { added, removed };
}

export function DiffBlock({ code, onAcceptDiff, agentRunning }: DiffBlockProps) {
  const parsed = useMemo(() => parseUnifiedDiff(code), [code]);
  const stats = useMemo(() => estimateDiffStats(parsed.lines), [parsed.lines]);

  return (
    <CodeBlock
      className="markdown-code-block markdown-code-block-chat"
      style={{
        marginTop: 4,
        marginBottom: 4,
      }}
    >
      <CodeBlockHeader
        title={
          <span>
            diff {parsed.filePath && <span style={{ opacity: 0.7 }}>{parsed.filePath}</span>}
            {" "}
            <span style={{ color: "var(--text-dim)", fontWeight: 400 }}>
              (<span style={{ color: "#16a34a" }}>+{stats.added}</span> /{" "}
              <span style={{ color: "#dc2626" }}>-{stats.removed}</span>)
            </span>
          </span>
        }
        actions={
          onAcceptDiff && !agentRunning ? (
            <CodeBlockHeaderAction
              onClick={() => onAcceptDiff(code, parsed.filePath)}
              title="Ask the agent to apply this diff"
              ariaLabel="Ask the agent to apply this diff"
              label="apply"
              activeLabel="apply"
              active={false}
            />
          ) : undefined
        }
      />
      <FileDiffView diff={parsed.lines} emptyLabel="No changes detected" />
    </CodeBlock>
  );
}
