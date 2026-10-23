"use client";

import type { WrittenFile } from "@/lib/turn-written-files";

export function TurnWrittenFiles({
  files,
  onOpenFile,
}: {
  files: WrittenFile[];
  onOpenFile?: (filePath: string, fileName: string) => void;
}) {
  if (files.length === 0) return null;

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 5,
        margin: "4px 0 2px",
      }}
    >
      <span style={{ fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
        Files
      </span>
      {files.map((file) => {
        const name = file.relativePath.split("/").pop() ?? file.relativePath;
        return (
          <button
            key={file.filePath}
            type="button"
            title={file.filePath}
            onClick={() => onOpenFile?.(file.filePath, name)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              maxWidth: 260,
              padding: "2px 7px",
              fontSize: 10.5,
              color: "var(--text-muted)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 999,
              cursor: onOpenFile ? "pointer" : "default",
            }}
          >
            <svg
              width="9"
              height="9"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
            >
              <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
              {file.relativePath}
            </span>
          </button>
        );
      })}
    </div>
  );
}
