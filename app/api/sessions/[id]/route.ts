import { NextResponse } from "next/server";
import { tryStringify } from "@/lib/safe-json";
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  resolveSessionPath,
  invalidateSessionPathCache,
  buildSessionContext,
  getCachedSessionContext,
  setCachedSessionContext,
  invalidateCachedSessionContext,
  hasDeferredBlocks,
} from "@/lib/session-reader";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSessionMeta, removeSessionMeta } from "@/lib/session-meta-store";
import { bumpSessionIndex, bumpProjectIndex } from "@/lib/session-index-watch";
import { invalidateProjection } from "@/lib/session-projection-cache";
import { getSessionNameFromEntries } from "@/lib/session-name";
import { projectTreeForResponse } from "@/lib/project-tree";
import { apiErrorResponse } from "@/lib/api-error";
import type { SessionEntry, SessionTreeNode } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Extract a UUID-looking session id from an absolute session file path. */
function sessionIdFromPath(filePath: string): string | undefined {
  const base = filePath.split("/").pop() ?? "";
  const match = base.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match?.[0];
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const url = new URL(req.url);
    const deferThinking = url.searchParams.get("deferThinking") === "1";
    const deferToolResultImages = url.searchParams.get("deferMedia") === "1";
    const wantsDeferredContext = deferThinking || deferToolResultImages;
    const wantsFullTree = url.searchParams.get("treeView") === "full";

    // Check LRU cache before parsing the JSONL
    let currentMtime = 0;
    try { currentMtime = statSync(filePath).mtimeMs; } catch { /* stat failed */ }
    const cached = getCachedSessionContext(id, currentMtime);

    const sm = cached ? null : SessionManager.open(filePath);
    const entries = (cached ? cached.entries : sm!.getEntries()) as ReturnType<ReturnType<typeof SessionManager.open>["getEntries"]>;
    const rawTree = (cached ? cached.tree : sm!.getTree()) as unknown as SessionTreeNode[];
    // The cache always holds the unprojected tree: projection happens at the
    // response boundary only, otherwise `?treeView=full` would serve a trimmed
    // tree and a cached load would silently lose branches.
    let tree = rawTree;
    if (!wantsFullTree) {
      try {
        tree = projectTreeForResponse(rawTree);
      } catch (error) {
        console.warn("[sessions/[id]] tree projection failed; serving raw tree", error);
        tree = rawTree;
      }
    }
    // `leafId` is legitimately null for an empty session; `??` would fall
    // through to the null `sm` in that case.
    const leafId = cached ? cached.leafId : sm!.getLeafId();
    const header = (cached
      ? (cached.header ?? SessionManager.open(filePath).getHeader())
      : sm!.getHeader()) as unknown as
      { id?: string; cwd?: string; timestamp?: string } | undefined;

    // A cached full context is reusable for a full request; a deferred cache
    // entry is reusable for another deferred request but must be rebuilt when
    // full thinking/media is requested.
    let context: ReturnType<typeof buildSessionContext>;
    if (cached && !wantsDeferredContext && !hasDeferredBlocks(cached.context)) {
      context = cached.context;
    } else {
      context = buildSessionContext(entries as never, leafId, {
        deferThinking,
        deferToolResultImages,
      });
      setCachedSessionContext(id, {
        entries: entries as never,
        tree: rawTree as never,
        leafId,
        context,
        filePath,
        mtime: currentMtime,
        header,
      });
    }

    // Pagination: slice messages for limit/offset
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    const limit = limitParam ? Math.max(1, Math.min(200, Number(limitParam))) : 0;
    const offset = offsetParam ? Math.max(0, Number(offsetParam)) : 0;
    const totalMessages = context.messages.length;
    const pageContext = limit > 0
      ? {
          ...context,
          messages: context.messages.slice(Math.max(0, totalMessages - offset - limit), totalMessages - offset),
          entryIds: (context.entryIds ?? []).slice(Math.max(0, totalMessages - offset - limit), totalMessages - offset),
        }
      : context;
    const hasMore = offset + limit < totalMessages;

    let modified = header?.timestamp ?? new Date().toISOString();
    try { modified = statSync(filePath).mtime.toISOString(); } catch { /* use header timestamp */ }
    const cwd = header?.cwd ?? "";
    let cwdExists = false;
    if (cwd) {
      try { cwdExists = statSync(cwd).isDirectory(); } catch { cwdExists = false; }
    }
    // Read parentSession and metadata directly — avoid the full listAllSessions()
    // scan which blocks the event loop when another tab has an active agent
    // writing to session files.
    let parentSessionId: string | undefined = undefined;
    const parentPath = (header as Record<string, unknown>)?.parentSession as string | undefined;
    if (parentPath) {
      parentSessionId = sessionIdFromPath(parentPath);
    }
    const sessionMeta: ReturnType<typeof getSessionMeta> = getSessionMeta(id);
    const smName = getSessionNameFromEntries(entries as unknown as SessionEntry[]);
    const info = header ? {
      path: filePath,
      id: header.id,
      cwd,
      cwdExists,
      name: smName,
      created: header.timestamp,
      modified,
      messageCount: totalMessages,
      firstMessage: context.messages.find((m) => m.role === "user")
        ? (() => {
            const msg = context.messages.find((m) => m.role === "user")!;
            const c = (msg as { content: unknown }).content;
            return typeof c === "string" ? c : (Array.isArray(c) ? (c.find((b: { type: string }) => b.type === "text") as { text: string } | undefined)?.text ?? "" : "") || "(no messages)";
          })()
        : "(no messages)",
      parentSessionId,
      sessionKind: sessionMeta?.sessionKind,
      createdBy: sessionMeta?.createdBy,
      sessionMeta,
    } : null;

    // Lightweight metadata probe (`?infoOnly=1`): the UI uses it to locate a
    // remembered session by id, which used to download the whole context. A
    // caller that also asks for runtime state gets the full path instead, so
    // multi-tab/IM reconciliation can never see a partial payload.
    if (url.searchParams.get("infoOnly") === "1" && !url.searchParams.has("includeState")) {
      return NextResponse.json(
        { sessionId: id, filePath, info, sessionMeta },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    let agentState: { running: boolean; state?: unknown } | undefined;
    if (url.searchParams.has("includeState")) {
      const rpc = getRpcSession(id);
      if (rpc?.isAlive()) {
        const state = await rpc.send({ type: "get_state" });
        agentState = { running: rpc.isBusy(), state };
      } else {
        agentState = { running: false, state: {} };
      }
    }

    // Use safe JSON serialization to handle deeply nested trees (>2000 levels)
    const body = {
      sessionId: id,
      filePath,
      info,
      tree,
      treeProjected: !wantsFullTree,
      leafId,
      context: pageContext,
      totalMessages,
      hasMore,
      sessionMeta,
      ...(agentState !== undefined ? { agentState } : {}),
    };
    try {
      return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
    } catch {
      // Fall back to iterative serializer for very deep trees
      const json = tryStringify(body);
      return new Response(json, {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]" });
  }
}

// PATCH /api/sessions/[id]  body: { name: string }
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const { name } = await req.json() as { name?: string };
    if (typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    const sm = SessionManager.open(filePath);
    const sessionCwd = sm.getCwd();
    sm.appendSessionInfo(name.trim());
    invalidateCachedSessionContext(id);
    if (sessionCwd) bumpSessionIndex(sessionCwd);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PATCH /api/sessions/[id]" });
  }
}

// DELETE /api/sessions/[id]
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Read header before deleting to get parentSession path
    const firstLine = readFileSync(filePath, "utf8").split("\n")[0];
    let parentSessionPath: string | undefined;
    let sessionCwd: string | undefined;
    try {
      const header = JSON.parse(firstLine) as { type?: string; parentSession?: string; cwd?: string };
      if (header.type === "session") {
        parentSessionPath = header.parentSession;
        sessionCwd = header.cwd;
      }
    } catch { /* ignore */ }

    // Re-attach all direct children to this session's parent
    const dir = filePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl") && join(dir, f) !== filePath);
      for (const file of files) {
        const childPath = join(dir, file);
        try {
          const content = readFileSync(childPath, "utf8");
          const lines = content.split("\n");
          const header = JSON.parse(lines[0]) as { type?: string; parentSession?: string };
          if (header.type === "session" && header.parentSession === filePath) {
            header.parentSession = parentSessionPath;
            lines[0] = JSON.stringify(header);
            writeFileSync(childPath, lines.join("\n"));
          }
        } catch { /* skip malformed */ }
      }
    } catch { /* skip if dir unreadable */ }

    getRpcSession(id)?.destroy();
    unlinkSync(filePath);
    invalidateSessionPathCache(id);
    invalidateProjection(filePath);
    await removeSessionMeta(id, sessionCwd ? { cwd: sessionCwd } : {});
    invalidateCachedSessionContext(id);
    if (sessionCwd) {
      bumpSessionIndex(sessionCwd);
      bumpProjectIndex();
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "DELETE /api/sessions/[id]" });
  }
}
