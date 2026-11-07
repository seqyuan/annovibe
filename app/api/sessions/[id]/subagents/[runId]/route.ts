import { NextResponse } from "next/server";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { apiErrorResponse } from "@/lib/api-error";
import { resolveSessionPath } from "@/lib/session-reader";
import { readSessionHeaderLine } from "@/lib/session-reparent";
import {
  MAX_CHILDREN,
  listRunDirNames,
  locateChildSession,
  readArtifactMetas,
  resolveSubagentLayout,
} from "@/lib/subagent-artifacts";
import type { SubagentMeta } from "@/lib/subagent-artifacts";
import {
  OUTPUT_TAIL_DEFAULT_BYTES,
  OUTPUT_TAIL_MAX_BYTES,
  OUTPUT_TAIL_MIN_BYTES,
  isOutputArtifactName,
  matchOutputArtifactName,
  readOutputTail,
} from "@/lib/subagent-output";
import { buildSubagentRuns } from "@/lib/subagent-runs";
import { projectTimeline } from "@/lib/subagent-timeline";
import type { SubagentChildSummary, SubagentRunDetailResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;
const VIEWS = ["timeline", "output", "full"] as const;
type DetailView = (typeof VIEWS)[number];

/**
 * Drill-down into **one** subagent child: its timeline and its final output.
 *
 * Three things this route is deliberately *not* doing:
 *
 * 1. **No `resolveSessionPath(runId)`.** The directory name pi-subagents writes
 *    is the *run group* id; the child session inside it carries a completely
 *    different `id` in its header (measured: directory `9d14247a…`, header
 *    `01a19b36…`). Looking a child up by id would resolve to the parent session
 *    (or 404) and silently serve the wrong file. Children are located only by
 *    enumerating directories — `locateChildSession()` — which additionally
 *    verifies the header's `parentSession` is the parent we were asked about.
 * 2. **No `AgentSession` and no parent-body parsing.** Everything is readdir +
 *    bounded reads; opening a wrapper here would load extensions and a model
 *    runtime to answer "show me what the child did".
 * 3. **No cache, in-process or HTTP.** A running child is appending to this very
 *    file, so any memo would freeze the timeline on a stale page. The projection
 *    is one 256 KB backward chunk (~6 ms on a 734 KB child), so there is nothing
 *    worth caching.
 *
 * Degrade, never fail: a missing child session, a missing output artifact and an
 * unreadable file are reported in `degraded` with a 200 response. Only invalid
 * parameters and an unknown session / run are 4xx.
 *
 * The route's own fields never carry a path: `locateChildSession()` returns one
 * internally and it stops there. Timeline **text** can contain absolute paths,
 * because those are what the child itself read (`read /Volumes/…`); that is
 * content, not a leak of server-side locations.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  const { id, runId } = await params;
  const url = new URL(req.url);
  const query = url.searchParams;

  const child = intParam(query.get("child"), 0, 0, MAX_CHILDREN - 1);
  if (child === null) {
    return paramError(`child must be an integer 0..${MAX_CHILDREN - 1}`, "INVALID_CHILD");
  }

  const view = viewParam(query.get("view"));
  if (view === null) {
    return paramError("view must be timeline, output or full", "INVALID_VIEW");
  }

  const limit = intParam(query.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = intParam(query.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
  const maxOutputBytes = intParam(
    query.get("maxOutputBytes"),
    OUTPUT_TAIL_DEFAULT_BYTES,
    OUTPUT_TAIL_MIN_BYTES,
    OUTPUT_TAIL_MAX_BYTES,
  );
  if (limit === null || offset === null || maxOutputBytes === null) {
    return paramError(
      `limit must be 1..${MAX_LIMIT}, offset >= 0, maxOutputBytes ${OUTPUT_TAIL_MIN_BYTES}..${OUTPUT_TAIL_MAX_BYTES}`,
      "INVALID_LIMIT",
    );
  }

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json(
        { error: "Session not found", code: "SESSION_NOT_FOUND" },
        { status: 404 },
      );
    }

    const layout = resolveSubagentLayout(filePath);
    // `readArtifactMetas()` filters on the parent's **header uuid**, not its path.
    const parentSessionId = readParentSessionId(filePath);
    const metas = parentSessionId
      ? readArtifactMetas(layout.artifactsDir, parentSessionId).metas
      : [];

    // Membership: a run is known if its run directory exists *or* a meta names it.
    // The union matters — a run known only by its meta has a summary and possibly
    // an output but no child session, which must degrade (`no-session`) rather
    // than 404. An id in neither set was never observed on disk.
    const runDirInfo = listRunDirNames(layout.runRoot);
    const knownRunIds = new Set<string>(runDirInfo.names);
    for (const meta of metas) knownRunIds.add(meta.runId);
    if (!knownRunIds.has(runId)) {
      return NextResponse.json(
        { error: "Subagent run not found", code: "RUN_NOT_FOUND" },
        { status: 404 },
      );
    }

    // Only this run's metas: `buildSubagentRuns()` walks every run and every child,
    // and each child costs a `readdir` of the run root. Measured on a 50-run ×
    // 16-child directory that is ~53 ms per row opened, for a summary nobody else
    // asked for. The summary shape is still the list route's — same function, one
    // run of input.
    const runMetas = metas.filter((meta) => meta.runId === runId);
    const runs = buildSubagentRuns({
      layout,
      parentSessionFile: filePath,
      metas: runMetas,
      runDirNames: runDirInfo.names.includes(runId) ? [runId] : [],
    });
    const run = runs.find((candidate) => candidate.runId === runId);
    const summary: SubagentChildSummary | null =
      run?.children.find((candidate) => candidate.childIndex === child) ?? null;

    const degraded: NonNullable<SubagentRunDetailResponse["degraded"]> = {};
    let timeline: SubagentRunDetailResponse["timeline"] = null;
    let output: SubagentRunDetailResponse["output"] = null;

    if (view !== "output") {
      // A run whose metas were read enumerates its own children, so an index that
      // is not among them does not exist. This guard is not cosmetic:
      // `locateChildSession()` deliberately falls back to *any* `run-*` sibling
      // (the index in a file name and in a directory name are written by
      // different code paths and can disagree), which would otherwise serve
      // child 0's timeline under `child=3`. A run known only by its directory has
      // no metas at all, so there the exact `run-<child>` candidate is the only
      // available truth.
      const childEnumerated = run !== undefined && run.children.length > 0;
      const childKnown = run?.children.some((candidate) => candidate.childIndex === child) ?? false;
      if (childEnumerated && !childKnown) {
        degraded.timeline = "no-session";
      } else {
        // The one and only way from `runId` to a file: membership + containment +
        // header kinship, all inside the artifacts layer.
        const located = locateChildSession(layout, runId, child, filePath);
        if (!located) {
          degraded.timeline = "no-session";
        } else {
          const projection = projectTimeline(located.file, { limit, offset });
          timeline = {
            items: projection.items,
            hasEarlier: projection.hasEarlier,
            bytesRead: projection.bytesRead,
            fileBytes: projection.fileBytes,
          };
          // `empty` has no member in the response's closed set and must not be
          // relabelled `unreadable` (an empty file is readable): `fileBytes: 0`
          // with an empty page already says exactly that. `budget` is forwarded
          // verbatim: the page is short because the byte budget stopped the walk,
          // and the client needs that to explain it instead of dropping
          // "load earlier" (docs/tech-debt.md §20 item 2).
          if (projection.degraded === "unreadable" || projection.degraded === "budget") {
            degraded.timeline = projection.degraded;
          }
        }
      }
    }

    if (view !== "timeline") {
      output = readOutputFor(layout.artifactsDir, metas, runId, child, maxOutputBytes, degraded);
    }

    const response: SubagentRunDetailResponse = {
      sessionId: id,
      runId,
      child,
      summary,
      timeline,
      output,
      ...(Object.keys(degraded).length > 0 ? { degraded } : {}),
    };
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error, {
      context: "GET /api/sessions/[id]/subagents/[runId]",
    });
  }
}

/**
 * `null` when `raw` is present but not an integer in `[min, max]`; `fallback`
 * when the parameter is absent. An empty value (`?limit=`) is invalid, not a
 * default — otherwise a client bug would silently get 40 items.
 */
function intParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null) return fallback;
  if (!/^-?\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return null;
  return value < min || value > max ? null : value;
}

function viewParam(raw: string | null): DetailView | null {
  if (raw === null) return "full";
  const value = raw.trim();
  return (VIEWS as readonly string[]).includes(value) ? (value as DetailView) : null;
}

function paramError(error: string, code: string): NextResponse {
  return NextResponse.json({ error, code }, { status: 400 });
}

/**
 * Read the tail of the child's `*_output.md`.
 *
 * The file name is built **only** from meta values the server read off disk
 * (`runId` / `agent` / `childIndex`) and then matched by equality against a
 * directory listing — no caller fragment ever reaches a path. Preference goes to
 * a meta that actually reported an output size, since several metas can share
 * one `(runId, childIndex)` (the extension rewrites them).
 */
function readOutputFor(
  artifactsDir: string,
  metas: readonly SubagentMeta[],
  runId: string,
  child: number,
  maxBytes: number,
  degraded: NonNullable<SubagentRunDetailResponse["degraded"]>,
): SubagentRunDetailResponse["output"] {
  const meta = pickOutputMeta(metas, runId, child);
  if (!meta) {
    // A run known only by its directory has no meta, hence no artifact name.
    degraded.output = "no-artifact";
    return null;
  }

  const fileName = matchOutputArtifactName(listFileNames(artifactsDir), {
    runId,
    agent: meta.agent,
    childIndex: child,
  });
  if (!fileName) {
    degraded.output = "no-artifact";
    return null;
  }

  const tail = readOutputTail(join(artifactsDir, fileName), maxBytes);
  if (!tail) {
    // Listed a moment ago but gone / not a regular file now → the artifact is
    // absent; a file that exists yet cannot be read is the unreadable case.
    degraded.output = isRegularFile(join(artifactsDir, fileName)) ? "unreadable" : "no-artifact";
    return null;
  }
  return { text: tail.text, truncated: tail.truncated, bytes: tail.bytes };
}

function pickOutputMeta(
  metas: readonly SubagentMeta[],
  runId: string,
  child: number,
): SubagentMeta | undefined {
  let best: SubagentMeta | undefined;
  for (const meta of metas) {
    if (meta.runId !== runId || meta.childIndex !== child) continue;
    const metaBytes = meta.outputBytes ?? -1;
    const bestBytes = best?.outputBytes ?? -1;
    if (!best || metaBytes > bestBytes) best = meta;
  }
  return best;
}

function listFileNames(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isOutputArtifactName(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function isRegularFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

/** The parent uuid written in the session's first line (bounded 64 KB head read). */
function readParentSessionId(filePath: string): string | null {
  const headerLine = readSessionHeaderLine(filePath);
  if (!headerLine) return null;
  try {
    const parsed = JSON.parse(headerLine) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const header = parsed as Record<string, unknown>;
    if (header.type !== "session") return null;
    const value = typeof header.id === "string" ? header.id.trim() : "";
    return value || null;
  } catch {
    return null;
  }
}
