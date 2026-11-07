import { NextResponse } from "next/server";
import { statSync } from "node:fs";
import { apiErrorResponse } from "@/lib/api-error";
import { resolveSessionPath } from "@/lib/session-reader";
import { readSessionHeaderLine } from "@/lib/session-reparent";
import {
  listRunDirNames,
  readArtifactMetas,
  resolveSubagentLayout,
} from "@/lib/subagent-artifacts";
import { buildSubagentRunsCacheKey } from "@/lib/subagent-memo-key";
import { buildSubagentRuns, countOmittedSubagentRuns } from "@/lib/subagent-runs";
import type { SubagentRunsResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

declare global {
  // Survives Next.js hot-reload; a module-level Map does not (see lib/rpc-manager.ts).
  var __annovibeSubagentRunsCache: Map<string, SubagentRunsResponse> | undefined;
}

/** One entry per (parent file, mtimes) tuple; a session changing shape makes a new key. */
const MEMO_MAX = 4;

/**
 * Which subagent runs belong to this session — a **disk-only** answer.
 *
 * Deliberately zero `AgentSession` and zero parent-body parsing: the sidebar asks
 * this on every open, and creating a session to answer "did this chat spawn
 * subagents?" would load skills, extensions and a model runtime for a list of
 * directory names. Everything here is `readdir` + bounded meta reads through
 * `lib/subagent-artifacts.ts`.
 *
 * This route's own fields never carry a path: `locateChildSession()` returns one
 * internally, and only sizes / indices / ids are forwarded. (Transcript *text*
 * elsewhere in the API may contain paths — that is the child's own content.)
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const url = new URL(req.url);
  const forceRefresh = url.searchParams.get("refresh") === "1";

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });

    // `readArtifactMetas()` filters on the parent's header uuid, not its path.
    const parentSessionId = readParentSessionId(filePath);
    if (!parentSessionId) {
      throw new Error("Session header is unreadable (no id)");
    }

    const layout = resolveSubagentLayout(filePath);

    // Mtimes / sizes are read *before* the contents: an in-place rewrite during
    // assembly then makes the next request compute a different key, so stale data
    // is never re-served under a fresh-looking key. The member set is a single
    // bounded `readdir` and has to come before the key so the per-run directory
    // mtimes and the artifact signature can join it; the expensive meta reads
    // still happen after. See `lib/subagent-memo-key.ts` for why the artifact
    // signature exists (same-name rewrites bump no directory mtime).
    const runDirInfo = listRunDirNames(layout.runRoot);
    const cacheKey = buildSubagentRunsCacheKey({
      sessionFile: filePath,
      runRoot: layout.runRoot,
      artifactsDir: layout.artifactsDir,
      runDirNames: runDirInfo.names,
    });

    if (!forceRefresh) {
      const cached = getMemo().get(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { "Cache-Control": "no-store" } });
      }
    }

    const metaRead = readArtifactMetas(layout.artifactsDir, parentSessionId);
    const runs = buildSubagentRuns({
      layout,
      parentSessionFile: filePath,
      metas: metaRead.metas,
      runDirNames: runDirInfo.names,
    });

    const response: SubagentRunsResponse = {
      sessionId: id,
      runs,
      omitted: countOmittedSubagentRuns({
        metas: metaRead.metas,
        runDirNames: runDirInfo.names,
        runs,
        truncatedRunDirs: runDirInfo.truncated,
        truncatedMetaFiles: metaRead.truncatedFiles,
        scanCapped: metaRead.scanCapped,
      }),
      artifactsAvailable: isDirectory(layout.artifactsDir),
      empty: runs.length === 0,
    };

    writeMemo(cacheKey, response);
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]/subagents" });
  }
}

function getMemo(): Map<string, SubagentRunsResponse> {
  if (!globalThis.__annovibeSubagentRunsCache) {
    globalThis.__annovibeSubagentRunsCache = new Map();
  }
  return globalThis.__annovibeSubagentRunsCache;
}

function writeMemo(key: string, value: SubagentRunsResponse): void {
  const memo = getMemo();
  memo.set(key, value);
  // Insertion order is the eviction order: keys are unique per mtime tuple, so a
  // hit never needs re-ordering — the next write of that file changes the key.
  while (memo.size > MEMO_MAX) {
    const oldest = memo.keys().next();
    if (oldest.done) break;
    memo.delete(oldest.value);
  }
}

/**
 * The parent uuid written in the session's first line.
 *
 * Read from the same bounded head window as everything else (`readSessionHeaderLine`
 * caps the read at 64 KB and returns only the first complete line). We cannot use
 * `parseSessionHeaderLine()` alone: it intentionally narrows the result to the
 * reparenting fields (`cwd` / `parentSession`) and drops `id`.
 */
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

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}
