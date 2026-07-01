# Workbench Design

## Goal

Replace the old "plot mode" product concept with a first-class `Workbench` entrypoint.

`Workbench` is not a prompt hint. It is an explicit analysis workspace launcher that:

- starts from the current chat/project context
- creates a dedicated analysis-oriented session by default
- reuses the existing warm R/Python runtime stack
- keeps runtime lifecycle, idle timeout, and release controls aligned with the existing warmplot behavior

The initial implementation should be narrow and real:

1. rename the product surface from `Plot` / `Plot mode` / `Plot Kernels` to `Workbench`
2. add a top-bar `Workbench` launcher button to the right of the session title area
3. launch a dedicated child session by default
4. reuse existing `kernel_plot_*` tools and warmplot runtime/settings instead of inventing a second runtime
5. de-emphasize prompt-triggered plot mode as a primary workflow

This first Workbench version does **not** need to ship the full Seurat/AnnData explorer UI yet. It establishes the runtime/session shell that later analysis adapters will plug into.

## Product Model

### User-facing concept

Workbench is an explicit mode for analysis-oriented work that combines:

- warm R/Python runtime
- structured data/object loading intent
- a dedicated session boundary
- later: adapter-specific explorer UI

It should feel like "launch a working analysis context", not "toggle a plot tool preset".

### Entry points

Primary entry point:

- top bar `Workbench` button, placed to the right of the session title area

Future/secondary entry points:

- input-area button
- file hover action such as `Open in Workbench`

All entry points should route into the same launcher logic.

## Session Strategy

### Default behavior

Launching Workbench from an existing session should create a **new child session** by default.

Reasons:

- avoids polluting the current general-purpose chat
- gives Workbench its own long-running context
- preserves parent/child structure already supported by session headers
- aligns with future dataset- and artifact-heavy analysis threads

### Why not in-session branch by default

In-session branches (`navigate_tree`) are useful for alternate continuations inside the same file, but they are not the right default container for long-lived analysis state. Workbench should default to a separate session file.

### Launcher session modes

Initial launcher options:

- `New Workbench Session` (default)
- `Reuse Current New Chat` only when no real session exists yet and the user is already on a fresh unsent chat

Non-goal for first pass:

- full "reuse existing workbench session" picker
- fork-from-arbitrary-entry in the launcher

Those can come later. The current UI already supports message-level session fork for existing sessions.

## Runtime Strategy

### Reuse existing warm runtime

Workbench should reuse:

- `kernel_plot_run`
- `kernel_plot_stop`
- `kernel_plot_artifacts`
- warmplot global/project config
- existing idle-timeout policy
- existing runtime status/release API

This means the old implementation remains technically useful, but the product surface is renamed and repurposed.

### Naming

Public UI naming should move to:

- `Workbench`
- `Workbench Runtime`
- `Workbench Preset`

Internal API/file names may stay on old `plot` names for now when changing them would create unnecessary churn. We should prefer shallow compatibility over broad mechanical renames.

## Launcher

### First-pass fields

The first launcher modal should collect:

- `Kernel`
  - `R`
  - `Python`
- `Session`
  - default informational text explaining that Workbench starts a dedicated child session
- `Sources`
  - optional primary data file path
  - optional notes / extra source hints

This version does not need a full file picker. A text field with optional prefill from current context is enough.

### Initial prompt strategy

The launcher creates a real session by sending a first prompt immediately. That prompt should:

- identify the launch as a Workbench session
- state the chosen kernel
- include optional source file hints
- direct the agent to use the warm runtime tools instead of generic shell plotting
- ask for concise initialization and readiness confirmation

This keeps the first implementation aligned with the existing agent/session model.

## Tool Preset Strategy

The old `full-plot` preset becomes `workbench`.

Its tool contents remain:

- `PRESET_FULL`
- `kernel_plot_run`
- `kernel_plot_stop`
- `kernel_plot_artifacts`

The preset is still useful because Workbench sessions should start with these tools enabled.

## Settings and Lifecycle

Settings currently exposed under `Plot Kernels` should remain the authoritative lifecycle controls for now, but the UI copy changes to `Workbench Runtime`.

Reused behaviors:

- idle timeout
- current-chat runtime memory view
- release current chat runtime
- per-project runtime configuration

This preserves one lifecycle system.

## Artifact Provenance and Review

Workbench artifacts are derived from the session JSONL and linked back to the `kernel_plot_run` or `kernel_plot_render` call that produced them. The right-panel Workbench tab presents this derived state as Runs, Artifacts, Notes, and Review views.

The first reviewer pass is deterministic. It checks whether generated files still exist and whether artifacts came from failed or unknown-status cells. It is a traceability aid, not a scientific correctness validator.

## UI Migration Rules

### Replace

- top-bar `Plot` button -> `Workbench`
- `Plot Kernels` settings copy -> `Workbench Runtime`
- tool preset label `Plot` -> `Workbench`
- user-facing references to "plot mode" -> "Workbench"

### Keep

- existing runtime APIs under `/api/plot-kernels`
- existing warm runtime extension/tool ids
- existing package usage of `@seqyuan/pi-kernel-plot`

These are implementation details and can be renamed later if needed.

## Non-goals for this pass

- full Seurat/H5AD explorer implementation
- adapter abstraction for all omics types
- replacing the current external app modal system
- migrating backend route paths from `/api/plot-kernels`
- removing the warmplot package integration

## Acceptance Criteria

This design is implemented when:

1. there is a new `Workbench` top-bar button in the session title area
2. clicking it opens a launcher modal
3. launching creates/enters a dedicated workbench-oriented session
4. the workbench session starts with the warm runtime preset enabled
5. public UI copy no longer presents "plot mode" as a primary feature
6. runtime controls/settings are renamed to Workbench-facing language while reusing the existing lifecycle behavior

