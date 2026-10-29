import { NextResponse } from "next/server";
import {
  getExternalApp,
  listExternalApps,
  serializeExternalApp,
  serializeExternalApps,
  startExternalApp,
  stopExternalApp,
  type ExternalAppType,
} from "@/lib/external-app-manager";
import { apiErrorResponse } from "@/lib/api-error";
import { assertProjectWriteAllowed, ProjectAccessDeniedError } from "@/lib/file-access";
import { ExternalAppInputError } from "@/lib/external-app-guard";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const appId = searchParams.get("appId");
  if (!appId) {
    return NextResponse.json({ apps: await serializeExternalApps(listExternalApps()) });
  }
  const app = getExternalApp(appId);
  if (!app) return NextResponse.json({ error: "App not found" }, { status: 404 });
  return NextResponse.json({ app: await serializeExternalApp(app) });
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      action?: string;
      appId?: unknown;
      appType?: unknown;
      filePath?: unknown;
      cwd?: unknown;
      sessionId?: unknown;
    };
    const action = body.action ?? "start";

    if (action === "start") {
      if (typeof body.filePath !== "string" || typeof body.cwd !== "string") {
        return NextResponse.json({ error: "filePath and cwd are required" }, { status: 400 });
      }
      await assertProjectWriteAllowed(body.cwd);
      const appType: ExternalAppType = body.appType === "h5adexp" ? "h5adexp" : "stexp";
      const origin = new URL(req.url).origin;
      const app = await startExternalApp({
        appType,
        filePath: body.filePath,
        cwd: body.cwd,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        origin,
      });
      return NextResponse.json({ app: await serializeExternalApp(app) });
    }

    if (action === "stop") {
      if (typeof body.appId !== "string") {
        return NextResponse.json({ error: "appId is required" }, { status: 400 });
      }
      const app = await stopExternalApp(body.appId);
      if (!app) return NextResponse.json({ error: "App not found" }, { status: 404 });
      return NextResponse.json({ app: await serializeExternalApp(app) });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    if (error instanceof ProjectAccessDeniedError) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    if (error instanceof ExternalAppInputError) {
      return apiErrorResponse(error, {
        context: "POST /api/apps",
        status: error.status,
        expose: true,
      });
    }
    return apiErrorResponse(error, { context: "POST /api/apps" });
  }
}
