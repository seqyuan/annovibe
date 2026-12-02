import { NextRequest, NextResponse } from "next/server";
import { mkdirSync, statSync } from "fs";
import {
  listProjects,
  upsertProject,
  renameProject,
  removeProject,
  touchProject,
  setProjectPinned,
  reorderProjects,
} from "@/lib/projects";
import { isAgentDirTarget } from "@/lib/file-access";
import { probeIndex, ensureIndexWatch, type IndexTarget } from "@/lib/session-index-watch";
import { canonicalizeCwd } from "@/lib/session-paths";
import type { ProjectInfo } from "@/lib/types";
import { apiErrorResponse } from "@/lib/api-error";

const NO_STORE = { "Cache-Control": "no-store" };

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function retryAfterMs(attempt: number): number {
  const table = [250, 500, 1000, 2000];
  return table[Math.min(Math.max(attempt, 0), table.length - 1)] ?? 2000;
}

interface StableProjectSnapshot {
  revision: string | null;
  projects: ProjectInfo[];
  stale: boolean;
  retryAfterMs?: number;
  error?: string;
}

async function stableProjectSnapshot(force: boolean, attempt = 0): Promise<StableProjectSnapshot> {
  const target: IndexTarget = { kind: "projects" };
  const mode = force ? "force" : "fresh";

  const before = await probeIndex(target, mode);
  if (before.stale || before.revision === null) {
    return { revision: null, projects: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: before.error };
  }

  let projects: ProjectInfo[];
  try {
    projects = await listProjects({ includeSessions: true, force });
  } catch (error) {
    console.error("[api] GET /api/projects: listProjects failed:", error);
    return { revision: null, projects: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: "Failed to list projects" };
  }

  const after = await probeIndex(target, mode, { nonJoinable: true });
  if (after.stale || after.revision === null) {
    return { revision: null, projects: [], stale: true, retryAfterMs: retryAfterMs(attempt), error: after.error };
  }

  if (before.revision === after.revision && before.generation === after.generation) {
    return { revision: before.revision, projects, stale: false };
  }

  if (attempt < 1) {
    return stableProjectSnapshot(force, attempt + 1);
  }
  return { revision: null, projects, stale: true, retryAfterMs: retryAfterMs(attempt) };
}

export async function GET(request: NextRequest) {
  try {
    ensureIndexWatch();
    const url = request.nextUrl;

    if (url.searchParams.get("fingerprint") === "1") {
      const clientRevision = url.searchParams.get("revision") ?? undefined;
      const probe = await probeIndex({ kind: "projects" }, "cached");
      if (probe.stale) {
        return NextResponse.json(
          { revision: null, unchanged: false, stale: true, error: probe.error },
          { status: 503, headers: NO_STORE },
        );
      }
      const unchanged = clientRevision !== undefined && clientRevision !== null && probe.revision === clientRevision;
      return NextResponse.json({ revision: probe.revision, unchanged, stale: false }, { headers: NO_STORE });
    }

    const force = url.searchParams.get("force") === "1";
    const result = await stableProjectSnapshot(force);
    return NextResponse.json(
      {
        revision: result.revision,
        projects: result.projects,
        stale: result.stale,
        ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/projects", extra: { stale: true }, headers: NO_STORE });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; create?: unknown };
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400, headers: NO_STORE });
    }
    const cwd = canonicalizeCwd(body.cwd);
    // The agent dir holds the credentials this server runs on; `/api/files`
    // refuses every path inside it (see `isAgentDirTarget()`), so accepting it
    // as a project would only produce an empty tree and a stream of 403s.
    // `create` is refused too: `mkdirSync(recursive)` under an ancestor of it
    // is how a typo turns into a silently dead project.
    if (isAgentDirTarget(cwd)) {
      return NextResponse.json(
        { error: "The agent configuration directory cannot be used as a project" },
        { status: 403, headers: NO_STORE },
      );
    }
    if (body.create === true) {
      mkdirSync(cwd, { recursive: true });
    }
    if (!isDirectory(cwd)) {
      return NextResponse.json({ error: "Project path must be an existing directory" }, { status: 400, headers: NO_STORE });
    }
    const project = upsertProject(cwd, {});
    return NextResponse.json({ ok: true, project }, { headers: NO_STORE });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/projects", headers: NO_STORE });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json() as {
      cwd?: unknown;
      name?: unknown;
      touch?: unknown;
      pinned?: unknown;
      order?: unknown;
    };

    if (Array.isArray(body.order)) {
      const order = body.order.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
      reorderProjects(order);
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }

    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400, headers: NO_STORE });
    }

    if (body.touch === true) {
      touchProject(body.cwd);
    } else if (typeof body.name === "string") {
      renameProject(body.cwd, body.name);
    } else if (typeof body.pinned === "boolean") {
      setProjectPinned(body.cwd, body.pinned);
    } else {
      return NextResponse.json({ error: "No valid update fields provided" }, { status: 400, headers: NO_STORE });
    }
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (error) {
    return apiErrorResponse(error, { context: "PATCH /api/projects", headers: NO_STORE });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown };
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400, headers: NO_STORE });
    }
    removeProject(body.cwd);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (error) {
    return apiErrorResponse(error, { context: "DELETE /api/projects", headers: NO_STORE });
  }
}
