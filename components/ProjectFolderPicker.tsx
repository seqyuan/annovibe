"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface FolderEntry {
  name: string;
  path: string;
  hidden: boolean;
}

interface Crumb {
  name: string;
  path: string;
}

interface BrowseResponse {
  current: string;
  parent: string | null;
  directories: FolderEntry[];
  crumbs: Crumb[];
  home: string;
  drives: string[];
  truncated?: boolean;
}

interface ProjectFolderPickerProps {
  open: boolean;
  initialPath?: string | null;
  onClose: () => void;
  onSelect: (path: string) => void;
}

const SLOW_SCAN_DELAY_MS = 300;
const PARENT_LEG_WAIT_MS = 200;
const DRAFT_PREVIEW_DEBOUNCE_MS = 250;
const HOME_LABEL = "Home";

/* ---------- pure helpers ---------- */

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Breadcrumb rows: inside the home subtree the chain starts at "Home". */
function displayCrumbs(listing: BrowseResponse, homeLabel: string): Crumb[] {
  const homeIndex = listing.crumbs.findIndex((crumb) => crumb.path === listing.home);
  if (homeIndex === -1) return listing.crumbs;
  const tail = listing.crumbs.slice(homeIndex + 1);
  return [{ name: homeLabel, path: listing.home, }, ...tail];
}

function separatorOf(listing: BrowseResponse): "\\" | "/" {
  return listing.home.includes("\\") ? "\\" : "/";
}

/** The listed level as a directory part: its own path, separator-terminated. */
function levelDirectory(listing: BrowseResponse): string {
  const sep = separatorOf(listing);
  return listing.current.endsWith(sep) ? listing.current : `${listing.current}${sep}`;
}

interface ScannedDirectory {
  readonly directory: string;
  readonly landed: string;
}

/** Everything through the last separator, or null with no separator typed. */
function draftDirectory(listing: BrowseResponse, draft: string): string | null {
  const cut = separatorOf(listing) === "\\"
    ? Math.max(draft.lastIndexOf("\\"), draft.lastIndexOf("/"))
    : draft.lastIndexOf("/");
  return cut === -1 ? null : draft.slice(0, cut + 1);
}

function readDraft(
  listing: BrowseResponse,
  draft: string,
  scanned: ScannedDirectory | null,
): { directory: string | null; tail: string | null } {
  const directory = draftDirectory(listing, draft);
  if (directory === null) return { directory: null, tail: null };
  const answers = directory === levelDirectory(listing)
    || (scanned !== null && scanned.directory === directory && scanned.landed === listing.current);
  return { directory, tail: answers ? draft.slice(directory.length) : null };
}

function visibleEntries(
  entries: readonly FolderEntry[],
  selectedPath: string | null,
  showHidden: boolean,
  filterPrefix: string | null,
): readonly FolderEntry[] {
  const needle = filterPrefix === null ? "" : filterPrefix.toLowerCase();
  const displayable = (entry: FolderEntry): boolean => showHidden || !entry.hidden || needle.startsWith(".");
  const matches = (entry: FolderEntry): boolean => displayable(entry) && entry.name.toLowerCase().startsWith(needle);
  const narrowing = needle !== "" && entries.some(matches);
  return entries.filter((entry) => {
    if (entry.path === selectedPath) return true;
    if (narrowing) return matches(entry);
    return showHidden || !entry.hidden;
  });
}

/* ---------- inline styles ---------- */

const columnStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  flex: "1 1 0",
  minWidth: 256,
  overflowY: "auto",
  paddingRight: 8,
};

const rowStyle: React.CSSProperties = {
  width: "100%",
  display: "flex",
  alignItems: "center",
  gap: 5,
  height: 28,
  flex: "none",
  padding: "0 6px",
  border: "none",
  borderRadius: 6,
  background: "transparent",
  textAlign: "left",
  cursor: "pointer",
  color: "var(--text)",
  fontSize: 12.5,
  fontFamily: "inherit",
};

const rowSelectedStyle: React.CSSProperties = {
  background: "var(--bg-selected)",
};

const rowNameStyle: React.CSSProperties = {
  flex: "1 1 0",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontSize: 12.5,
};

/* ---------- one Miller column ---------- */

function LevelColumn({ entries, selectedPath, busy, onPick, showHidden, filterPrefix }: {
  entries: readonly FolderEntry[];
  selectedPath: string | null;
  busy: boolean;
  onPick: (entry: FolderEntry) => void;
  showHidden: boolean;
  filterPrefix: string | null;
}) {
  const visible = visibleEntries(entries, selectedPath, showHidden, filterPrefix);
  return (
    <div style={columnStyle} role="list">
      {visible.map((entry) => {
        const selected = entry.path === selectedPath;
        return (
          <button
            key={entry.path}
            type="button"
            role="listitem"
            aria-current={selected || undefined}
            disabled={busy}
            onClick={() => onPick(entry)}
            title={entry.path}
            style={{ ...rowStyle, ...(selected ? rowSelectedStyle : null) }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: selected ? "var(--accent)" : "var(--text-muted)" }}>
              <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2.5h6.5A2.5 2.5 0 0 1 21 9v8.5A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z" />
            </svg>
            <span style={rowNameStyle}>{entry.name}</span>
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--text-dim)" }}>
              <polyline points="3.5 2 6.5 5 3.5 8" />
            </svg>
          </button>
        );
      })}
    </div>
  );
}

/* ---------- dialog ---------- */

export function ProjectFolderPicker({ open, initialPath, onClose, onSelect }: ProjectFolderPickerProps) {
  const [parent, setParent] = useState<BrowseResponse | null>(null);
  const [selected, setSelected] = useState<FolderEntry | null>(null);
  const [child, setChild] = useState<BrowseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [slowScan, setSlowScan] = useState(false);
  const [scanWindow, setScanWindow] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [folderDraft, setFolderDraft] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const scanController = useRef<AbortController | null>(null);
  const openGeneration = useRef(0);
  const composingRef = useRef(false);
  const previewSuspended = useRef(false);
  const scanned = useRef<ScannedDirectory | null>(null);
  const viewRef = useRef<{ parent: BrowseResponse | null; child: BrowseResponse | null }>({ parent: null, child: null });
  const crumbTrailRef = useRef<HTMLSpanElement | null>(null);
  const millerRowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { viewRef.current = { parent, child }; }, [parent, child]);
  useEffect(() => () => {
    requestSeq.current += 1;
    openGeneration.current += 1;
    scanController.current?.abort();
  }, []);

  const listDirectory = useCallback((dir?: string, signal?: AbortSignal): Promise<BrowseResponse> => {
    const url = dir ? `/api/projects/browse?dir=${encodeURIComponent(dir)}` : "/api/projects/browse";
    return fetch(url, { signal }).then(async (res) => {
      const data = await res.json() as BrowseResponse & { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      return data;
    });
  }, []);

  const supersede = useCallback((): number => {
    scanController.current?.abort();
    scanController.current = null;
    return ++requestSeq.current;
  }, []);

  const restartSlowScanWindow = useCallback((): void => {
    setSlowScan(false);
    setScanWindow((value) => value + 1);
  }, []);

  const launchListing = useCallback((dir: string | undefined): { seq: number; scan: Promise<BrowseResponse> } => {
    const seq = supersede();
    const controller = new AbortController();
    scanController.current = controller;
    restartSlowScanWindow();
    return { seq, scan: listDirectory(dir, controller.signal) };
  }, [supersede, restartSlowScanWindow, listDirectory]);

  const continueScan = useCallback((dir: string): Promise<BrowseResponse> => {
    const controller = new AbortController();
    scanController.current = controller;
    restartSlowScanWindow();
    return listDirectory(dir, controller.signal);
  }, [restartSlowScanWindow, listDirectory]);

  /**
   * Replace the whole view with a freshly scanned level. Away from the
   * display root the landing is two-pane: parent level (left) + target
   * level with its entry selected (right). Both legs land as one frame when
   * the parent leg settles within PARENT_LEG_WAIT_MS; past that bound the
   * target commits alone and the late parent leg upgrades in place.
   */
  const land = useCallback((dir?: string, options?: { closeEditor?: boolean; announce?: boolean }) => {
    const closeEditor = options?.closeEditor ?? false;
    const announce = options?.announce ?? false;
    const { seq, scan } = launchListing(dir);
    setLoading(true);
    if (announce) setError(null);
    const settle = (): void => {
      setLoading(false);
      if (closeEditor) {
        setPathDraft(null);
        return;
      }
      setError(null);
    };
    scan.then((target) => {
      if (seq !== requestSeq.current) return;
      if (!closeEditor && dir !== undefined) scanned.current = { directory: dir, landed: target.current };
      let landed = false;
      const landSingle = (): void => {
        if (landed || seq !== requestSeq.current) return;
        landed = true;
        setParent(target);
        setSelected(null);
        setChild(null);
        settle();
      };
      if (displayCrumbs(target, "").length < 2) { landSingle(); return; }
      const parentCrumb = target.crumbs.at(-2);
      if (parentCrumb === undefined) { landSingle(); return; }
      continueScan(parentCrumb.path).then((parentLevel) => {
        if (seq !== requestSeq.current) return;
        const sep = separatorOf(parentLevel);
        const fold = (value: string): string => (sep === "\\" ? value.toLowerCase() : value);
        const match = parentLevel.directories.find((entry) => fold(entry.path) === fold(target.current));
        if (match === undefined) { landSingle(); return; }
        landed = true;
        setParent(parentLevel);
        setSelected(match);
        setChild(target);
        settle();
      }, () => { landSingle(); });
      if (closeEditor) window.setTimeout(landSingle, PARENT_LEG_WAIT_MS);
    }, (reason: unknown) => {
      if (seq !== requestSeq.current) return;
      setLoading(false);
      if (announce) setError(failureText(reason));
    });
  }, [launchListing, continueScan]);

  const navigate = useCallback((dir?: string) => {
    land(dir, { closeEditor: true, announce: true });
  }, [land]);

  /** Select a row of the listed level and preview its children on the right. */
  const select = useCallback((entry: FolderEntry) => {
    const { seq, scan } = launchListing(entry.path);
    if (pathDraft !== null) setPathDraft(null);
    setSelected(entry);
    setChild(null);
    setLoading(true);
    setError(null);
    scan.then((next) => {
      if (seq !== requestSeq.current) return;
      setChild(next);
      setLoading(false);
    }, (reason: unknown) => {
      if (seq !== requestSeq.current) return;
      setLoading(false);
      setError(failureText(reason));
      setSelected(null);
    });
  }, [launchListing, pathDraft]);

  /** A right-column pick advances the view one level: child becomes the level. */
  const advance = useCallback((entry: FolderEntry) => {
    if (child === null) return;
    setParent(child);
    select(entry);
  }, [child, select]);

  /** Walk the panes to the draft's directory WITHOUT closing the editor. */
  const previewDraftLevel = useCallback((directory: string) => {
    land(directory, { closeEditor: false, announce: false });
  }, [land]);

  const cancelPathEdit = useCallback(() => {
    supersede();
    setLoading(false);
    setPathDraft(null);
    setError(null);
    if (child === null) setSelected(null);
    if (parent === null) navigate();
  }, [supersede, child, parent, navigate]);

  // Every open starts at initialPath (or the host home); closing invalidates
  // any in-flight response so a late arrival cannot repopulate the dialog.
  useEffect(() => {
    openGeneration.current += 1;
    if (open) {
      setParent(null);
      setSelected(null);
      setChild(null);
      setCreatingFolder(false);
      setShowHidden(false);
      navigate(initialPath ?? undefined);
      return;
    }
    supersede();
    setLoading(false);
    setError(null);
    setPathDraft(null);
    setFolderDraft(null);
    setCreateError(null);
  }, [open, navigate, supersede, initialPath]);

  // Slow-scan gate for the loading pill: only surfaces after the scan has
  // been in flight for SLOW_SCAN_DELAY_MS, so fast listings never flash it.
  useEffect(() => {
    if (!loading) {
      setSlowScan(false);
      return;
    }
    const timer = window.setTimeout(() => { setSlowScan(true); }, SLOW_SCAN_DELAY_MS);
    return () => { window.clearTimeout(timer); };
  }, [loading, scanWindow]);

  // The panes follow the draft: every keystroke replaces the pending timer.
  useEffect(() => {
    if (pathDraft === null) return;
    const timer = window.setTimeout(() => {
      if (previewSuspended.current) return;
      const current = viewRef.current.child ?? viewRef.current.parent;
      if (current === null) return;
      const { directory, tail } = readDraft(current, pathDraft, scanned.current);
      if (directory === null || tail !== null) return;
      previewDraftLevel(directory);
    }, DRAFT_PREVIEW_DEBOUNCE_MS);
    return () => { window.clearTimeout(timer); };
  }, [pathDraft, previewDraftLevel]);

  // Escape: close the nested create dialog, else cancel path editing, else close.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (folderDraft !== null) {
        if (!creatingFolder) setFolderDraft(null);
        return;
      }
      if (pathDraft !== null) {
        event.stopPropagation();
        cancelPathEdit();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open, pathDraft, folderDraft, creatingFolder, cancelPathEdit]);

  // Derived values consumed by hooks below — declared before the early
  // return so the dependency arrays below can reference them.
  const crumbSource = child ?? parent;
  const crumbs = crumbSource === null ? [] : displayCrumbs(crumbSource, HOME_LABEL);
  const crumbTail = crumbs.at(-1)?.path;
  const childPath = child?.current;
  const targetPath = selected?.path ?? parent?.current ?? null;

  useEffect(() => {
    const trail = crumbTrailRef.current;
    if (trail !== null) trail.scrollLeft = trail.scrollWidth;
  }, [crumbTail]);

  useEffect(() => {
    const row = millerRowRef.current;
    if (row !== null && childPath !== undefined) row.scrollLeft = row.scrollWidth;
  }, [childPath]);

  const confirmCreate = useCallback(() => {
    if (targetPath === null || folderDraft === null || creatingFolder) return;
    const name = folderDraft;
    if (name.trim() === "") return;
    setCreatingFolder(true);
    setCreateError(null);
    const generation = openGeneration.current;
    fetch("/api/projects/browse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dir: targetPath, name }),
    }).then(async (res) => {
      const data = await res.json() as { error?: string; path?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (typeof data.path !== "string") throw new Error("No path returned");
      return data.path;
    }).then((createdPath) => {
      if (generation !== openGeneration.current) return;
      setCreatingFolder(false);
      setFolderDraft(null);
      // Relist the target level and select the created folder.
      const { seq, scan } = launchListing(targetPath);
      setLoading(true);
      setError(null);
      scan.then((level) => {
        if (seq !== requestSeq.current) return;
        setParent(level);
        setLoading(false);
        select({ name, path: createdPath, hidden: name.startsWith(".") });
      }, (reason: unknown) => {
        if (seq !== requestSeq.current) return;
        setLoading(false);
        setError(failureText(reason));
      });
    }, (reason: unknown) => {
      if (generation !== openGeneration.current) return;
      setCreatingFolder(false);
      setCreateError(failureText(reason));
    });
  }, [targetPath, folderDraft, creatingFolder, launchListing, select]);

  const compositionGuard = {
    onCompositionStart: () => { composingRef.current = true; },
    onCompositionEnd: () => { composingRef.current = false; },
  };

  if (!open) return null;

  const twoPane = selected !== null;
  const typedPrefix = crumbSource === null || pathDraft === null
    ? null
    : readDraft(crumbSource, pathDraft, scanned.current).tail;
  const targetName = selected?.name
    ?? (parent === null ? "" : (displayCrumbs(parent, HOME_LABEL).at(-1)?.name ?? parent.current));
  const parentInert = folderDraft !== null || creatingFolder;
  const draftPending = pathDraft !== null;
  const drives = crumbSource?.drives ?? [];
  const sep = crumbSource ? separatorOf(crumbSource) : "/";

  return (
    <div
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 18,
        background: "rgba(0,0,0,0.34)",
      }}
    >
      <div style={{
        width: "min(680px, 100%)",
        height: "min(500px, calc(100dvh - 32px))",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        boxShadow: "0 12px 40px rgba(0,0,0,0.25)",
        overflow: "hidden",
      }}>
        {/* header: title + crumb bar */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: "none", padding: "16px 14px 8px 24px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", minHeight: 24 }}>
            <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700 }}>Select project path</div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              title="Close"
              style={{ width: 28, height: 28, border: "none", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 18, lineHeight: 1 }}
              onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; event.currentTarget.style.color = "var(--text-muted)"; }}
            >
              ×
            </button>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              boxSizing: "border-box",
              minHeight: 26,
              marginLeft: -9,
              padding: "0 8px",
              border: `1px solid ${pathDraft !== null ? "var(--border)" : "transparent"}`,
              borderRadius: 8,
            }}
          >
            {drives.length > 0 && (
              <select
                value={drives.find((drive) => (crumbSource?.current ?? "").toLowerCase().startsWith(drive.toLowerCase())) ?? ""}
                onChange={(event) => { if (event.target.value) navigate(event.target.value); }}
                disabled={parentInert}
                title="Drive"
                style={{ height: 24, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text-muted)", fontSize: 11, maxWidth: 72 }}
              >
                <option value="">Drive</option>
                {drives.map((drive) => <option key={drive} value={drive}>{drive}</option>)}
              </select>
            )}
            {pathDraft === null ? (
              <>
                <span
                  ref={crumbTrailRef}
                  role="navigation"
                  style={{ display: "flex", alignItems: "center", gap: 4, flex: "0 1 auto", minWidth: 0, overflowX: "auto", scrollbarWidth: "none" }}
                >
                  {crumbs.map((crumb, index) => (
                    <span key={crumb.path} style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "none", minWidth: 0 }}>
                      {index > 0 && (
                        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--text-dim)" }}>
                          <polyline points="3.5 2 6.5 5 3.5 8" />
                        </svg>
                      )}
                      <button
                        type="button"
                        disabled={parentInert}
                        onClick={() => navigate(crumb.path)}
                        title={crumb.path}
                        style={{
                          border: "none",
                          background: "transparent",
                          padding: 0,
                          maxWidth: 160,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontFamily: "var(--font-mono)",
                          fontSize: 12,
                          color: "var(--text-muted)",
                          cursor: "pointer",
                        }}
                      >
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                </span>
                <button
                  type="button"
                  aria-label="Edit path"
                  title="Edit path"
                  disabled={parentInert}
                  onClick={() => {
                    supersede();
                    setLoading(false);
                    previewSuspended.current = false;
                    if (parent === null) {
                      setPathDraft("");
                      return;
                    }
                    const base = selected?.path ?? parent.current;
                    setPathDraft(base.endsWith(sep) ? base : `${base}${sep}`);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    flex: "1 0 34px",
                    minWidth: 34,
                    height: 22,
                    padding: 0,
                    border: "none",
                    background: "transparent",
                    cursor: "text",
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)" }}>
                    <path d="M11.3 2.2a1.9 1.9 0 0 1 2.5 2.5L6 12.5 2.5 13.5 3.5 10l7.8-7.8Z" />
                  </svg>
                </button>
              </>
            ) : (
              <input
                value={pathDraft}
                autoFocus
                aria-label="Edit path"
                disabled={parentInert}
                spellCheck={false}
                onChange={(event) => {
                  supersede();
                  setLoading(false);
                  previewSuspended.current = false;
                  setPathDraft(event.target.value);
                }}
                {...compositionGuard}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !composingRef.current) {
                    event.preventDefault();
                    if (pathDraft.trim() !== "") {
                      previewSuspended.current = true;
                      navigate(pathDraft);
                    }
                  }
                }}
                onBlur={(event) => {
                  if (pathDraft === null) return;
                  if (!document.hasFocus()) return;
                  const card = event.currentTarget.closest("[role=\"dialog\"]");
                  if (card === null) return;
                  if (event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return;
                  cancelPathEdit();
                }}
                style={{
                  boxSizing: "border-box",
                  flex: "1 1 0",
                  minWidth: 0,
                  height: 22,
                  padding: 0,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  color: "var(--text)",
                }}
              />
            )}
          </div>
        </div>

        {/* Miller content */}
        <div style={{ display: "flex", flexDirection: "column", flex: "1 1 0", minHeight: 0, position: "relative", padding: "16px 16px 16px 24px" }}>
          <div
            ref={millerRowRef}
            style={{ display: "flex", alignItems: "stretch", flex: "1 1 0", minHeight: 0, gap: 12, overflowX: "auto", scrollbarWidth: "none" }}
          >
            {parent !== null && (
              <LevelColumn
                entries={parent.directories}
                selectedPath={selected?.path ?? null}
                busy={parentInert}
                onPick={select}
                showHidden={showHidden}
                filterPrefix={child === null ? typedPrefix : null}
              />
            )}
            {twoPane && <span style={{ flex: "none", width: 1, background: "var(--border)" }} />}
            {twoPane && child !== null && (
              <LevelColumn
                entries={child.directories}
                selectedPath={null}
                busy={parentInert}
                onPick={advance}
                showHidden={showHidden}
                filterPrefix={typedPrefix}
              />
            )}
          </div>
          {loading && slowScan && (
            <div role="status" style={{ position: "absolute", right: 16, bottom: 8, padding: "2px 8px", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", fontSize: 11 }}>
              Loading…
            </div>
          )}
          {(parent?.truncated === true || child?.truncated === true) && (
            <div role="status" style={{ padding: "4px 4px 4px 0", color: "var(--text-muted)", fontSize: 11 }}>Large directory — list may be incomplete</div>
          )}
          {error !== null && <div role="alert" style={{ padding: "4px 4px 4px 0", color: "#f87171", fontSize: 11 }}>{error}</div>}
        </div>

        {/* footer */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, flex: "none", padding: "14px 24px", borderTop: "1px solid var(--border)" }}>
          <button
            type="button"
            disabled={parent === null || loading || parentInert || draftPending}
            onClick={() => { setFolderDraft(""); setCreateError(null); }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              height: 30,
              padding: "0 10px",
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg-panel)",
              color: parent === null || loading || parentInert || draftPending ? "var(--text-dim)" : "var(--text-muted)",
              cursor: parent === null || loading || parentInert || draftPending ? "default" : "pointer",
              fontSize: 12,
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 3v10M3 8h10" />
            </svg>
            New folder
          </button>
          <button
            type="button"
            aria-pressed={showHidden}
            disabled={parentInert}
            onClick={() => setShowHidden((prev) => !prev)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              border: "none",
              background: "transparent",
              padding: 0,
              fontSize: 12,
              fontWeight: 500,
              color: showHidden ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Show hidden files
            {showHidden && (
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="2.5 8.5 6 12 13.5 4.5" />
              </svg>
            )}
          </button>
          <div style={{ flex: "1 1 0" }} />
          <button
            type="button"
            onClick={onClose}
            style={{ height: 32, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={targetPath === null || loading || parentInert || draftPending}
            onClick={() => { if (targetPath !== null) onSelect(targetPath); }}
            style={{
              height: 32,
              padding: "0 14px",
              border: "none",
              borderRadius: 6,
              background: targetPath === null || loading || parentInert || draftPending ? "var(--bg-hover)" : "var(--accent)",
              color: targetPath === null || loading || parentInert || draftPending ? "var(--text-dim)" : "#fff",
              cursor: targetPath === null || loading || parentInert || draftPending ? "default" : "pointer",
              fontSize: 12,
              fontWeight: 650,
            }}
          >
            Open
          </button>
        </div>
      </div>

      {/* nested create-folder dialog */}
      {folderDraft !== null && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !creatingFolder) setFolderDraft(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1300,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.25)",
          }}
        >
          <div style={{ width: "min(380px, 100%)", display: "flex", flexDirection: "column", gap: 12, padding: "20px 24px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, boxShadow: "0 12px 40px rgba(0,0,0,0.3)" }}>
            <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700 }}>New folder</div>
            <div style={{ color: "var(--text)", fontSize: 12.5 }}>
              in <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-muted)" }}>{targetName}</span>
            </div>
            <input
              value={folderDraft}
              aria-label="Folder name"
              placeholder="untitled folder"
              autoFocus
              disabled={creatingFolder}
              spellCheck={false}
              onChange={(event) => setFolderDraft(event.target.value)}
              {...compositionGuard}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !composingRef.current) {
                  event.preventDefault();
                  confirmCreate();
                }
                if (event.key === "Escape" && !creatingFolder) {
                  event.stopPropagation();
                  setFolderDraft(null);
                }
              }}
              style={{
                boxSizing: "border-box",
                width: "100%",
                height: 36,
                padding: "0 12px",
                border: "1px solid var(--border)",
                borderRadius: 8,
                outline: "none",
                background: "var(--bg-panel)",
                fontSize: 13,
                color: "var(--text)",
              }}
            />
            {createError !== null && <div role="alert" style={{ color: "#f87171", fontSize: 11 }}>{createError}</div>}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                disabled={creatingFolder}
                onClick={() => setFolderDraft(null)}
                style={{ height: 30, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={creatingFolder || folderDraft.trim() === ""}
                onClick={confirmCreate}
                style={{
                  height: 30,
                  padding: "0 14px",
                  border: "none",
                  borderRadius: 6,
                  background: creatingFolder || folderDraft.trim() === "" ? "var(--bg-hover)" : "var(--accent)",
                  color: creatingFolder || folderDraft.trim() === "" ? "var(--text-dim)" : "#fff",
                  cursor: creatingFolder || folderDraft.trim() === "" ? "default" : "pointer",
                  fontSize: 12,
                  fontWeight: 650,
                }}
              >
                {creatingFolder ? "Creating…" : "Create"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
