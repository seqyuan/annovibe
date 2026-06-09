"use client";

import { useEffect, useRef, useState } from "react";
import { encodeFilePathForApi, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { FileStatusBar, FileViewerBody, FileViewerEmptyState, FileViewerRoot } from "@/components/FileViewerParts";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";

interface IpynbCell {
  cell_type: "markdown" | "code" | "raw";
  source: string | string[];
  outputs?: IpynbOutput[];
  execution_count?: number | null;
}

interface IpynbOutput {
  output_type: "execute_result" | "display_data" | "stream" | "error";
  text?: string | string[];
  data?: Record<string, string | string[]>;
  execution_count?: number;
  name?: string;
}

const CODE_EXTS = new Set(["py", "r", "js", "ts", "bash", "sh", "sql"]);

function detectLanguage(code: string): string {
  const trimmed = code.trim();
  if (trimmed.startsWith("%%")) {
    const magic = trimmed.split("\n")[0].replace("%%", "").trim().split(" ")[0];
    if (magic === "bash" || magic === "sh") return "bash";
    if (magic === "R") return "r";
    if (magic === "sql") return "sql";
  }
  // Heuristic: common R patterns
  if (trimmed.match(/^(library|require)\s*\(/) || trimmed.match(/<-\s/) || trimmed.includes("%>%")) {
    return "r";
  }
  return "python";
}

function joinSource(source: string | string[]): string {
  return Array.isArray(source) ? source.join("") : source;
}

function outputToText(output: IpynbOutput): string | null {
  if (output.output_type === "stream") {
    const text = joinSource(output.text ?? "");
    return text.trim() || null;
  }
  if (output.output_type === "execute_result" || output.output_type === "display_data") {
    if (output.data?.["text/plain"]) {
      const text = joinSource(output.data["text/plain"]);
      return text.trim() || null;
    }
  }
  if (output.output_type === "error") {
    const ename = (output as { ename?: string }).ename ?? "Error";
    const evalue = (output as { evalue?: string }).evalue ?? "";
    return `${ename}: ${evalue}`;
  }
  return null;
}

function outputImages(output: IpynbOutput): Array<{ data: string; mimeType: string }> {
  const images: Array<{ data: string; mimeType: string }> = [];
  if (!output.data) return images;
  for (const mime of ["image/png", "image/jpeg", "image/svg+xml", "image/webp"]) {
    if (output.data[mime]) {
      const content = joinSource(output.data[mime]);
      images.push({ data: content, mimeType: mime });
    }
  }
  return images;
}

export function IpynbViewer({ filePath, cwd }: { filePath: string; cwd?: string }) {
  const [cells, setCells] = useState<IpynbCell[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    const encoded = encodeFilePathForApi(filePath);
    const src = `/api/files/${encoded}?type=read`;

    fetch(src)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { content?: string; error?: string };
        if (data.error) throw new Error(data.error);
        if (!data.content) throw new Error("Empty file");
        const nb = JSON.parse(data.content) as { cells?: IpynbCell[] };
        if (!nb.cells || !Array.isArray(nb.cells)) throw new Error("Invalid notebook format");
        setCells(nb.cells);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));

    // Watch for file changes
    const es = new EventSource(`/api/files/${encoded}?type=watch`);
    esRef.current = es;
    return () => {
      es.close();
      esRef.current = null;
    };
  }, [filePath]);

  if (loading) {
    return (
      <FileViewerRoot>
        <FileStatusBar pathLabel={getRelativeFilePath(filePath, cwd)} title={filePath} />
        <FileViewerEmptyState>Loading notebook...</FileViewerEmptyState>
      </FileViewerRoot>
    );
  }

  if (error || !cells) {
    return (
      <FileViewerRoot>
        <FileStatusBar pathLabel={getRelativeFilePath(filePath, cwd)} title={filePath} />
        <FileViewerEmptyState>{error ?? "Failed to load notebook"}</FileViewerEmptyState>
      </FileViewerRoot>
    );
  }

  return (
    <FileViewerRoot style={{ background: "var(--bg)", overflowY: "auto" }}>
      <FileStatusBar
        pathLabel={getRelativeFilePath(filePath, cwd)}
        title={`${getFileName(filePath)} · ${cells.length} cells`}
        style={{
          padding: "9px 12px",
          fontSize: 12,
          color: "var(--text-muted)",
        }}
      />
      <FileViewerBody style={{ padding: 0 }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          {cells.map((cell, index) => (
            <NotebookCell key={index} cell={cell} index={index} />
          ))}
        </div>
      </FileViewerBody>
    </FileViewerRoot>
  );
}

function NotebookCell({ cell, index }: { cell: IpynbCell; index: number }) {
  if (cell.cell_type === "markdown") {
    const source = joinSource(cell.source).trim();
    if (!source) return null;
    return (
      <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", background: "var(--bg)" }}>
        <MarkdownRenderer content={source} />
      </div>
    );
  }

  if (cell.cell_type === "code") {
    const source = joinSource(cell.source);
    const lang = detectLanguage(source);
    const execCount = cell.execution_count;
    const hasOutputs = cell.outputs && cell.outputs.length > 0;

    return (
      <div style={{ borderBottom: "1px solid var(--border)" }}>
        {/* Input cell */}
        <div style={{ display: "flex", background: "var(--bg-panel)" }}>
          <div style={{
            width: 48, flexShrink: 0,
            padding: "6px 0",
            textAlign: "center",
            fontSize: 10, fontFamily: "var(--font-mono)",
            color: "var(--text-dim)",
            userSelect: "none",
          }}>
            {execCount != null ? `[${execCount}]` : "[ ]"}
          </div>
          <div style={{ flex: 1, minWidth: 0, padding: "6px 12px 6px 0", overflow: "auto" }}>
            <pre style={{
              margin: 0,
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.6,
              color: "var(--text)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}>
              <code>{source}</code>
            </pre>
          </div>
        </div>

        {/* Output cells */}
        {hasOutputs && cell.outputs!.map((output, oi) => {
          const images = outputImages(output);
          const text = outputToText(output);

          if (output.output_type === "error") {
            return (
              <div key={oi} style={{
                display: "flex", background: "rgba(248,113,113,0.04)",
                borderTop: "1px solid rgba(248,113,113,0.15)",
              }}>
                <div style={{ width: 48, flexShrink: 0 }} />
                <div style={{ flex: 1, padding: "6px 12px 6px 0" }}>
                  <pre style={{
                    margin: 0, fontFamily: "var(--font-mono)", fontSize: 11,
                    lineHeight: 1.5, color: "#f87171",
                    whiteSpace: "pre-wrap", wordBreak: "break-word",
                  }}>{text}</pre>
                </div>
              </div>
            );
          }

          return (
            <div key={oi} style={{
              borderTop: "1px solid rgba(34,197,94,0.08)",
              background: "var(--bg-subtle)",
            }}>
              {images.length > 0 && (
                <div style={{ display: "flex" }}>
                  <div style={{ width: 48, flexShrink: 0 }} />
                  <div style={{ flex: 1, padding: "6px 0" }}>
                    {images.map((img, ii) => (
                      <img
                        key={ii}
                        src={`data:${img.mimeType};base64,${img.data}`}
                        alt={`output ${oi}`}
                        style={{ maxWidth: "100%", display: "block" }}
                      />
                    ))}
                  </div>
                </div>
              )}
              {text && (
                <div style={{ display: "flex" }}>
                  <div style={{ width: 48, flexShrink: 0 }} />
                  <div style={{ flex: 1, padding: "4px 12px 4px 0" }}>
                    <pre style={{
                      margin: 0, fontFamily: "var(--font-mono)", fontSize: 11,
                      lineHeight: 1.5, color: "var(--text-muted)",
                      whiteSpace: "pre-wrap", wordBreak: "break-word",
                      maxHeight: 300, overflow: "auto",
                    }}>{text}</pre>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // raw cells: show as plain text
  return (
    <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
      <pre style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-dim)", whiteSpace: "pre-wrap" }}>
        {joinSource(cell.source)}
      </pre>
    </div>
  );
}
