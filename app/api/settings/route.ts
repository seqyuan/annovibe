import { NextResponse } from "next/server";
import { readAnnoVibeSettings, writeAnnoVibeSettings } from "@/lib/annovibe-settings";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ settings: readAnnoVibeSettings() });
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as { settings?: { generativeUI?: unknown; plotIdleTimeoutMs?: unknown; saveFormat?: unknown; saveDpi?: unknown; saveWidth?: unknown; saveHeight?: unknown; forkEnabled?: unknown; forkSuggestTokens?: unknown; forkAutoTokens?: unknown; forkMinMessages?: unknown } };
    const settings = body.settings;
    if (!settings || typeof settings !== "object") {
      return NextResponse.json({ error: "Invalid settings data" }, { status: 400 });
    }
    const next = writeAnnoVibeSettings({
      ...(typeof settings.generativeUI === "boolean" ? { generativeUI: settings.generativeUI } : {}),
      ...(typeof settings.plotIdleTimeoutMs === "number" ? { plotIdleTimeoutMs: settings.plotIdleTimeoutMs } : {}),
      ...(typeof settings.saveFormat === "string" ? { saveFormat: settings.saveFormat as "png" | "pdf" | "svg" } : {}),
      ...(typeof settings.saveDpi === "number" ? { saveDpi: settings.saveDpi } : {}),
      ...(typeof settings.saveWidth === "number" ? { saveWidth: settings.saveWidth } : {}),
      ...(typeof settings.saveHeight === "number" ? { saveHeight: settings.saveHeight } : {}),
      ...(typeof settings.forkEnabled === "boolean" ? { forkEnabled: settings.forkEnabled } : {}),
      ...(typeof settings.forkSuggestTokens === "number" ? { forkSuggestTokens: settings.forkSuggestTokens } : {}),
      ...(typeof settings.forkAutoTokens === "number" ? { forkAutoTokens: settings.forkAutoTokens } : {}),
      ...(typeof settings.forkMinMessages === "number" ? { forkMinMessages: settings.forkMinMessages } : {}),
    });
    return NextResponse.json({ success: true, settings: next });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/settings" });
  }
}
