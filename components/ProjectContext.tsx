"use client";

import { useEffect, useState } from "react";

interface Props {
  cwd: string | null;
  onOpenFile: (filePath: string, fileName: string) => void;
}

interface ContextFile {
  name: string;
  path: string;
  label: string;
  description: string;
  exists: boolean;
  size?: number;
  isGlobal: boolean;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProjectContext({ cwd, onOpenFile }: Props) {
  const [files, setFiles] = useState<ContextFile[]>([]);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    async function check() {
      const results: ContextFile[] = [];

      // Global: SOUL.md
      try {
        const res = await fetch("/api/soul");
        const data = await res.json() as { content?: string; exists?: boolean; size?: number };
        results.push({
          name: "SOUL.md",
          path: "SOUL.md", // special path handled by /api/soul
          label: "SOUL.md",
          description: "Global persona, voice, tone, and working style",
          exists: data.exists ?? false,
          size: data.size,
          isGlobal: true,
        });
      } catch {
        results.push({ name: "SOUL.md", path: "", label: "SOUL.md", description: "Global persona, voice, tone, and working style", exists: false, isGlobal: true });
      }

      // Global: HARNESS.md
      try {
        const res = await fetch("/api/harness");
        const data = await res.json() as { content?: string; exists?: boolean; size?: number };
        results.push({
          name: "HARNESS.md",
          path: "HARNESS.md",
          label: "HARNESS.md",
          description: "Behavioral constraints & output guidelines",
          exists: data.exists ?? false,
          size: data.size,
          isGlobal: true,
        });
      } catch {
        results.push({ name: "HARNESS.md", path: "", label: "HARNESS.md", description: "Behavioral constraints", exists: false, isGlobal: true });
      }

      // Project-level files
      if (cwd) {
        const projectFiles = [
          { name: "AGENTS.md", description: "Project instructions (auto-loaded by pi)" },
          { name: "MEMORY.md", description: "Self-updating project memory & analysis log" },
          { name: "CONTEXT.md", description: "Stable project facts, conventions, and working assumptions" },
        ];

        for (const pf of projectFiles) {
          try {
            const encoded = encodeURIComponent(`${cwd}/${pf.name}`.replace(/^\//, ""));
            const res = await fetch(`/api/files/${encoded}?type=read`);
            if (res.ok) {
              const data = await res.json() as { size?: number; error?: string };
              if (!data.error) {
                results.push({
                  name: pf.name,
                  path: `${cwd}/${pf.name}`,
                  label: pf.name,
                  description: pf.description,
                  exists: true,
                  size: data.size,
                  isGlobal: false,
                });
                continue;
              }
            }
          } catch { /* ignore */ }
          results.push({
            name: pf.name,
            path: cwd ? `${cwd}/${pf.name}` : "",
            label: pf.name,
            description: pf.description,
            exists: false,
            isGlobal: false,
          });
        }
      }

      setFiles(results);
    }

    check();
  }, [cwd]);

  const globalFiles = files.filter((f) => f.isGlobal);
  const projectFiles = files.filter((f) => !f.isGlobal);
  const hasAny = files.some((f) => f.exists);

  return (
    <div style={{ borderTop: "1px solid var(--border)", flexShrink: 0 }}>
      <button
        onClick={() => setCollapsed((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          padding: "6px 12px",
          background: "none",
          border: "none",
          color: "var(--text-dim)",
          cursor: "pointer",
          fontSize: 11,
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        <svg
          width="8" height="8" viewBox="0 0 8 8" fill="none"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          style={{
            transform: collapsed ? "rotate(-90deg)" : "none",
            transition: "transform 0.15s",
          }}
        >
          <polyline points="1.5 2.5 4 5 6.5 2.5" />
        </svg>
        Context
        {hasAny && (
          <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--accent)" }}>
            {files.filter((f) => f.exists).length}
          </span>
        )}
      </button>
      {!collapsed && (
        <div style={{ padding: "0 8px 6px" }}>

          {/* Global section */}
          <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", padding: "2px 8px 4px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Global
          </div>
          {globalFiles.map((file) => {
            const isSoul = file.name === "SOUL.md";
            const isHarness = file.name === "HARNESS.md";
            const specialPath = isSoul ? "__soul__" : isHarness ? "__harness__" : null;
            return (
              <ContextFileItem
                key={file.name}
                file={file}
                cwd={cwd}
                onOpen={file.exists && specialPath ? () => onOpenFile(specialPath, file.name) : undefined}
                onCreate={!file.exists && specialPath ? () => onOpenFile(specialPath, file.name) : undefined}
              />
            );
          })}

          {/* Project section */}
          {cwd && (
            <>
              <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", padding: "2px 8px 4px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                Project
              </div>
              {projectFiles.map((file) => (
                <ContextFileItem
                  key={file.name}
                  file={file}
                  cwd={cwd}
                  onOpen={file.exists ? () => onOpenFile(file.path, file.name) : undefined}
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ContextFileItem({ file, onOpen, onCreate }: {
  file: ContextFile;
  cwd: string | null;
  onOpen?: () => void;
  onCreate?: () => void;
}) {
  return (
    <button
      onClick={onOpen ?? onCreate}
      title={file.description}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        padding: "5px 8px",
        background: "none",
        border: "none",
        borderRadius: 5,
        color: file.exists ? "var(--text-muted)" : "var(--text-dim)",
        cursor: file.exists || onCreate ? "pointer" : "default",
        fontSize: 12,
        textAlign: "left",
        opacity: file.exists || onCreate ? 1 : 0.55,
      }}
      onMouseEnter={(e) => {
        if (file.exists || onCreate) {
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text)";
        }
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "none";
        e.currentTarget.style.color = file.exists ? "var(--text-muted)" : "var(--text-dim)";
      }}
    >
      <span style={{ fontSize: 12, flexShrink: 0 }}>
        {file.exists ? "📝" : "➕"}
      </span>
      <span style={{
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}>
        {file.label}
      </span>
      {file.exists && file.size !== undefined && (
        <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-dim)" }}>
          {formatSize(file.size)}
        </span>
      )}
    </button>
  );
}
