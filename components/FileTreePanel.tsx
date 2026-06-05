"use client";

import { useEffect, useState } from "react";
import { FileExplorer } from "./FileExplorer";

interface Props {
  cwd: string | null;
  refreshKey?: number;
  onOpenFile: (filePath: string, fileName: string) => void;
  onExploreFile?: (filePath: string, fileName: string) => void;
  onAtMention?: (relativePath: string) => void;
}

export function FileTreePanel({ cwd, refreshKey = 0, onOpenFile, onExploreFile, onAtMention }: Props) {
  const [searchQuery, setSearchQuery] = useState("");
  const [localRefreshKey, setLocalRefreshKey] = useState(0);

  useEffect(() => {
    setLocalRefreshKey((key) => key + 1);
  }, [refreshKey]);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)", overflow: "hidden" }}>
      <div style={{ padding: "9px 10px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Files</div>
            <div title={cwd ?? ""} style={{ marginTop: 2, fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
              {cwd ?? "No project selected"}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLocalRefreshKey((key) => key + 1)}
            disabled={!cwd}
            title="Refresh files"
            style={{
              width: 28,
              height: 28,
              padding: 0,
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg)",
              color: "var(--text-muted)",
              cursor: cwd ? "pointer" : "not-allowed",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              opacity: cwd ? 1 : 0.55,
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 0 1-15.3 6.4" />
              <path d="M3 12A9 9 0 0 1 18.3 5.6" />
              <path d="M18 2v4h4" />
              <path d="M6 22v-4H2" />
            </svg>
          </button>
        </div>
        <div style={{ position: "relative", marginTop: 9 }}>
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              position: "absolute",
              left: 8,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-dim)",
              pointerEvents: "none",
            }}
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.4" />
            <path d="M10.4 10.4 13.2 13.2" />
          </svg>
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Filter files..."
            disabled={!cwd}
            style={{
              width: "100%",
              height: 30,
              boxSizing: "border-box",
              padding: "0 28px 0 26px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
              fontSize: 12,
              outline: "none",
              opacity: cwd ? 1 : 0.6,
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title="Clear filter"
              style={{
                position: "absolute",
                right: 4,
                top: "50%",
                transform: "translateY(-50%)",
                width: 20,
                height: 20,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                border: "none",
                borderRadius: 4,
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                padding: 0,
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <line x1="2" y1="2" x2="8" y2="8" />
                <line x1="8" y1="2" x2="2" y2="8" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        {cwd ? (
          <FileExplorer
            cwd={cwd}
            onOpenFile={onOpenFile}
            onExploreFile={onExploreFile}
            refreshKey={localRefreshKey}
            onAtMention={onAtMention}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
          />
        ) : (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 18, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
            Select a project to browse files.
          </div>
        )}
      </div>
    </div>
  );
}
