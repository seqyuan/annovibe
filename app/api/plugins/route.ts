import { NextRequest, NextResponse } from "next/server";
import {
  DefaultPackageManager,
  SettingsManager,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { destroyIdleRpcSessionsForCwd } from "@/lib/rpc-manager";
import { apiErrorResponse } from "@/lib/api-error";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { isProjectCwdAllowed } from "@/lib/file-access";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface ResourceCounts {
  extensions: number;
  skills: number;
  prompts: number;
  themes: number;
}

const EMPTY_COUNTS: ResourceCounts = { extensions: 0, skills: 0, prompts: 0, themes: 0 };

function getManager(cwd: string, projectTrusted: boolean) {
  const agentDir = getAgentDir();
  // The SDK defaults `projectTrusted` to true, which makes the project settings
  // merge (and its `assertProjectTrustedForScope` guard) a no-op. Pass the real
  // decision so an untrusted cwd never loads/merges its project settings.
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
  return new DefaultPackageManager({ cwd, agentDir, settingsManager });
}

function normalizeCwd(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed || process.cwd();
}

// GET /api/plugins?cwd=/abs/path — configured packages + resource counts.
export async function GET(request: NextRequest) {
  const cwd = normalizeCwd(request.nextUrl.searchParams.get("cwd"));
  try {
    const manager = getManager(cwd, getProjectTrustStatus(cwd).trusted);
    const configured = manager.listConfiguredPackages();

    const counts = new Map<string, ResourceCounts>();
    try {
      const resolved = await manager.resolve(async () => "skip");
      for (const kind of ["extensions", "skills", "prompts", "themes"] as const) {
        for (const resource of resolved[kind]) {
          const source = resource.metadata.source;
          if (!source) continue;
          const current = counts.get(source) ?? { ...EMPTY_COUNTS };
          current[kind] += 1;
          counts.set(source, current);
        }
      }
    } catch {
      // A broken configured package must not hide the rest of the list.
    }

    return NextResponse.json({
      cwd,
      packages: configured.map((pkg) => ({
        ...pkg,
        resources: counts.get(pkg.source) ?? EMPTY_COUNTS,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/plugins" });
  }
}

// POST /api/plugins  body: { action, source, cwd?, local? }
export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as {
      action?: unknown;
      source?: unknown;
      cwd?: unknown;
      local?: unknown;
    };
    const action = typeof body.action === "string" ? body.action : "";
    const source = typeof body.source === "string" ? body.source.trim() : "";
    const cwd = normalizeCwd(typeof body.cwd === "string" ? body.cwd : null);
    const local = body.local === true;

    if (!source) {
      return NextResponse.json({ error: "source is required" }, { status: 400 });
    }
    if (action !== "install" && action !== "remove" && action !== "update") {
      return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
    }

    // Project-local installs write into the project and load project packages
    // on the next session start, so both the trust decision and the file-access
    // boundary must be validated first.
    const trustStatus = getProjectTrustStatus(cwd);
    if (local) {
      if (!trustStatus.trusted) {
        return NextResponse.json(
          {
            error: "Project is not trusted. Trust the project before installing project-local packages.",
            code: "PROJECT_NOT_TRUSTED",
          },
          { status: 403 },
        );
      }
      if (!(await isProjectCwdAllowed(cwd))) {
        return NextResponse.json(
          { error: "Project directory is outside the allowed roots.", code: "PROJECT_ACCESS_DENIED" },
          { status: 403 },
        );
      }
    }

    const manager = getManager(cwd, trustStatus.trusted);
    if (action === "install") {
      await manager.installAndPersist(source, { local });
    } else if (action === "remove") {
      await manager.removeAndPersist(source, { local });
    } else {
      await manager.update(source);
    }

    // Extensions/skills/themes are loaded when a session starts. Drop idle
    // wrappers for the project so the next request sees the change.
    if (local) destroyIdleRpcSessionsForCwd(cwd);

    return NextResponse.json({ success: true, action, source, local });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/plugins" });
  }
}
