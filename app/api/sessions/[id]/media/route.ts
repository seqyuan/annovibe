import { NextResponse } from "next/server";
import { statSync } from "fs";
import { getCachedSessionContext, getSessionEntries, resolveSessionPath } from "@/lib/session-reader";
import type { AgentMessage, SessionEntry } from "@/lib/types";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * On-demand payload for deferred session context blocks.
 *
 * `GET /api/sessions/[id]?deferThinking=1&deferMedia=1` strips thinking text
 * and inline tool-result images from the initial history payload. The UI asks
 * for one block here when the user expands thinking or scrolls an image into
 * view. Block indices match the persisted message content exactly.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind");
  const blockIndexParam = url.searchParams.get("blockIndex");
  const blockIndex = blockIndexParam === null ? Number.NaN : Number(blockIndexParam);

  if (kind !== "thinking" && kind !== "image") {
    return NextResponse.json({ error: "kind must be thinking or image" }, { status: 400 });
  }
  if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) {
    return NextResponse.json({ error: "A valid blockIndex is required" }, { status: 400 });
  }

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });

    // Reuse the entries parsed for the initial session load. Without this,
    // every lazy image/thinking fetch would re-parse the entire JSONL.
    let currentMtime = 0;
    try { currentMtime = statSync(filePath).mtimeMs; } catch { /* stat failed */ }
    const cached = getCachedSessionContext(id, currentMtime);
    // SessionManager-backed parsing preserves pi's malformed-line tolerance.
    const entries = (cached?.entries ?? getSessionEntries(filePath)) as unknown as SessionEntry[];

    if (kind === "thinking") {
      const entryId = url.searchParams.get("entryId") ?? "";
      const entry = entries.find((candidate) => candidate.id === entryId);
      if (!entry || entry.type !== "message" || entry.message.role !== "assistant") {
        return NextResponse.json({ error: "Assistant message not found" }, { status: 404 });
      }
      const block = entry.message.content[blockIndex];
      if (!block || block.type !== "thinking") {
        return NextResponse.json({ error: "Thinking block not found" }, { status: 404 });
      }
      return NextResponse.json(
        { thinking: block.thinking },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const toolCallId = url.searchParams.get("toolCallId") ?? "";
    const entryId = url.searchParams.get("entryId") ?? "";
    const entry = entryId
      ? entries.find((candidate) => candidate.id === entryId)
      : findToolResultEntry(entries, toolCallId);

    if (!entry || entry.type !== "message" || entry.message.role !== "toolResult") {
      return NextResponse.json({ error: "Tool result not found" }, { status: 404 });
    }
    const block = entry.message.content[blockIndex];
    if (!block || block.type !== "image") {
      return NextResponse.json({ error: "Image block not found" }, { status: 404 });
    }

    if (block.path) {
      return NextResponse.json({ path: block.path }, { headers: { "Cache-Control": "no-store" } });
    }
    if (block.source?.type === "url" && block.source.url) {
      return NextResponse.json({ url: block.source.url }, { headers: { "Cache-Control": "no-store" } });
    }

    const data = block.data ?? block.source?.data;
    if (!data) {
      return NextResponse.json({ error: "Image payload not found" }, { status: 404 });
    }
    return NextResponse.json(
      {
        data,
        mimeType: block.mimeType ?? block.source?.media_type ?? "image/png",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]/media" });
  }
}

function findToolResultEntry(entries: SessionEntry[], toolCallId: string): SessionEntry | undefined {
  if (!toolCallId) return undefined;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.type !== "message") continue;
    const message = entry.message as AgentMessage;
    if (message.role === "toolResult" && message.toolCallId === toolCallId) return entry;
  }
  return undefined;
}
