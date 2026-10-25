import { NextResponse } from "next/server";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { resolveSessionPath, buildShadowedGroups } from "@/lib/session-reader";
import { tryStringify } from "@/lib/safe-json";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

// GET /api/sessions/[id]/shadowed?leafId= — history folded away by compaction.
// Returns the original messages that buildSessionContext collapses into each
// compaction summary, so the UI can expand them on demand without inflating
// the main session load.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const url = new URL(req.url);
  const leafId = url.searchParams.get("leafId") ?? undefined;

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const sm = SessionManager.open(filePath);
    const groups = buildShadowedGroups(sm.getEntries() as never, leafId);

    try {
      return NextResponse.json({ groups });
    } catch {
      const json = tryStringify({ groups });
      return new Response(json, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]/shadowed" });
  }
}
