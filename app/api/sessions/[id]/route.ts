import { NextResponse } from "next/server";
import { tryStringify } from "@/lib/safe-json";
import { readdirSync, readFileSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  resolveSessionPath,
  invalidateSessionPathCache,
  buildSessionContext,
  buildTree,
  getCachedSessionContext,
  setCachedSessionContext,
  invalidateCachedSessionContext,
  hasDeferredBlocks,
  rememberExactMessageCount,
} from "@/lib/session-reader";
import { classifySessionRead } from "@/lib/session-load-url";
import { resolveSessionTailPage, selectFullReadLeaf, shouldUseFullContextCache, sliceAlignedPage } from "@/lib/session-tail";
import { normalizeToolCalls } from "@/lib/normalize";
import { applyContextDeferral, deferralCompatible } from "@/lib/context-deferral";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSessionMeta, removeSessionMeta } from "@/lib/session-meta-store";
import { bumpSessionIndex, bumpProjectIndex } from "@/lib/session-index-watch";
import { invalidateProjection } from "@/lib/session-projection-cache";
import {
  parseSessionHeaderLine,
  readSessionHeaderLine,
  reparentSessionContent,
  sameSessionPath,
  sessionIdFromFilePath,
} from "@/lib/session-reparent";
import { writeFileAtomicSync } from "@/lib/atomic-file";
import { getSessionNameFromEntries } from "@/lib/session-name";
import { readSessionUsage, sumSessionUsage, usageTotalsNonZero, type SessionUsageSummary } from "@/lib/session-usage";
import { projectTreeForResponse } from "@/lib/project-tree";
import { apiErrorResponse } from "@/lib/api-error";
import type { AssistantMessage, SessionEntry, SessionTreeNode } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Extract a UUID-looking session id from an absolute session file path. */
function sessionIdFromPath(filePath: string): string | undefined {
  const base = filePath.split("/").pop() ?? "";
  const match = base.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match?.[0];
}

function jsonBody(body: unknown): Response {
  try {
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(tryStringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
}

function directoryExists(cwd: string): boolean {
  if (!cwd) return false;
  try { return statSync(cwd).isDirectory(); } catch { return false; }
}

function modifiedIso(filePath: string, fallback?: string): string {
  try { return statSync(filePath).mtime.toISOString(); } catch { return fallback ?? new Date().toISOString(); }
}

/** 会话用量上线形状：total 四元组 + 可选摘要小计（零则 null，老客户端忽略）。 */
function sessionUsageWire(summary: SessionUsageSummary) {
  return {
    ...summary.total,
    summary: usageTotalsNonZero(summary.summary) ? summary.summary : null,
  };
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
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    // `Number("abc")` is NaN, which used to fall through as an unbounded full
    // read (or an empty page). Reject a present-but-invalid value instead.
    let limit = 0;
    if (limitParam !== null) {
      const parsed = Number.parseInt(limitParam, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return NextResponse.json({ error: "Invalid limit or offset" }, { status: 400 });
      }
      limit = Math.max(1, Math.min(200, parsed));
    }
    let offset = 0;
    if (offsetParam !== null) {
      const parsed = Number.parseInt(offsetParam, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return NextResponse.json({ error: "Invalid limit or offset" }, { status: 400 });
      }
      offset = parsed;
    }
    const kind = classifySessionRead({
      infoOnly: url.searchParams.get("infoOnly") === "1",
      includeState: url.searchParams.has("includeState"),
      treeViewFull: wantsFullTree,
      limit,
    });
    const mapMessage = (message: { role?: string; content?: unknown }) => (
      applyContextDeferral(
        normalizeToolCalls(message as AssistantMessage),
        { deferThinking, deferToolResultImages },
      ) as typeof message
    );

    let currentMtime = 0;
    try { currentMtime = statSync(filePath).mtimeMs; } catch { /* stat failed */ }

    if (kind === "info" || kind === "tail") {
      const requestedLeafId = url.searchParams.get("leafId");
      const cachedForTail = getCachedSessionContext(id, currentMtime);
      // Deferred payloads cannot be restored — reuse only when every deferred
      // kind already in the cache is also requested (thinking vs media are
      // independent). A full cache is always fine; mapMessage can still defer.
      const cacheCompatible = !!cachedForTail
        && deferralCompatible(cachedForTail.context.messages, {
          deferThinking,
          deferToolResultImages,
        });
      const useFullCache = !!cachedForTail
        && cacheCompatible
        && shouldUseFullContextCache(cachedForTail.leafId, requestedLeafId);
      const page = await resolveSessionTailPage({
        filePath,
        cachedFull: useFullCache && cachedForTail ? {
          messages: cachedForTail.context.messages,
          entryIds: cachedForTail.context.entryIds ?? [],
          thinkingLevel: cachedForTail.context.thinkingLevel,
          model: cachedForTail.context.model,
          compactions: cachedForTail.context.compactions,
        } : null,
        cachedLeafId: cachedForTail?.leafId ?? null,
        leafId: requestedLeafId,
        offset: kind === "info" ? 0 : offset,
        limit: kind === "info" ? 1 : limit,
        mapMessage,
      });
      // resolveSessionTailPage always returns cacheWrite: "none" (typed).
      if (page.source !== "fallback") {
        const exactEntries = page.skeletons.length > 0
          ? page.skeletons
          : (page.source === "full-cache" && cachedForTail ? cachedForTail.entries : null);
        if (exactEntries) {
          let count = 0;
          for (const entry of exactEntries) if (entry.type === "message") count += 1;
          rememberExactMessageCount(filePath, count);
        }
        const sessionMeta = getSessionMeta(id);
        const header = page.source === "full-cache"
          ? cachedForTail?.header
          : page.header;
        const cwd = header?.cwd ?? "";
        const parentPath = (header as { parentSession?: string } | null | undefined)?.parentSession;
        const info = header ? {
          path: filePath,
          id: header?.id,
          cwd,
          cwdExists: directoryExists(cwd),
          name: page.source === "full-cache" && cachedForTail
            ? getSessionNameFromEntries(cachedForTail.entries as SessionEntry[])
            : page.name,
          created: header?.timestamp,
          modified: modifiedIso(filePath, header?.timestamp),
          messageCount: page.totalMessages,
          firstMessage: page.firstMessage || "(no messages)",
          parentSessionId: parentPath ? sessionIdFromPath(parentPath) : undefined,
          sessionKind: sessionMeta?.sessionKind,
          createdBy: sessionMeta?.createdBy,
          sessionMeta,
        } : null;
        if (kind === "info") {
          return jsonBody({ sessionId: id, filePath, info, sessionMeta });
        }

        let rawTree: SessionTreeNode[];
        if (page.source === "full-cache" && cachedForTail) {
          rawTree = cachedForTail.tree;
        } else {
          rawTree = buildTree(page.treeEntries as SessionEntry[]);
        }
        let tree = rawTree;
        try {
          tree = projectTreeForResponse(rawTree);
        } catch (error) {
          console.warn("[sessions/[id]] tree projection failed; serving raw tree", error);
          tree = rawTree;
        }
        const leafId = page.source === "full-cache" && cachedForTail ? cachedForTail.leafId : page.leafId;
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
        return jsonBody({
          sessionId: id,
          filePath,
          info,
          tree,
          treeProjected: true,
          leafId,
          context: {
            messages: page.messages,
            entryIds: page.entryIds,
            thinkingLevel: page.thinkingLevel,
            model: page.model,
            ...(page.compactions ? { compactions: page.compactions } : {}),
          },
          totalMessages: page.totalMessages,
          hasMore: page.hasMore,
          sessionMeta,
          sessionUsage: sessionUsageWire(readSessionUsage(filePath)),
          ...(agentState !== undefined ? { agentState } : {}),
        });
      }
    }

    // Full / raw-tree / tail-fallback: today's SessionManager.open path.
    const cached = getCachedSessionContext(id, currentMtime);

    const sm = cached ? null : SessionManager.open(filePath);
    const entries = (cached ? cached.entries : sm!.getEntries()) as ReturnType<ReturnType<typeof SessionManager.open>["getEntries"]>;
    {
      let count = 0;
      for (const entry of entries) {
        if ((entry as { type?: string }).type === "message") count += 1;
      }
      rememberExactMessageCount(filePath, count);
    }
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
    const fileLeafId = cached ? cached.leafId : sm!.getLeafId();
    const selectedLeaf = selectFullReadLeaf({
      fileLeafId,
      requestedLeafId: url.searchParams.get("leafId"),
      knownIds: (entries as { id: string }[]).map((entry) => entry.id),
    });
    const leafId = selectedLeaf.leafId;
    const header = (cached
      ? (cached.header ?? SessionManager.open(filePath).getHeader())
      : sm!.getHeader()) as unknown as
      { id?: string; cwd?: string; timestamp?: string } | undefined;

    // Deferred payloads cannot be restored. Reuse when the cache's deferred
    // kinds are a subset of what this request asked for (including a full
    // cache for a deferred request — buildSessionContext re-applies deferral).
    let context: ReturnType<typeof buildSessionContext>;
    if (
      cached
      && selectedLeaf.writeContextCache
      && deferralCompatible(cached.context.messages, { deferThinking, deferToolResultImages })
      && (!wantsDeferredContext || hasDeferredBlocks(cached.context))
    ) {
      context = cached.context;
    } else {
      context = buildSessionContext(entries as never, leafId, {
        deferThinking,
        deferToolResultImages,
      });
      if (selectedLeaf.writeContextCache) {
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
    }

    // raw-tree and a tail fallback both parsed the whole file. They still use
    // the same turn-aligned window as a successful tail read. A full read
    // (limit <= 0) stays unpaged.
    const totalMessages = context.messages.length;
    let pageContext = context;
    let hasMore = false;
    if (limit > 0) {
      const aligned = sliceAlignedPage(context.messages.map((message) => message.role), offset, limit);
      pageContext = {
        ...context,
        messages: context.messages.slice(aligned.start, aligned.end),
        entryIds: (context.entryIds ?? []).slice(aligned.start, aligned.end),
      };
      hasMore = aligned.hasMore;
    }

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
      sessionUsage: sessionUsageWire(sumSessionUsage(entries as unknown as SessionEntry[])),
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
    // 有活 wrapper 时**必须**经它改名：wrapper 自己持有一份内存里的 leafId / fileEntries，
    // 这里再 `SessionManager.open()` 就是第二个写者对同一个文件 append —— 两边各自按
    // 自己那份（已经过时的）叶子写 parentId，文件里出现两条 parentId 相同的条目
    // （实测「分叉点: 1」）。后果不是难看，是**丢对话**：会话树里多出一个假分支，
    // wrapper 之后写的消息挂在旧叶子上，导航到 session_info 那个分支就看不到后续回复。
    const existing = getRpcSession(id);
    if (existing?.isAlive()) {
      // `set_session_name` 内部已经 `invalidateCachedSessionContext` +
      // `bumpSessionIndex`，这里再补一次就是双 bump（侧栏多刷一次列表）。
      await existing.send({ type: "set_session_name", name: name.trim() });
      return NextResponse.json({ ok: true });
    }
    // 没有活 wrapper 时裸路径是安全的：文件此时没有第二个写者，也就没有竞态。
    // 为了改名去 `startRpcSession()` 要付一整个 AgentSession 的代价（模型目录、
    // 扩展、技能、trust 全量加载），只为追加一行 100B 的 session_info，不值得。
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

    // pi keeps appending to the file while a turn runs; deleting it under a live
    // run recreates a headerless zombie file. Refuse before any mutation —
    // including the parent-reparenting loop below.
    const wrapper = getRpcSession(id);
    if (wrapper?.isBusy()) {
      return NextResponse.json(
        { error: "Session is running. Stop the run before deleting.", code: "SESSION_BUSY" },
        { status: 409 },
      );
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

    // Re-attach all direct children to this session's parent.
    //
    // Three rules, in order of how much they cost to get wrong:
    //  1. inspect cheaply — read a bounded head (first line) per sibling and load
    //     the full file only for the few that really need a rewrite;
    //  2. never write under a live run — a busy child is still appending, and a
    //     rewrite would either lose those bytes or fight the writer;
    //  3. write atomically — `writeFileSync` truncated first, so a crash mid-write
    //     left a truncated session file (sidebar shows it as orphaned).
    const dir = filePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl") && join(dir, f) !== filePath);
      for (const file of files) {
        const childPath = join(dir, file);
        const headerLine = readSessionHeaderLine(childPath);
        if (!headerLine) continue; // unreadable / half-written: never guess
        const childHeader = parseSessionHeaderLine(headerLine);
        if (!childHeader || childHeader.type !== "session") continue;
        if (!sameSessionPath(childHeader.parentSession, filePath)) continue;

        const childId = sessionIdFromFilePath(childPath);
        if (childId && getRpcSession(childId)?.isBusy()) continue;

        const content = readFileSync(childPath, "utf8");
        const next = reparentSessionContent(content, filePath, parentSessionPath);
        if (next === null) continue;
        writeFileAtomicSync(childPath, next);
      }
    } catch { /* skip if dir unreadable */ }

    wrapper?.destroy();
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
