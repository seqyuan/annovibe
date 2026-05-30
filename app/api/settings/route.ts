import { NextResponse } from "next/server";
import { readPidexSettings, writePidexSettings } from "@/lib/pidex-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ settings: readPidexSettings() });
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as { settings?: { generativeUI?: unknown } };
    const settings = body.settings;
    if (!settings || typeof settings !== "object") {
      return NextResponse.json({ error: "Invalid settings data" }, { status: 400 });
    }
    const next = writePidexSettings({
      ...(typeof settings.generativeUI === "boolean" ? { generativeUI: settings.generativeUI } : {}),
    });
    return NextResponse.json({ success: true, settings: next });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
