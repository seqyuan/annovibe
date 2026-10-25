import { NextRequest, NextResponse } from "next/server";
import { statSync } from "fs";
import { isAbsolute } from "path";
import { getProjectTrustStatus, trustProject } from "@/lib/project-trust";
import { destroyIdleRpcSessionsForCwd } from "@/lib/rpc-manager";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

function normalizeCwd(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !isAbsolute(trimmed)) return null;
  try {
    if (!statSync(trimmed).isDirectory()) return null;
  } catch {
    return null;
  }
  return trimmed;
}

// GET /api/project-trust?cwd=/abs/path
export async function GET(request: NextRequest) {
  const cwd = normalizeCwd(request.nextUrl.searchParams.get("cwd"));
  if (!cwd) {
    return NextResponse.json({ error: "A valid absolute cwd is required" }, { status: 400 });
  }
  return NextResponse.json(getProjectTrustStatus(cwd));
}

// POST /api/project-trust  body: { cwd }
export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { cwd?: unknown };
    const cwd = normalizeCwd(typeof body.cwd === "string" ? body.cwd : null);
    if (!cwd) {
      return NextResponse.json({ error: "A valid absolute cwd is required" }, { status: 400 });
    }

    const status = trustProject(cwd);
    // Dropping idle wrappers makes the next request load the now-trusted
    // project resources. Busy wrappers keep running and pick it up next start.
    const { destroyed, busy } = destroyIdleRpcSessionsForCwd(cwd);
    return NextResponse.json({ ...status, destroyed, busy });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/project-trust" });
  }
}
