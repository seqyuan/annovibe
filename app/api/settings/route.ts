import { NextResponse } from "next/server";
import { readAnnoVibeSettings, writeAnnoVibeSettings } from "@/lib/annovibe-settings";
import { apiErrorResponse } from "@/lib/api-error";
import { DANGLING_LINK_MESSAGE, isDanglingLinkWriteError } from "@/lib/atomic-file";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ settings: readAnnoVibeSettings() });
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as { settings?: { plotIdleTimeoutMs?: unknown; forkEnabled?: unknown; forkSuggestEnabled?: unknown; forkSuggestTokens?: unknown; forkAutoTokens?: unknown; forkMinMessages?: unknown } };
    const settings = body.settings;
    if (!settings || typeof settings !== "object") {
      return NextResponse.json({ error: "Invalid settings data" }, { status: 400 });
    }
    const next = writeAnnoVibeSettings({
      ...(typeof settings.plotIdleTimeoutMs === "number" ? { plotIdleTimeoutMs: settings.plotIdleTimeoutMs } : {}),
      ...(typeof settings.forkEnabled === "boolean" ? { forkEnabled: settings.forkEnabled } : {}),
      ...(typeof settings.forkSuggestEnabled === "boolean" ? { forkSuggestEnabled: settings.forkSuggestEnabled } : {}),
      ...(typeof settings.forkSuggestTokens === "number" ? { forkSuggestTokens: settings.forkSuggestTokens } : {}),
      ...(typeof settings.forkAutoTokens === "number" ? { forkAutoTokens: settings.forkAutoTokens } : {}),
      ...(typeof settings.forkMinMessages === "number" ? { forkMinMessages: settings.forkMinMessages } : {}),
    });
    return NextResponse.json({ success: true, settings: next });
  } catch (error) {
    // `annovibe-settings.json` 如果是失效符号链接：用户能修，给 409 + 可操作文案。
    if (isDanglingLinkWriteError(error)) {
      return NextResponse.json({ error: DANGLING_LINK_MESSAGE, code: "DANGLING_LINK" }, { status: 409 });
    }
    return apiErrorResponse(error, { context: "PUT /api/settings" });
  }
}
