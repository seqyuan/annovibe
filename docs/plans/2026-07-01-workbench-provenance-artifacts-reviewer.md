# Workbench Provenance, Artifacts, Notes, and Reviewer Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Upgrade Workbench from a code-cell history panel into an artifact-centered, reproducible research record with provenance, Artifacts/Notes views, artifact-level Ask/Edit actions, and a lightweight reviewer.

**Architecture:** Build a derived Workbench state from existing session JSONL files, extending the current `kernel-state` parsing path instead of introducing a new persistent database. Each generated artifact is linked back to the cell/tool call that produced it, and the right panel renders Runs, Artifacts, Notes, and Review views from that single state. The reviewer is deterministic for the first pass: it checks traceability, file existence, run status, and obvious untraced numerical claims without making an extra model call.

**Tech Stack:** Next.js App Router, React 19, TypeScript, existing pi session JSONL reader, existing `/api/files` file serving, existing `kernel_plot_*` tool result details.

---

## Scope Decisions

Included now:

- **1. Artifact provenance:** Every Workbench artifact surfaced in the UI should identify the cell, tool call, code, runtime, kernel, run id, status, and session context that produced it.
- **2. Artifacts and Notes views:** The right-side Workbench tab should become a small multi-view notebook: `Runs`, `Artifacts`, `Notes`, and `Review`.
- **3. Artifact-level Ask/Edit:** Users should act on a generated artifact directly, not only on the code cell. This pass uses prompt insertion, not graphical annotation.
- **4. Reviewer MVP:** Add a deterministic reviewer that flags missing provenance, missing files, failed/unknown producing cells, and obvious untraced numerical claims.

Explicitly excluded now:

- **6. Compute/HPC job productization:** No SSH, Slurm, Modal, remote job queue, or compute selector UI.
- **7. Access approvals/security boundary UI:** No folder/network/remote approval workflow.

Pending:

- **5. Domain profiles:** Do not implement profiles in this pass. Keep types extensible enough that a later `domainProfile` field could be added to Workbench metadata, but do not add launcher UI or profile-specific logic now.

Non-goals:

- Do not rename existing `/api/plot-kernels/*` routes.
- Do not replace the existing `WorkbenchTab`; refactor it in place.
- Do not add a new database.
- Do not call an LLM for reviewer checks in this pass.
- Do not implement canvas drawing or coordinate-level image annotations.

---

## Current Code Context

Existing files to build on:

- `lib/workbench-kernel-state.ts`
  - Parses session JSONL and returns `WorkbenchKernelState`.
  - Extracts `cells`, imports, loaded objects, live objects, artifacts, stdout/stderr preview.
  - Used by the frontend and prompt injection.

- `app/api/sessions/[id]/kernel-state/route.ts`
  - Resolves a session id to a JSONL path.
  - Returns `parseWorkbenchKernelState(sessionPath)`.

- `components/WorkbenchTab.tsx`
  - Fetches `/api/sessions/${sessionId}/kernel-state` every 15 seconds.
  - Shows memory card, summary, gallery toggle, cell list, export `.ipynb`.
  - Has `onAskAboutCell` callback.

- `components/AppShell.tsx`
  - Adds right panel `Workbench` tab when `selectedSession?.sessionKind === "workbench"`.
  - Mounts `WorkbenchTab` and inserts cell prompts into `chatInputRef`.
  - Mounts `FileViewer` for file tabs.

- `components/FileViewer.tsx`
  - Renders images via an internal `ImageViewer` component.
  - Good insertion point for artifact-level toolbar when viewing a generated image in a file tab.

- `components/TabBar.tsx`
  - Already has an active-file “Ask AI” button.

Verification constraints:

- The repo currently has no unit test runner or test files.
- Required baseline verification is `node_modules/.bin/tsc --noEmit`.
- Do not run `next build` during development.

---

## Data Model

### WorkbenchArtifactRecord

Create a first-class derived artifact record. Recommended location: `lib/workbench-artifacts.ts`.

```ts
export type WorkbenchArtifactKind = "image" | "table" | "notebook" | "document" | "data" | "other";

export interface WorkbenchArtifactProvenance {
  sessionId: string;
  cellIndex: number;
  toolCallId: string;
  runId?: string;
  language: "python" | "r";
  runtime?: "kernel-lite" | "worker";
  kernelId?: string;
  title: string;
  code: string;
  status: "succeeded" | "failed" | "unknown";
  stdoutPreview: string;
  stderrPreview: string;
  createdAt?: string;
}

export interface WorkbenchArtifactRecord {
  id: string;
  path: string;
  fileName: string;
  kind: WorkbenchArtifactKind;
  mimeType?: string;
  provenance: WorkbenchArtifactProvenance;
}
```

Notes:

- `id` must be deterministic. Use a short SHA-1 or SHA-256 hash of `sessionId|toolCallId|path`.
- `path` remains the absolute artifact path already emitted by `kernel_plot_*` details.
- `createdAt` should come from the JSONL message entry timestamp if available. If missing, leave undefined.
- Do not write this record to disk in v1. Derive it on demand from the session file.

### WorkbenchNote

Create derived notes from runs and artifacts. Recommended location: `lib/workbench-notes.ts` or colocated in `lib/workbench-artifacts.ts` if small.

```ts
export interface WorkbenchNote {
  id: string;
  cellIndex: number;
  title: string;
  status: "succeeded" | "failed" | "unknown";
  summary: string;
  artifactIds: string[];
  createdAt?: string;
}
```

MVP note generation should be deterministic:

- Start from cell title.
- Include status.
- Include artifact count and filenames.
- Include first useful stdout line, trimmed.
- Do not ask the model to write research notes in this pass.

### WorkbenchReview

Recommended location: `lib/workbench-review.ts`.

```ts
export type WorkbenchReviewSeverity = "info" | "warning" | "error";

export type WorkbenchReviewIssueCode =
  | "artifact_missing_file"
  | "artifact_missing_provenance"
  | "artifact_failed_cell"
  | "artifact_unknown_cell_status"
  | "assistant_untraced_number";

export interface WorkbenchReviewIssue {
  id: string;
  severity: WorkbenchReviewSeverity;
  code: WorkbenchReviewIssueCode;
  title: string;
  detail: string;
  artifactId?: string;
  cellIndex?: number;
  messageId?: string;
}

export interface WorkbenchReview {
  generatedAt: string;
  issueCounts: Record<WorkbenchReviewSeverity, number>;
  issues: WorkbenchReviewIssue[];
}
```

Reviewer MVP rules:

- `artifact_missing_file`: artifact path no longer exists on disk.
- `artifact_missing_provenance`: should be rare because records are derived from cells; include for future endpoint-by-path lookup failures.
- `artifact_failed_cell`: artifact belongs to a failed cell.
- `artifact_unknown_cell_status`: artifact belongs to an unknown-status cell.
- `assistant_untraced_number`: latest assistant prose contains a likely result number that does not appear in stdout/stderr previews or text/table artifacts.

Avoid overclaiming:

- Do not mark anything “verified”. Use “No issues found” only when no deterministic rule flags a problem.
- The reviewer is a traceability check, not a scientific correctness validator.

---

## API Shape

### Extend Kernel State Response

Modify `WorkbenchKernelState` in `lib/workbench-kernel-state.ts` to include optional fields:

```ts
export interface WorkbenchKernelState {
  freshness: "live" | "inferred";
  language: "python" | "r" | null;
  kernelId: string | null;
  totalRuns: number;
  imports: string[];
  liveObjects: WorkbenchLiveObject[];
  loadedObjects: LoadedObject[];
  recentRuns: { index: number; title: string; status: string }[];
  cells: WorkbenchCell[];
  artifacts?: WorkbenchArtifactRecord[];
  notes?: WorkbenchNote[];
  review?: WorkbenchReview;
}
```

Implementation detail:

- Keep `artifacts`, `notes`, and `review` optional initially to minimize breakage.
- The route can populate them once helper functions exist.

### Artifact Lookup Endpoint

Create `app/api/sessions/[id]/workbench-artifact/route.ts`.

Request:

```txt
GET /api/sessions/:id/workbench-artifact?path=/absolute/artifact.png
```

Response:

```ts
{
  artifact: WorkbenchArtifactRecord | null;
  reviewIssues: WorkbenchReviewIssue[];
}
```

Purpose:

- Lets `FileViewer` show artifact actions when a user opens a generated image/table from Files or from an artifact card.
- Avoids making every image viewer fetch and parse unrelated frontend state.

### Review Endpoint

Create `app/api/sessions/[id]/workbench-review/route.ts`.

Request:

```txt
GET /api/sessions/:id/workbench-review
```

Response:

```ts
WorkbenchReview
```

Purpose:

- Allows manual refresh from the UI.
- Keeps review generation reusable if later we add a background reviewer.

---

## UI Design

### WorkbenchTab Views

Replace the current `showGallery` boolean with a proper view state:

```ts
const [activeView, setActiveView] = useState<"runs" | "artifacts" | "notes" | "review">("runs");
```

Header controls:

- `Runs` tab: existing cell list.
- `Artifacts` tab: artifact grid/list, replacing the current gallery toggle.
- `Notes` tab: deterministic research log.
- `Review` tab: issue list and review status.
- Keep `Export .ipynb` as an action button.

Visual constraints:

- Keep dense right-panel styling, not landing-page style.
- Avoid nested cards. Use rows, panels, and compact repeated items.
- Image artifacts should show thumbnails with stable dimensions.
- Buttons should be short: `Ask`, `Edit`, `Open`, `Copy`.

### Artifact Card Actions

For each artifact in `Artifacts` view:

- Thumbnail/filename.
- Cell badge: `#N`.
- Status badge from producing cell.
- Runtime/language badge.
- Actions:
  - `Open`: opens file tab or preview using existing `onOpenFile` path if wired.
  - `Ask`: inserts prompt about this artifact.
  - `Edit`: inserts prompt to revise the artifact by editing its generating code.

Recommended prompt builders in `lib/workbench-prompts.ts`:

```ts
export function buildAskAboutArtifactPrompt(artifact: WorkbenchArtifactRecord): string {
  return [
    `Explain this Workbench artifact: ${artifact.path}`,
    `Generated by cell #${artifact.provenance.cellIndex}: ${artifact.provenance.title}`,
    "",
    "Code:",
    "```",
    artifact.provenance.code,
    "```",
    artifact.provenance.stdoutPreview ? `\nStdout excerpt:\n\`\`\`\n${artifact.provenance.stdoutPreview}\n\`\`\`` : "",
  ].filter(Boolean).join("\n");
}

export function buildEditArtifactPrompt(artifact: WorkbenchArtifactRecord): string {
  return [
    `Revise this Workbench artifact: ${artifact.path}`,
    `It was generated by cell #${artifact.provenance.cellIndex}: ${artifact.provenance.title}.`,
    "Edit the generating code or create a new follow-up cell, save a new artifact, and briefly explain what changed.",
    "Requested change:",
    "",
    "Original code:",
    "```",
    artifact.provenance.code,
    "```",
  ].join("\n");
}
```

### FileViewer Image Actions

When the active session is Workbench and the image path matches a known artifact:

- Show an artifact toolbar in `ImageViewer` status bar:
  - `Cell #N`
  - `Ask`
  - `Edit`
  - maybe `Review` if issues exist

Do not add this toolbar for arbitrary images.

---

## Detailed Tasks

### Task 1: Extract Artifact Typing and Path Classification

**Files:**

- Create: `lib/workbench-artifacts.ts`
- Modify: `lib/workbench-kernel-state.ts`

**Step 1: Add types and helpers**

Create `lib/workbench-artifacts.ts` with:

```ts
import { createHash } from "crypto";
import path from "path";
import type { WorkbenchCell } from "./workbench-kernel-state";

export type WorkbenchArtifactKind = "image" | "table" | "notebook" | "document" | "data" | "other";

export interface WorkbenchArtifactProvenance {
  sessionId: string;
  cellIndex: number;
  toolCallId: string;
  runId?: string;
  language: "python" | "r";
  runtime?: "kernel-lite" | "worker";
  kernelId?: string;
  title: string;
  code: string;
  status: "succeeded" | "failed" | "unknown";
  stdoutPreview: string;
  stderrPreview: string;
  createdAt?: string;
}

export interface WorkbenchArtifactRecord {
  id: string;
  path: string;
  fileName: string;
  kind: WorkbenchArtifactKind;
  mimeType?: string;
  provenance: WorkbenchArtifactProvenance;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);
const TABLE_EXTS = new Set(["csv", "tsv", "xlsx", "xls", "parquet"]);
const NOTEBOOK_EXTS = new Set(["ipynb"]);
const DOCUMENT_EXTS = new Set(["pdf", "html", "htm", "docx", "pptx"]);
const DATA_EXTS = new Set(["rds", "qs", "h5ad", "h5", "loom", "pkl"]);

export function getWorkbenchArtifactKind(filePath: string, mimeType?: string): WorkbenchArtifactKind {
  if (mimeType?.startsWith("image/")) return "image";
  const ext = path.basename(filePath).toLowerCase().split(".").pop() ?? "";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (TABLE_EXTS.has(ext)) return "table";
  if (NOTEBOOK_EXTS.has(ext)) return "notebook";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (DATA_EXTS.has(ext)) return "data";
  return "other";
}

export function buildWorkbenchArtifactId(sessionId: string, toolCallId: string, artifactPath: string): string {
  return createHash("sha1").update(`${sessionId}|${toolCallId}|${artifactPath}`).digest("hex").slice(0, 12);
}

export function buildWorkbenchArtifactRecords(sessionId: string, cells: WorkbenchCell[]): WorkbenchArtifactRecord[] {
  const records: WorkbenchArtifactRecord[] = [];
  for (const cell of cells) {
    for (const artifact of cell.artifacts) {
      records.push({
        id: buildWorkbenchArtifactId(sessionId, cell.toolCallId, artifact.path),
        path: artifact.path,
        fileName: path.basename(artifact.path),
        kind: getWorkbenchArtifactKind(artifact.path, artifact.mimeType),
        mimeType: artifact.mimeType,
        provenance: {
          sessionId,
          cellIndex: cell.index,
          toolCallId: cell.toolCallId,
          runId: cell.runId,
          language: cell.language,
          runtime: cell.runtime,
          kernelId: cell.kernelId,
          title: cell.title,
          code: cell.code,
          status: cell.status,
          stdoutPreview: cell.stdoutPreview,
          stderrPreview: cell.stderrPreview,
          createdAt: cell.createdAt,
        },
      });
    }
  }
  return records;
}
```

**Step 2: Add `createdAt` capture in parser**

Modify `parseWorkbenchKernelState()` in `lib/workbench-kernel-state.ts`:

- When reading a tool call entry, capture `entry["timestamp"]` if it is a string.
- Set `cell.createdAt` to that timestamp.

Expected code shape:

```ts
const createdAt = typeof entry["timestamp"] === "string" ? entry["timestamp"] : undefined;

const cell: WorkbenchCell = {
  index: cells.length + 1,
  toolCallId,
  language: cellLang ?? "python",
  runtime: cellRuntime,
  kernelId: cellKernelId,
  title,
  code,
  status: "unknown",
  stdoutPreview: "",
  stderrPreview: "",
  artifacts: [],
  createdAt,
};
```

**Step 3: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 2: Extend Kernel State With Artifacts and Notes

**Files:**

- Modify: `lib/workbench-kernel-state.ts`
- Create: `lib/workbench-notes.ts`
- Modify: `app/api/sessions/[id]/kernel-state/route.ts`

**Step 1: Add note builder**

Create `lib/workbench-notes.ts`:

```ts
import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchCell } from "./workbench-kernel-state";

export interface WorkbenchNote {
  id: string;
  cellIndex: number;
  title: string;
  status: "succeeded" | "failed" | "unknown";
  summary: string;
  artifactIds: string[];
  createdAt?: string;
}

function firstUsefulLine(text: string): string | null {
  const line = text.split("\n").map((item) => item.trim()).find((item) => item && !item.startsWith("[") && item.length > 2);
  return line ? line.slice(0, 240) : null;
}

export function buildWorkbenchNotes(cells: WorkbenchCell[], artifacts: WorkbenchArtifactRecord[]): WorkbenchNote[] {
  const artifactsByCell = new Map<number, WorkbenchArtifactRecord[]>();
  for (const artifact of artifacts) {
    const cellIndex = artifact.provenance.cellIndex;
    artifactsByCell.set(cellIndex, [...(artifactsByCell.get(cellIndex) ?? []), artifact]);
  }

  return cells.map((cell) => {
    const cellArtifacts = artifactsByCell.get(cell.index) ?? [];
    const artifactNames = cellArtifacts.map((artifact) => artifact.fileName).slice(0, 4);
    const stdoutLine = firstUsefulLine(cell.stdoutPreview);
    const pieces = [
      cell.status === "succeeded" ? "Completed" : cell.status === "failed" ? "Failed" : "Ran",
      cell.title || `Cell #${cell.index}`,
      artifactNames.length > 0 ? `generated ${artifactNames.join(", ")}` : null,
      stdoutLine ? `Output: ${stdoutLine}` : null,
    ].filter(Boolean);

    return {
      id: `cell-${cell.index}`,
      cellIndex: cell.index,
      title: cell.title || `Cell #${cell.index}`,
      status: cell.status,
      summary: pieces.join(". "),
      artifactIds: cellArtifacts.map((artifact) => artifact.id),
      createdAt: cell.createdAt,
    };
  });
}
```

**Step 2: Extend `WorkbenchKernelState` interface**

Add imports and optional fields:

```ts
import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchNote } from "./workbench-notes";
```

```ts
export interface WorkbenchKernelState {
  // existing fields...
  cells: WorkbenchCell[];
  artifacts?: WorkbenchArtifactRecord[];
  notes?: WorkbenchNote[];
}
```

**Step 3: Populate in route**

Modify `app/api/sessions/[id]/kernel-state/route.ts`:

```ts
import { buildWorkbenchArtifactRecords } from "@/lib/workbench-artifacts";
import { buildWorkbenchNotes } from "@/lib/workbench-notes";
```

After parsing state:

```ts
const artifacts = buildWorkbenchArtifactRecords(id, state.cells);
const notes = buildWorkbenchNotes(state.cells, artifacts);
return NextResponse.json({ ...state, artifacts, notes });
```

**Step 4: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 3: Add Artifact Lookup Endpoint

**Files:**

- Create: `app/api/sessions/[id]/workbench-artifact/route.ts`

**Step 1: Implement endpoint**

Create route:

```ts
import { NextRequest, NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { parseWorkbenchKernelState } from "@/lib/workbench-kernel-state";
import { buildWorkbenchArtifactRecords } from "@/lib/workbench-artifacts";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const targetPath = req.nextUrl.searchParams.get("path");
    if (!id) return NextResponse.json({ error: "session id required" }, { status: 400 });
    if (!targetPath) return NextResponse.json({ error: "path is required" }, { status: 400 });

    const sessionPath = await resolveSessionPath(id);
    if (!sessionPath) return NextResponse.json({ error: "session not found" }, { status: 404 });

    const state = parseWorkbenchKernelState(sessionPath);
    if (!state) return NextResponse.json({ artifact: null, reviewIssues: [] });

    const artifacts = buildWorkbenchArtifactRecords(id, state.cells);
    const artifact = artifacts.find((item) => item.path === targetPath) ?? null;
    return NextResponse.json({ artifact, reviewIssues: [] });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
```

**Step 2: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 4: Refactor WorkbenchTab Into Multi-View Shell

**Files:**

- Modify: `components/WorkbenchTab.tsx`

**Step 1: Replace gallery boolean with active view**

Current state:

```ts
const [showGallery, setShowGallery] = useState(false);
```

Replace with:

```ts
const [activeView, setActiveView] = useState<"runs" | "artifacts" | "notes" | "review">("runs");
```

Reset on session change:

```ts
setActiveView("runs");
```

**Step 2: Add compact segmented control**

Add helper in `WorkbenchTab.tsx`:

```tsx
function ViewButton({ active, label, count, onClick }: { active: boolean; label: string; count?: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        height: 26,
        padding: "0 9px",
        border: `1px solid ${active ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
        borderRadius: 5,
        background: active ? "var(--bg-selected)" : "var(--bg)",
        color: active ? "var(--accent)" : "var(--text-muted)",
        cursor: "pointer",
        fontSize: 11,
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
    >
      {label}{typeof count === "number" ? ` (${count})` : ""}
    </button>
  );
}
```

Use it in the header where Gallery toggle currently lives:

```tsx
<ViewButton active={activeView === "runs"} label="Runs" count={cells.length} onClick={() => setActiveView("runs")} />
<ViewButton active={activeView === "artifacts"} label="Artifacts" count={state.artifacts?.length ?? allImages.length} onClick={() => setActiveView("artifacts")} />
<ViewButton active={activeView === "notes"} label="Notes" count={state.notes?.length ?? cells.length} onClick={() => setActiveView("notes")} />
<ViewButton active={activeView === "review"} label="Review" onClick={() => setActiveView("review")} />
```

**Step 3: Rename existing cell list branch**

Change:

```tsx
{!showGallery && (
  <div>
    {cells.map(...)}
  </div>
)}
```

To:

```tsx
{activeView === "runs" && (
  <div>
    {cells.map(...)}
  </div>
)}
```

Temporarily remove or hide old gallery branch until Task 5 replaces it with Artifacts view.

**Step 4: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 5: Implement Artifacts View

**Files:**

- Modify: `components/WorkbenchTab.tsx`
- Modify: `components/AppShell.tsx`

**Step 1: Extend WorkbenchTab props**

Add callbacks:

```ts
interface Props {
  sessionId: string;
  cwd?: string | null;
  onAskAboutCell?: (code: string, cellIndex: number) => void;
  onAskAboutArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onEditArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onOpenArtifact?: (filePath: string) => void;
}
```

Import type:

```ts
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";
```

**Step 2: Build artifact list**

Replace `allImages` with `allArtifacts`:

```ts
const allArtifacts = useMemo(() => state?.artifacts ?? [], [state]);
const imageArtifacts = useMemo(() => allArtifacts.filter((artifact) => artifact.kind === "image"), [allArtifacts]);
```

Keep `artifactUrl(path)` helper.

**Step 3: Render artifact cards**

Add branch:

```tsx
{activeView === "artifacts" && (
  <div style={{ padding: 10 }}>
    {allArtifacts.length === 0 ? (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        No generated artifacts yet.
      </div>
    ) : (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
        {allArtifacts.map((artifact) => (
          <div key={artifact.id} style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden", background: "var(--bg-panel)" }}>
            {artifact.kind === "image" ? (
              <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={{ display: "block", width: "100%", padding: 0, border: "none", background: "transparent", cursor: "pointer" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={artifactUrl(artifact.path)} alt={artifact.fileName} loading="lazy" style={{ width: "100%", height: 118, objectFit: "cover", display: "block" }} />
              </button>
            ) : (
              <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={{ width: "100%", height: 118, border: "none", background: "var(--bg)", color: "var(--text-muted)", fontSize: 11, cursor: "pointer" }}>
                {artifact.kind}
              </button>
            )}
            <div style={{ padding: 8 }}>
              <div title={artifact.path} style={{ fontSize: 10, color: "var(--text)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {artifact.fileName}
              </div>
              <div style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 5, color: "var(--text-dim)", fontSize: 10 }}>
                <span>#{artifact.provenance.cellIndex}</span>
                <span>{statusIcon(artifact.provenance.status)}</span>
                <span>{artifact.provenance.language}</span>
              </div>
              <div style={{ marginTop: 7, display: "flex", gap: 5 }}>
                <button type="button" onClick={() => onAskAboutArtifact?.(artifact)} style={artifactActionButtonStyle}>Ask</button>
                <button type="button" onClick={() => onEditArtifact?.(artifact)} style={artifactActionButtonStyle}>Edit</button>
                <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={artifactActionButtonStyle}>Open</button>
              </div>
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
)}
```

Define `artifactActionButtonStyle` near helper functions or inline.

**Step 4: Wire Open in AppShell**

In `AppShell.tsx`, when rendering `WorkbenchTab`, pass:

```tsx
onOpenArtifact={(filePath) => {
  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  handleOpenFile(filePath, fileName);
}}
```

**Step 5: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 6: Implement Notes View

**Files:**

- Modify: `components/WorkbenchTab.tsx`

**Step 1: Render notes branch**

Add:

```tsx
{activeView === "notes" && (
  <div style={{ padding: 12 }}>
    {(state.notes ?? []).length === 0 ? (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        No research notes yet.
      </div>
    ) : (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {(state.notes ?? []).map((note) => (
          <div key={note.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 9 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
              <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", minWidth: 28 }}>#{note.cellIndex}</span>
              <span>{statusIcon(note.status)}</span>
              <span style={{ color: "var(--text)", fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{note.title}</span>
            </div>
            <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.45 }}>
              {note.summary}
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
)}
```

**Step 2: Add copy notes action**

Add helper:

```ts
const copyNotes = useCallback(() => {
  if (!state?.notes) return;
  const text = state.notes.map((note) => `#${note.cellIndex} ${note.title}\n${note.summary}`).join("\n\n");
  void navigator.clipboard.writeText(text);
}, [state]);
```

Add `Copy` button visible on `activeView === "notes"`.

**Step 3: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 7: Add Artifact Prompt Builders and Wire Ask/Edit

**Files:**

- Create: `lib/workbench-prompts.ts`
- Modify: `components/AppShell.tsx`
- Modify: `components/WorkbenchTab.tsx`

**Step 1: Create prompt builders**

Create `lib/workbench-prompts.ts` with `buildAskAboutArtifactPrompt()` and `buildEditArtifactPrompt()` from the UI Design section.

Important constraints:

- Trim code if it is extremely long. Start with 4,000 chars max.
- Trim stdout/stderr to 1,500 chars each.
- Include artifact path and cell index.
- Make edit prompt instruct the agent to save a new artifact, not overwrite silently.

**Step 2: Import in AppShell**

Add:

```ts
import { buildAskAboutArtifactPrompt, buildEditArtifactPrompt } from "@/lib/workbench-prompts";
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";
```

**Step 3: Add callbacks**

In `AppShell.tsx` near `WorkbenchTab` render:

```tsx
onAskAboutArtifact={(artifact: WorkbenchArtifactRecord) => {
  chatInputRef?.current?.insertText(buildAskAboutArtifactPrompt(artifact));
}}
onEditArtifact={(artifact: WorkbenchArtifactRecord) => {
  chatInputRef?.current?.insertText(buildEditArtifactPrompt(artifact));
}}
```

**Step 4: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 8: Add Artifact Actions to Image File Viewer

**Files:**

- Modify: `components/FileViewer.tsx`
- Modify: `components/AppShell.tsx`

**Step 1: Extend FileViewer props**

Add optional props:

```ts
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";

interface Props {
  filePath: string;
  cwd?: string;
  onOpenFile?: (filePath: string, fileName: string) => void;
  scrollToLine?: number | null;
  workbenchSessionId?: string | null;
  onAskAboutArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onEditArtifact?: (artifact: WorkbenchArtifactRecord) => void;
}
```

Pass these through to `ImageViewer` only.

**Step 2: Fetch provenance in ImageViewer**

Extend `ImageViewer` props and state:

```ts
function ImageViewer({ filePath, cwd, workbenchSessionId, onAskAboutArtifact, onEditArtifact }: { ... }) {
  const [artifact, setArtifact] = useState<WorkbenchArtifactRecord | null>(null);

  useEffect(() => {
    if (!workbenchSessionId) {
      setArtifact(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({ path: filePath });
    fetch(`/api/sessions/${encodeURIComponent(workbenchSessionId)}/workbench-artifact?${params}`)
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((data: { artifact?: WorkbenchArtifactRecord | null }) => {
        if (!cancelled) setArtifact(data.artifact ?? null);
      })
      .catch(() => {
        if (!cancelled) setArtifact(null);
      });
    return () => { cancelled = true; };
  }, [filePath, workbenchSessionId]);
}
```

**Step 3: Add toolbar buttons to image status bar**

Inside `FileStatusBar.trailing`, before download:

```tsx
{artifact && (
  <>
    <span title={artifact.provenance.title}>Cell #{artifact.provenance.cellIndex}</span>
    <FileToolbarButton onClick={() => onAskAboutArtifact?.(artifact)} title="Ask about this Workbench artifact">Ask</FileToolbarButton>
    <FileToolbarButton onClick={() => onEditArtifact?.(artifact)} title="Edit this Workbench artifact">Edit</FileToolbarButton>
  </>
)}
```

**Step 4: Pass props from AppShell**

When rendering `FileViewer` for file tabs:

```tsx
<FileViewer
  filePath={activeFileTab.filePath}
  cwd={activeCwd ?? undefined}
  onOpenFile={handleOpenFile}
  scrollToLine={pendingScrollLine}
  workbenchSessionId={selectedSession?.sessionKind === "workbench" ? selectedSession.id : null}
  onAskAboutArtifact={(artifact) => chatInputRef?.current?.insertText(buildAskAboutArtifactPrompt(artifact))}
  onEditArtifact={(artifact) => chatInputRef?.current?.insertText(buildEditArtifactPrompt(artifact))}
/>
```

Also pass to `FilePreviewWindow` only if needed later. For this pass, file-tab viewer is enough; floating preview can remain unchanged.

**Step 5: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 9: Implement Reviewer Engine

**Files:**

- Create: `lib/workbench-review.ts`
- Modify: `lib/workbench-kernel-state.ts` only if adding optional type import

**Step 1: Create deterministic reviewer**

Create `lib/workbench-review.ts`:

```ts
import { existsSync, readFileSync, statSync } from "fs";
import path from "path";
import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchKernelState } from "./workbench-kernel-state";

export type WorkbenchReviewSeverity = "info" | "warning" | "error";
export type WorkbenchReviewIssueCode =
  | "artifact_missing_file"
  | "artifact_missing_provenance"
  | "artifact_failed_cell"
  | "artifact_unknown_cell_status"
  | "assistant_untraced_number";

export interface WorkbenchReviewIssue {
  id: string;
  severity: WorkbenchReviewSeverity;
  code: WorkbenchReviewIssueCode;
  title: string;
  detail: string;
  artifactId?: string;
  cellIndex?: number;
  messageId?: string;
}

export interface WorkbenchReview {
  generatedAt: string;
  issueCounts: Record<WorkbenchReviewSeverity, number>;
  issues: WorkbenchReviewIssue[];
}

function countIssues(issues: WorkbenchReviewIssue[]): Record<WorkbenchReviewSeverity, number> {
  return {
    info: issues.filter((issue) => issue.severity === "info").length,
    warning: issues.filter((issue) => issue.severity === "warning").length,
    error: issues.filter((issue) => issue.severity === "error").length,
  };
}

export function reviewWorkbenchArtifacts(artifacts: WorkbenchArtifactRecord[]): WorkbenchReviewIssue[] {
  const issues: WorkbenchReviewIssue[] = [];
  for (const artifact of artifacts) {
    if (!existsSync(artifact.path)) {
      issues.push({
        id: `${artifact.id}-missing-file`,
        severity: "error",
        code: "artifact_missing_file",
        title: "Artifact file is missing",
        detail: `${artifact.fileName} was recorded in the session but does not exist on disk.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
    if (artifact.provenance.status === "failed") {
      issues.push({
        id: `${artifact.id}-failed-cell`,
        severity: "warning",
        code: "artifact_failed_cell",
        title: "Artifact came from a failed cell",
        detail: `${artifact.fileName} is linked to cell #${artifact.provenance.cellIndex}, which failed. Check whether the file is stale or partial.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
    if (artifact.provenance.status === "unknown") {
      issues.push({
        id: `${artifact.id}-unknown-status`,
        severity: "info",
        code: "artifact_unknown_cell_status",
        title: "Artifact run status is unknown",
        detail: `${artifact.fileName} is linked to cell #${artifact.provenance.cellIndex}, but the parser could not confirm success.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
  }
  return issues;
}

export function buildWorkbenchReview(state: WorkbenchKernelState, artifacts: WorkbenchArtifactRecord[]): WorkbenchReview {
  const issues = reviewWorkbenchArtifacts(artifacts);
  return {
    generatedAt: new Date().toISOString(),
    issueCounts: countIssues(issues),
    issues,
  };
}
```

**Step 2: Keep number tracing for Task 10**

Do not implement assistant number tracing in the first reviewer commit unless artifact checks are complete and typecheck is clean. This keeps the first reviewer slice small.

**Step 3: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 10: Add Assistant Number Trace Heuristic

**Files:**

- Modify: `lib/workbench-review.ts`

**Step 1: Add helper to extract likely result numbers**

Add:

```ts
function extractLikelyResultNumbers(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```/g, " ");
  const matches = withoutCode.match(/(?:p\s*[<=>]\s*)?\b\d+(?:\.\d+)?(?:e[-+]?\d+)?\s*%?/gi) ?? [];
  return [...new Set(matches.map((item) => item.trim()).filter((item) => {
    const plain = item.replace(/[^0-9.]/g, "");
    if (!plain) return false;
    const numeric = Number(plain);
    if (!Number.isFinite(numeric)) return false;
    if (numeric >= 1900 && numeric <= 2100) return false;
    return item.includes(".") || item.includes("%") || /^p\s*[<=>]/i.test(item) || numeric >= 10;
  }))];
}
```

**Step 2: Build evidence text**

Add:

```ts
function buildEvidenceText(state: WorkbenchKernelState, artifacts: WorkbenchArtifactRecord[]): string {
  const cellText = state.cells.map((cell) => [cell.stdoutPreview, cell.stderrPreview].join("\n")).join("\n");
  const artifactNames = artifacts.map((artifact) => artifact.fileName).join("\n");
  return `${cellText}\n${artifactNames}`;
}
```

**Step 3: Feed assistant text later**

`WorkbenchKernelState` does not currently include assistant message prose. To avoid broad parser changes, add a second function that accepts assistant text later:

```ts
export function reviewAssistantNumbers(input: {
  assistantText: string;
  evidenceText: string;
  messageId?: string;
}): WorkbenchReviewIssue[] {
  const issues: WorkbenchReviewIssue[] = [];
  const evidence = input.evidenceText;
  for (const numberText of extractLikelyResultNumbers(input.assistantText)) {
    if (!evidence.includes(numberText)) {
      issues.push({
        id: `untraced-number-${input.messageId ?? "latest"}-${numberText}`,
        severity: "warning",
        code: "assistant_untraced_number",
        title: "Number is not traced to visible output",
        detail: `The assistant mentioned ${numberText}, but that exact value was not found in captured stdout/stderr or artifact names. Verify the source before using it.`,
        messageId: input.messageId,
      });
    }
  }
  return issues;
}
```

**Step 4: Defer parser integration if too large**

If integrating assistant prose into the session parser becomes invasive, keep this helper unused in this pass and document that Review v1 checks artifact traceability only. If integrating is straightforward, add `assistantTexts` to a private parser result but do not expose it publicly.

**Step 5: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 11: Add Review Endpoint and Kernel State Review Field

**Files:**

- Create: `app/api/sessions/[id]/workbench-review/route.ts`
- Modify: `app/api/sessions/[id]/kernel-state/route.ts`
- Modify: `lib/workbench-kernel-state.ts`

**Step 1: Extend state type**

Add optional field:

```ts
import type { WorkbenchReview } from "./workbench-review";

export interface WorkbenchKernelState {
  // existing fields...
  review?: WorkbenchReview;
}
```

**Step 2: Implement route**

Create `app/api/sessions/[id]/workbench-review/route.ts`:

```ts
import { NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { parseWorkbenchKernelState } from "@/lib/workbench-kernel-state";
import { buildWorkbenchArtifactRecords } from "@/lib/workbench-artifacts";
import { buildWorkbenchReview } from "@/lib/workbench-review";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!id) return NextResponse.json({ error: "session id required" }, { status: 400 });

    const sessionPath = await resolveSessionPath(id);
    if (!sessionPath) return NextResponse.json({ error: "session not found" }, { status: 404 });

    const state = parseWorkbenchKernelState(sessionPath);
    if (!state) return NextResponse.json({ error: "no kernel state found" }, { status: 404 });

    const artifacts = buildWorkbenchArtifactRecords(id, state.cells);
    return NextResponse.json(buildWorkbenchReview(state, artifacts));
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
```

**Step 3: Add review to kernel-state response**

In `kernel-state/route.ts`:

```ts
const review = buildWorkbenchReview(state, artifacts);
return NextResponse.json({ ...state, artifacts, notes, review });
```

**Step 4: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 12: Implement Review View

**Files:**

- Modify: `components/WorkbenchTab.tsx`

**Step 1: Render review summary in header**

Near subtitle, add compact status when `state.review` exists:

```tsx
{state.review && (
  <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap", fontSize: 10 }}>
    <span style={{ color: state.review.issueCounts.error > 0 ? "#f87171" : state.review.issueCounts.warning > 0 ? "#fbbf24" : "#34d399" }}>
      Review: {state.review.issues.length === 0 ? "no issues" : `${state.review.issues.length} issues`}
    </span>
  </div>
)}
```

**Step 2: Render Review tab**

Add branch:

```tsx
{activeView === "review" && (
  <div style={{ padding: 12 }}>
    {!state.review || state.review.issues.length === 0 ? (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        No deterministic traceability issues found.
      </div>
    ) : (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {state.review.issues.map((issue) => (
          <div key={issue.id} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ color: issue.severity === "error" ? "#f87171" : issue.severity === "warning" ? "#fbbf24" : "var(--text-dim)", fontSize: 11, fontWeight: 700 }}>
                {issue.severity.toUpperCase()}
              </span>
              {issue.cellIndex && <span style={{ color: "var(--text-dim)", fontSize: 10 }}>Cell #{issue.cellIndex}</span>}
            </div>
            <div style={{ marginTop: 5, color: "var(--text)", fontSize: 12, fontWeight: 650 }}>{issue.title}</div>
            <div style={{ marginTop: 4, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.45 }}>{issue.detail}</div>
          </div>
        ))}
      </div>
    )}
  </div>
)}
```

**Step 3: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 13: Add Manual Review Refresh

**Files:**

- Modify: `components/WorkbenchTab.tsx`

**Step 1: Add review loading state**

```ts
const [reviewRefreshing, setReviewRefreshing] = useState(false);
```

**Step 2: Add refresh function**

```ts
const refreshReview = useCallback(async () => {
  if (!sessionId) return;
  setReviewRefreshing(true);
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/workbench-review`);
    const review = await res.json();
    if (!res.ok || review.error) throw new Error(review.error ?? `HTTP ${res.status}`);
    setState((current) => current ? { ...current, review } : current);
  } catch {
    // Keep existing review; review is supplementary.
  } finally {
    setReviewRefreshing(false);
  }
}, [sessionId]);
```

**Step 3: Add button visible on Review tab**

```tsx
{activeView === "review" && (
  <button type="button" onClick={refreshReview} disabled={reviewRefreshing} style={...}>
    {reviewRefreshing ? "Reviewing..." : "Refresh"}
  </button>
)}
```

**Step 4: Run typecheck**

Run:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: PASS.

---

### Task 14: Documentation Update

**Files:**

- Modify: `docs/workbench-design.md`
- Modify: `CHANGELOG.md` only if this work will be released immediately

**Step 1: Add Workbench provenance section**

Append to `docs/workbench-design.md`:

```md
## Artifact Provenance and Review

Workbench artifacts are derived from the session JSONL and linked back to the `kernel_plot_run` or `kernel_plot_render` call that produced them. The right-panel Workbench tab presents this state as Runs, Artifacts, Notes, and Review views.

The first reviewer pass is deterministic. It checks whether generated files still exist, whether artifacts came from failed or unknown-status cells, and whether visible results are traceable to captured run output. It is a traceability aid, not a scientific correctness validator.
```

**Step 2: Changelog only when implementation ships**

Do not update `CHANGELOG.md` during planning. Update it during release/implementation if requested by repo release flow.

---

## Manual Verification Plan

Because the repo currently has no unit test runner, use focused manual checks plus TypeScript validation.

### Static validation

Run after each task:

```bash
node_modules/.bin/tsc --noEmit
```

Expected: no output / success.

### Runtime verification

Start dev server only after implementation is complete:

```bash
npm run dev
```

Open:

```txt
http://localhost:30141
```

Use an existing Workbench session with generated artifacts, or create a new Workbench session and generate a simple plot.

Check:

- Right panel has `Workbench` tab for Workbench sessions.
- Workbench tab has `Runs`, `Artifacts`, `Notes`, `Review` controls.
- `Runs` still shows previous cell list.
- `Artifacts` shows image artifacts and non-image artifacts.
- Artifact `Open` opens the existing file tab viewer.
- Artifact `Ask` inserts a prompt into chat input with artifact path and generating code.
- Artifact `Edit` inserts a prompt with “Requested change:” and original code.
- Opening a generated image in a file tab shows `Cell #N`, `Ask`, and `Edit` in the image toolbar.
- `Notes` shows deterministic log entries for each cell.
- `Review` shows no issues for valid succeeded artifacts, warning/error rows for missing files or failed/unknown status.
- `Export .ipynb` still works.

### Regression checks

- Non-Workbench chat sessions should not show Workbench tab.
- Non-artifact images should not show artifact Ask/Edit toolbar.
- File tree, Status tab, and existing file tabs should behave unchanged.
- Workbench sessions with no runs should still show “No workbench runs yet.”

---

## Rollout Strategy

Recommended commit slices:

1. `feat: derive workbench artifact provenance`
2. `feat: add workbench artifacts and notes views`
3. `feat: add artifact-level workbench prompts`
4. `feat: add workbench traceability reviewer`
5. `docs: document workbench artifact provenance`

Keep each slice typechecked before moving on.

---

## Risks and Mitigations

Risk: `kernel_plot_*` tool result details may vary by version.

Mitigation: Keep provenance derived from already-parsed `WorkbenchCell.artifacts`; do not require extra details fields beyond existing path/kind/mimeType.

Risk: Reviewer false positives on numbers.

Mitigation: Make number tracing conservative and warning-only. If noisy, ship artifact traceability checks first and leave assistant-number tracing disabled.

Risk: WorkbenchTab grows too large.

Mitigation: Implement first in place for speed. If it becomes hard to read, extract `WorkbenchArtifactsView`, `WorkbenchNotesView`, and `WorkbenchReviewView` after behavior is stable.

Risk: Fetching artifact provenance in every image viewer reparses session JSONL.

Mitigation: Only fetch when `workbenchSessionId` is provided. Add caching later only if it becomes visibly slow.

Risk: Users may interpret reviewer as scientific validation.

Mitigation: UI copy should say “traceability issues” and “No deterministic traceability issues found,” not “verified” or “scientifically correct.”
