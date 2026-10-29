import { NextResponse } from "next/server";
import { statSync } from "fs";
import {
  resolveSessionPath,
  buildSessionContext,
  getCachedSessionContext,
  getSessionEntries,
} from "@/lib/session-reader";
import type { SessionEntry } from "@/lib/types";
import { tryStringify } from "@/lib/safe-json";
import { apiErrorResponse } from "@/lib/api-error";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const url = new URL(req.url);
  const leafId = url.searchParams.get("leafId") ?? undefined;
  const deferThinking = url.searchParams.get("deferThinking") === "1";
  const deferToolResultImages = url.searchParams.get("deferMedia") === "1";

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Reuse the entries parsed for the initial session load — a branch switch
    // must not re-parse the whole JSONL. Only the entries are reused (the cached
    // context belongs to another leaf) and nothing is written back to the cache.
    let currentMtime = 0;
    try { currentMtime = statSync(filePath).mtimeMs; } catch { /* stat failed */ }
    const cached = getCachedSessionContext(id, currentMtime);
    const entries = (cached?.entries ?? getSessionEntries(filePath)) as unknown as SessionEntry[];
    const context = buildSessionContext(entries as never, leafId, {
      deferThinking,
      deferToolResultImages,
    });

    try {
      return NextResponse.json({ context });
    } catch {
      const json = tryStringify({ context });
      return new Response(json, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]/context" });
  }
}
