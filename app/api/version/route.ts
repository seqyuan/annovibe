import { NextResponse } from "next/server";
import { APP_PACKAGE_NAME, APP_UPDATE_COMMAND } from "@/lib/brand";

export const dynamic = "force-dynamic";

const CURRENT_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";

interface VersionStatus {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updateCommand: string;
}

async function fetchLatestVersion(): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(APP_PACKAGE_NAME)}/latest`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json() as { version?: unknown };
    return typeof data.version === "string" ? data.version : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function GET() {
  const latest = await fetchLatestVersion();
  const payload: VersionStatus = {
    current: CURRENT_VERSION,
    latest,
    updateAvailable: Boolean(latest && latest !== CURRENT_VERSION),
    updateCommand: APP_UPDATE_COMMAND,
  };
  return NextResponse.json(payload);
}
