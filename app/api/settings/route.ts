import { NextResponse } from "next/server";
import { readAnnoVibeSettings, writeAnnoVibeSettings } from "@/lib/annovibe-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ settings: readAnnoVibeSettings() });
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as { settings?: { generativeUI?: unknown; plotIdleTimeoutMs?: unknown } };
    const settings = body.settings;
    if (!settings || typeof settings !== "object") {
      return NextResponse.json({ error: "Invalid settings data" }, { status: 400 });
    }
    const next = writeAnnoVibeSettings({
      ...(typeof settings.generativeUI === "boolean" ? { generativeUI: settings.generativeUI } : {}),
      ...(typeof settings.plotIdleTimeoutMs === "number" ? { plotIdleTimeoutMs: settings.plotIdleTimeoutMs } : {}),
    });
    return NextResponse.json({ success: true, settings: next });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
