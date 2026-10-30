import { NextRequest, NextResponse } from "next/server";
import { listAllSessions, listSessionsForCwd, canonicalizeCwd } from "@/lib/session-reader";
import { getRunningRpcSessionIds } from "@/lib/rpc-manager";
import { getCachedSessionList, setCachedSessionListIfCurrent } from "@/lib/session-list-cache";
import { probeIndex, ensureIndexWatch, type IndexTarget } from "@/lib/session-index-watch";
import type { SessionInfo } from "@/lib/types";
import { apiErrorResponse } from "@/lib/api-error";

const NO_STORE = { "Cache-Control": "no-store" };

function retryAfterMs(attempt: number): number {
  const table = [250, 500, 1000, 2000];
  return table[Math.min(Math.max(attempt, 0), table.length - 1)] ?? 2000;
}

interface StableSessionSnapshot {
  revision: string | null;
  sessions: SessionInfo[];
  stale: boolean;
  retryAfterMs?: number;
  error?: string;
}

async function stableSessionSnapshot(cwd: string, force: boolean, attempt = 0): Promise<StableSessionSnapshot> {
  const target: IndexTarget = { kind: "cwd", cwd };
  const mode = force ? "force" : "fresh";

  const before = await probeIndex(target, mode);
  if (before.stale || before.revision === null) {
    return { revision: null, sessions: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: before.error };
  }

  const cached = getCachedSessionList(cwd, { revision: before.revision, generation: before.generation });
  let sessions: SessionInfo[];
  if (cached) {
    sessions = cached;
  } else {
    try {
      sessions = await listSessionsForCwd(cwd, { force });
    } catch (error) {
      console.error("[api] GET /api/sessions: listSessionsForCwd failed:", error);
      return { revision: null, sessions: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: "Failed to list sessions" };
    }
  }

  const after = await probeIndex(target, mode, { nonJoinable: true });
  if (after.stale || after.revision === null) {
    return { revision: null, sessions: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: after.error };
  }

  if (before.revision === after.revision && before.generation === after.generation) {
    setCachedSessionListIfCurrent(cwd, { revision: before.revision, generation: before.generation }, sessions);
    return { revision: before.revision, sessions, stale: false };
  }

  if (attempt < 1) {
    return stableSessionSnapshot(cwd, force, attempt + 1);
  }
  return { revision: null, sessions, stale: true, retryAfterMs: retryAfterMs(attempt) };
}

export async function GET(request: NextRequest) {
  try {
    ensureIndexWatch();
    const url = request.nextUrl;
    const runningSessionIds = getRunningRpcSessionIds();

    // Legacy `cwds` batch branch removed (comma encoding cannot express a cwd
    // containing a comma reliably). Callers must use the single-cwd stable API.
    if (url.searchParams.get("cwds") !== null) {
      return NextResponse.json(
        { error: "cwds batch query removed; use the per-cwd stable API" },
        { status: 410, headers: NO_STORE },
      );
    }

    const cwdParam = url.searchParams.get("cwd");
    const fingerprint = url.searchParams.get("fingerprint") === "1";
    const force = url.searchParams.get("force") === "1";

    // No cwd: compatibility/diagnostic global read. Not used by the sidebar and
    // deliberately NOT backed by the per-cwd cache (no multi-cwd snapshot
    // guarantee).
    if (!cwdParam) {
      const sessions = await listAllSessions({ force });
      return NextResponse.json({ sessions, runningSessionIds, stale: false }, { headers: NO_STORE });
    }

    // `URLSearchParams.get()` already percent-decodes; a second decode would
    // corrupt a cwd containing `%` (or throw URIError).
    const cwd = canonicalizeCwd(cwdParam);
    if (!cwd) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400, headers: NO_STORE });
    }

    if (fingerprint) {
      const clientRevision = url.searchParams.get("revision") ?? undefined;
      const probe = await probeIndex({ kind: "cwd", cwd }, "cached");
      if (probe.stale) {
        return NextResponse.json(
          { revision: null, unchanged: false, stale: true, error: probe.error },
          { status: 503, headers: NO_STORE },
        );
      }
      const unchanged = clientRevision !== undefined && clientRevision !== null && probe.revision === clientRevision;
      return NextResponse.json({ revision: probe.revision, unchanged, stale: false }, { headers: NO_STORE });
    }

    const result = await stableSessionSnapshot(cwd, force);

    // Pagination is applied to the (possibly cached) full snapshot. The cache
    // therefore stays one entry per cwd; a page request cannot poison a full
    // request or vice versa. No `limit` keeps the pre-0.9 contract: full list.
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    let limit: number | null = null;
    if (limitParam !== null) {
      const parsed = Number.parseInt(limitParam, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return NextResponse.json({ error: "limit must be a positive integer" }, { status: 400, headers: NO_STORE });
      }
      limit = Math.min(parsed, 1000);
    }
    let offset = 0;
    if (offsetParam !== null) {
      const parsed = Number.parseInt(offsetParam, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return NextResponse.json({ error: "offset must be a non-negative integer" }, { status: 400, headers: NO_STORE });
      }
      offset = parsed;
    }

    const total = result.sessions.length;
    const sessions = limit === null
      ? result.sessions
      : result.sessions.slice(offset, offset + limit);
    const hasMore = limit !== null && offset + sessions.length < total;

    return NextResponse.json(
      {
        revision: result.revision,
        sessions,
        total,
        hasMore,
        offset,
        limit,
        runningSessionIds,
        stale: result.stale,
        ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions", extra: { stale: true }, headers: NO_STORE });
  }
}
