"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CodeMirrorEditor } from "@/components/CodeMirrorEditor";
import { DataTableViewer } from "@/components/DataTableViewer";
import { FileCodeSurface } from "@/components/FileCodeSurface";
import {
  FileDiffView,
  FileToolbarButton,
  FileViewerBody,
  FileViewerEmptyState,
  FileViewerRoot,
  FileStatusBar,
  LiveIndicator,
  SegmentedToggle,
  formatFileSize,
} from "@/components/FileViewerParts";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { FileDownloadButton } from "@/components/FileDownloadButton";
import { useTheme } from "@/hooks/useTheme";
import { encodeFilePathForApi, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import type { FileViewerState } from "@/lib/file-viewer-state";

interface Props {
  filePath: string;
  cwd?: string;
  onOpenFile?: (filePath: string, fileName: string) => void;
  scrollToLine?: number | null;
  viewerState?: FileViewerState;
  onViewerStateChange?: (state: FileViewerState) => void;
}

const LARGE_TEXT_LINE_LIMIT = 50000;
const LARGE_TABLE_ROW_LIMIT = 5000;
const LARGE_TABLE_COL_LIMIT = 100;

interface FileData {
  content: string;
  language: string;
  size: number;
  mtime?: string;
}

type DiffLine =
  | { type: "unchanged"; text: string; lineNo: number }
  | { type: "removed"; text: string; lineNo: number }
  | { type: "added"; text: string; lineNo: number };

function getTableDelimiter(filePath: string): "," | "\t" | null {
  const base = getFileName(filePath);
  const ext = base.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv") return ",";
  if (ext === "tsv") return "\t";
  return null;
}


function getHtmlPreviewBaseHref(filePath: string) {
  const dirPath = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : ".";
  const encodedDir = encodeFilePathForApi(dirPath);
  return `/api/files/${encodedDir}/?type=read&raw=1`;
}

function buildHtmlPreview(content: string, filePath: string) {
  const baseHref = getHtmlPreviewBaseHref(filePath);
  const baseTag = `<base href="${baseHref}">`;

  let next = content;
  if (/<head(\s[^>]*)?>/i.test(next)) {
    next = next.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${baseTag}`);
  } else if (/<html(\s[^>]*)?>/i.test(next)) {
    next = next.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${baseTag}</head>`);
  } else {
    next = `<!doctype html><html><head>${baseTag}</head><body>${next}</body></html>`;
  }

  return next
    .replace(/<script\b/gi, '<script data-annovibe-disabled="true" type="application/json"')
    .replace(/\s(?:on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

function diffLines(oldLines: string[], newLines: string[]): DiffLine[] {
  const m = oldLines.length;
  const n = newLines.length;
  const max = m + n;
  const v: number[] = new Array(2 * max + 1).fill(0);
  const trace: number[][] = [];

  for (let d = 0; d <= max; d++) {
    trace.push([...v]);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[k - 1 + max] < v[k + 1 + max])) {
        x = v[k + 1 + max];
      } else {
        x = v[k - 1 + max] + 1;
      }
      let y = x - k;
      while (x < m && y < n && oldLines[x] === newLines[y]) {
        x++;
        y++;
      }
      v[k + max] = x;
      if (x >= m && y >= n) {
        const result: DiffLine[] = [];
        let cx = m;
        let cy = n;
        for (let dd = d; dd > 0; dd--) {
          const pv = trace[dd - 1];
          const pk = cx - cy;
          let prevK: number;
          if (pk === -dd || (pk !== dd && pv[pk - 1 + max] < pv[pk + 1 + max])) {
            prevK = pk + 1;
          } else {
            prevK = pk - 1;
          }
          const prevX = pv[prevK + max];
          const prevY = prevX - prevK;
          while (cx > prevX && cy > prevY) {
            cx--;
            cy--;
            result.unshift({ type: "unchanged", text: oldLines[cx], lineNo: cx + 1 });
          }
          if (dd > 0) {
            if (cx > prevX) {
              cx--;
              result.unshift({ type: "removed", text: oldLines[cx], lineNo: cx + 1 });
            } else {
              cy--;
              result.unshift({ type: "added", text: newLines[cy], lineNo: cy + 1 });
            }
          }
        }
        while (cx > 0 && cy > 0) {
          cx--;
          cy--;
          result.unshift({ type: "unchanged", text: oldLines[cx], lineNo: cx + 1 });
        }
        return result;
      }
    }
  }

  return [
    ...oldLines.map((text, index) => ({ type: "removed" as const, text, lineNo: index + 1 })),
    ...newLines.map((text, index) => ({ type: "added" as const, text, lineNo: index + 1 })),
  ];
}

function DiffView({ oldContent, newContent, language }: { oldContent: string; newContent: string; language: string }) {
  void language;
  const oldLines = oldContent.split("\n");
  const newLines = newContent.split("\n");
  const diff = diffLines(oldLines, newLines);
  return <FileDiffView diff={diff} />;
}

export function TextFileViewer({ filePath, cwd, onOpenFile, scrollToLine, viewerState, onViewerStateChange }: Props) {
  const { isDark } = useTheme();
  const initialViewerStateRef = useRef(viewerState);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const scrollRestoredRef = useRef(false);
  const scrollReportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modeReportMountedRef = useRef(false);
  const onViewerStateChangeRef = useRef(onViewerStateChange);
  onViewerStateChangeRef.current = onViewerStateChange;
  const [data, setData] = useState<FileData | null>(null);
  const [prevContent, setPrevContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(viewerState?.previewMode ?? false);
  const [viewMode, setViewMode] = useState<"source" | "diff">(viewerState?.viewMode ?? "source");
  const [wrapLines, setWrapLines] = useState(viewerState?.wrapLines ?? false);
  const [htmlPreviewVersion, setHtmlPreviewVersion] = useState(0);
  const [watching, setWatching] = useState(false);
  const [changeCount, setChangeCount] = useState(0);
  const [editing, setEditing] = useState(false);
  const [editedContent, setEditedContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [externalChangeWhileEditing, setExternalChangeWhileEditing] = useState(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [editBaseMtime, setEditBaseMtime] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const editingRef = useRef(false);
  editingRef.current = editing;

  const fetchContent = useCallback((nextFilePath: string, isRefresh = false) => {
    const encoded = encodeFilePathForApi(nextFilePath);
    return fetch(`/api/files/${encoded}?type=read`)
      .then((response) => response.json())
      .then((nextData: FileData & { error?: string }) => {
        if (nextData.error) {
          setError(nextData.error);
          return null;
        }
        if (isRefresh) {
          setData((prev) => {
            if (prev) setPrevContent(prev.content);
            return nextData;
          });
          setChangeCount((count) => count + 1);
        } else {
          setData(nextData);
        }
        setError(null);
        return nextData;
      })
      .catch((fetchError) => {
        setError(String(fetchError));
        return null;
      });
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setData(null);
    setPrevContent(null);
    setPreviewMode(initialViewerStateRef.current?.previewMode ?? false);
    setViewMode(initialViewerStateRef.current?.viewMode ?? "source");
    setWrapLines(initialViewerStateRef.current?.wrapLines ?? false);
    scrollRestoredRef.current = false;
    setHtmlPreviewVersion(0);
    setChangeCount(0);
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    fetchContent(filePath)
      .then((nextData) => {
        if (
          initialViewerStateRef.current?.previewMode === undefined
          && (nextData?.language === "markdown" || getTableDelimiter(filePath))
        ) {
          setPreviewMode(true);
        }
      })
      .finally(() => setLoading(false))
      .catch(() => {}); // prevent unhandled rejection from fetchContent

    const encoded = encodeFilePathForApi(filePath);
    const es = new EventSource(`/api/files/${encoded}?type=watch`);
    esRef.current = es;

    es.addEventListener("connected", () => {
      setWatching(true);
    });

    es.addEventListener("change", () => {
      if (editingRef.current) {
        setExternalChangeWhileEditing(true);
      } else {
        fetchContent(filePath, true);
      }
    });

    es.addEventListener("error", () => {
      setWatching(false);
      // Close on error to stop Safari's infinite retry loop.
      // Safari auto-reconnects on EventSource error by default;
      // without close(), repeated failures can crash the tab on iOS.
      es.close();
    });

    es.onerror = () => {
      setWatching(false);
      es.close();
    };

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [filePath, fetchContent]);

  const handleStartEdit = useCallback(() => {
    if (!data) return;
    setEditing(true);
    setEditedContent(data.content);
    setEditBaseMtime(data.mtime ?? null);
    setSaveConflict(false);
    setSaveError(null);
    setExternalChangeWhileEditing(false);
    setPreviewMode(false);
    setViewMode("source");
  }, [data]);

  const handleSave = useCallback(async (force = false) => {
    const encoded = encodeFilePathForApi(filePath);
    setSaving(true);
    setSaveConflict(false);
    setSaveError(null);
    try {
      const response = await fetch(`/api/files/${encoded}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: editedContent,
          ...(force || !editBaseMtime ? {} : { baseMtime: editBaseMtime }),
        }),
      });
      if (response.status === 409) {
        const body = await response.json().catch(() => ({ error: "File changed on disk since it was opened" }));
        setSaveConflict(true);
        setExternalChangeWhileEditing(true);
        throw new Error((body as { error?: string }).error ?? "File changed on disk since it was opened");
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({ error: String(response.status) }));
        throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`);
      }
      const refreshed = await fetchContent(filePath, true);
      setEditBaseMtime(refreshed?.mtime ?? null);
      setEditing(false);
      setExternalChangeWhileEditing(false);
      setSaveConflict(false);
    } catch (saveErr) {
      setSaveError(saveErr instanceof Error ? saveErr.message : String(saveErr));
    } finally {
      setSaving(false);
    }
  }, [editBaseMtime, editedContent, fetchContent, filePath]);

  const handleCancelEdit = useCallback(() => {
    setEditing(false);
    setExternalChangeWhileEditing(false);
    setSaveConflict(false);
    setSaveError(null);
    setEditBaseMtime(null);
  }, []);

  const handleRefreshHtmlPreview = useCallback(() => {
    setHtmlPreviewVersion((version) => version + 1);
  }, []);

  const handleAcceptExternalChange = useCallback(async () => {
    const fresh = await fetchContent(filePath, true);
    if (!fresh) return;
    setEditedContent(fresh.content);
    setEditBaseMtime(fresh.mtime ?? null);
    setExternalChangeWhileEditing(false);
    setSaveConflict(false);
    setSaveError(null);
    setError(null);
  }, [fetchContent, filePath]);

  const fileContent = data?.content ?? "";
  const language = data?.language ?? "";
  const isHtml = language === "html";
  const isMarkdown = language === "markdown";
  const tableDelimiter = getTableDelimiter(filePath);
  const isTable = tableDelimiter !== null;
  const lines = fileContent.split("\n");
  const hasDiff = data !== null && prevContent !== null && prevContent !== fileContent;
  const htmlPreviewDoc = useMemo(() => (isHtml ? buildHtmlPreview(fileContent, filePath) : ""), [fileContent, filePath, isHtml]);
  const isLargeText = !isHtml && !isMarkdown && !isTable && lines.length > LARGE_TEXT_LINE_LIMIT;

  const reportViewerState = useCallback(() => {
    if (!onViewerStateChangeRef.current) return;
    onViewerStateChangeRef.current({
      scrollTop: bodyRef.current?.scrollTop ?? 0,
      previewMode,
      viewMode,
      wrapLines,
    });
  }, [previewMode, viewMode, wrapLines]);

  // Restore the saved scroll position once the content has rendered.
  useEffect(() => {
    if (!data || scrollRestoredRef.current) return;
    scrollRestoredRef.current = true;
    const target = initialViewerStateRef.current?.scrollTop ?? 0;
    if (target <= 0) return;
    const frame = requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = target;
    });
    return () => cancelAnimationFrame(frame);
  }, [data]);

  // Report mode changes immediately, but skip the initial mount (which must not
  // overwrite the restored scrollTop with 0).
  useEffect(() => {
    if (!modeReportMountedRef.current) {
      modeReportMountedRef.current = true;
      return;
    }
    reportViewerState();
  }, [reportViewerState]);

  const handleBodyScroll = useCallback(() => {
    if (!onViewerStateChangeRef.current || scrollReportTimerRef.current) return;
    scrollReportTimerRef.current = setTimeout(() => {
      scrollReportTimerRef.current = null;
      reportViewerState();
    }, 150);
  }, [reportViewerState]);

  useEffect(() => () => {
    if (scrollReportTimerRef.current) clearTimeout(scrollReportTimerRef.current);
  }, []);
  const isLargeTable = isTable && (() => {
    if (lines.length > LARGE_TABLE_ROW_LIMIT) return true;
    const sampleCols = lines.slice(0, 25).reduce((max, line) => Math.max(max, line.split(tableDelimiter ?? ",").length), 0);
    return sampleCols > LARGE_TABLE_COL_LIMIT;
  })();

  const htmlPreviewUrl = useMemo(() => {
    if (!isHtml) return "";
    const separator = getHtmlPreviewBaseHref(filePath).includes("?") ? "&" : "?";
    return `${getHtmlPreviewBaseHref(filePath)}${encodeURIComponent(getFileName(filePath))}${separator}v=${htmlPreviewVersion}`;
  }, [filePath, htmlPreviewVersion, isHtml]);

  if (loading) {
    return (
      <FileViewerEmptyState>Loading...</FileViewerEmptyState>
    );
  }

  if (error) {
    return (
      <FileViewerEmptyState tone="error">{error}</FileViewerEmptyState>
    );
  }

  if (!data) return null;

  return (
    <FileViewerRoot>
      <FileStatusBar
        pathLabel={getRelativeFilePath(filePath, cwd)}
        title={filePath}
        trailing={(
          <>
            <span>{data.language}</span>
            {viewMode === "source" && <span>{lines.length} lines</span>}
            <span>{formatFileSize(data.size)}</span>
            <FileDownloadButton filePath={filePath} />
            <LiveIndicator watching={watching} />

            {!editing ? (
              <FileToolbarButton
                onClick={handleStartEdit}
                title="Edit file"
                style={{ fontWeight: 600 }}
              >
                Edit
              </FileToolbarButton>
            ) : (
              <>
                {(externalChangeWhileEditing || saveConflict || saveError) && (
                  <span
                    title="File changed on disk while editing"
                    style={{
                      padding: "2px 8px",
                      fontSize: 11,
                      background: "rgba(234,179,8,0.1)",
                      color: "#b8860b",
                      border: "1px solid rgba(234,179,8,0.3)",
                      borderRadius: 5,
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                    {saveError ?? "External change"}
                    {(externalChangeWhileEditing || saveConflict) && (
                      <FileToolbarButton
                        onClick={handleAcceptExternalChange}
                        style={{
                          marginLeft: 4,
                          fontSize: 10,
                          background: "rgba(234,179,8,0.2)",
                          color: "#b8860b",
                          border: "1px solid rgba(234,179,8,0.3)",
                          borderRadius: 3,
                          fontWeight: 600,
                        }}
                      >
                        Reload
                      </FileToolbarButton>
                    )}
                    {saveConflict && (
                      <FileToolbarButton
                        onClick={() => void handleSave(true)}
                        disabled={saving}
                        emphasis="danger"
                        style={{
                          marginLeft: 4,
                          fontSize: 10,
                          borderRadius: 3,
                          fontWeight: 600,
                        }}
                      >
                        Overwrite
                      </FileToolbarButton>
                    )}
                  </span>
                )}
                <FileToolbarButton
                  onClick={() => void handleSave()}
                  disabled={saving}
                  title="Save file (Ctrl+S)"
                  emphasis="primary"
                  style={{ fontWeight: 600 }}
                >
                  {saving ? "Saving…" : "Save"}
                </FileToolbarButton>
                <FileToolbarButton
                  onClick={handleCancelEdit}
                  title="Cancel editing"
                  emphasis="danger"
                  style={{ fontWeight: 600 }}
                >
                  Cancel
                </FileToolbarButton>
              </>
            )}

            {hasDiff && (
              <SegmentedToggle
                options={[
                  {
                    key: "source",
                    label: "Source",
                    active: viewMode === "source",
                    onClick: () => setViewMode("source"),
                  },
                  {
                    key: "diff",
                    label: <>Diff {changeCount > 0 && <span style={{ color: "#4ade80", marginLeft: 2 }}>+{changeCount}</span>}</>,
                    active: viewMode === "diff",
                    onClick: () => setViewMode("diff"),
                  },
                ]}
              />
            )}

            {viewMode === "source" && !previewMode && (
              <FileToolbarButton
                onClick={() => setWrapLines((value) => !value)}
                title={wrapLines ? "Disable word wrap" : "Enable word wrap"}
                active={wrapLines}
              >
                wrap
              </FileToolbarButton>
            )}

            {isHtml && previewMode && (
              <>
                <FileToolbarButton
                  onClick={handleRefreshHtmlPreview}
                  title="Reload the HTML preview"
                >
                  Refresh preview
                </FileToolbarButton>
                {htmlPreviewUrl && (
                  <FileToolbarButton
                    onClick={() => window.open(htmlPreviewUrl, "_blank", "noopener,noreferrer")}
                    title="Open HTML preview in a new tab"
                  >
                    Open in new tab
                  </FileToolbarButton>
                )}
              </>
            )}

            {isHtml && viewMode === "source" && (
              <SegmentedToggle
                options={[
                  {
                    key: "code",
                    label: "Code",
                    active: !previewMode,
                    onClick: () => setPreviewMode(false),
                  },
                  {
                    key: "preview",
                    label: "Preview",
                    active: previewMode,
                    onClick: () => setPreviewMode(true),
                  },
                ]}
              />
            )}

            {isMarkdown && viewMode === "source" && (
              <SegmentedToggle
                options={[
                  {
                    key: "preview",
                    label: "Preview",
                    active: previewMode,
                    onClick: () => setPreviewMode(true),
                  },
                  {
                    key: "raw",
                    label: editing ? "Edit" : "Raw",
                    active: !previewMode,
                    onClick: () => setPreviewMode(false),
                  },
                ]}
              />
            )}

            {isTable && viewMode === "source" && (
              <SegmentedToggle
                options={[
                  {
                    key: "table",
                    label: "Table",
                    active: previewMode,
                    onClick: () => setPreviewMode(true),
                  },
                  {
                    key: "raw",
                    label: "Raw",
                    active: !previewMode,
                    onClick: () => setPreviewMode(false),
                  },
                ]}
              />
            )}
          </>
        )}
      />

      <FileViewerBody bodyRef={bodyRef} onScroll={handleBodyScroll}>
        {editing && !(isMarkdown && previewMode) ? (
          <CodeMirrorEditor
            initialContent={editedContent}
            language={data.language}
            isDark={isDark}
            onChange={setEditedContent}
            onSave={() => void handleSave()}
            scrollToLine={scrollToLine}
          />
        ) : editing && isMarkdown && previewMode ? (
          <MarkdownRenderer
            content={editedContent}
            className="markdown-body markdown-file-preview"
            codeBlockVariant="file"
            cwd={cwd}
            baseFilePath={filePath}
            onOpenLocalFile={onOpenFile}
            style={{ padding: "28px 36px", maxWidth: 920, margin: "0 auto" }}
          />
        ) : viewMode === "diff" && hasDiff ? (
          <DiffView oldContent={prevContent!} newContent={data.content} language={data.language} />
        ) : isHtml && previewMode ? (
          <iframe
            key={htmlPreviewVersion}
            srcDoc={htmlPreviewDoc}
            sandbox=""
            style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
            title="HTML preview"
          />
        ) : isMarkdown && previewMode ? (
          <MarkdownRenderer
            content={data.content}
            className="markdown-body markdown-file-preview"
            codeBlockVariant="file"
            cwd={cwd}
            baseFilePath={filePath}
            onOpenLocalFile={onOpenFile}
            style={{ padding: "28px 36px", maxWidth: 920, margin: "0 auto" }}
          />
        ) : isTable && previewMode && tableDelimiter ? (
          isLargeTable ? (
            <FileViewerEmptyState>
              Table preview disabled for very large files. Switch to Raw mode or export the file.
            </FileViewerEmptyState>
          ) : (
            <DataTableViewer
              content={data.content}
              delimiter={tableDelimiter}
              fileName={getFileName(filePath)}
            />
          )
        ) : isLargeText ? (
          <FileViewerEmptyState>
            Text preview is too large for the rich viewer. Use Edit/Raw workflows instead.
          </FileViewerEmptyState>
        ) : (
          <FileCodeSurface
            code={data.content}
            language={data.language}
            isDark={isDark}
            wrapLines={wrapLines}
            scrollToLine={scrollToLine}
          />
        )}
      </FileViewerBody>
    </FileViewerRoot>
  );
}
