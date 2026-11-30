import { NextResponse } from "next/server";
import { checkSkillUpdates } from "@/lib/skill-updates";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import type { SkillInstallScope } from "@/lib/skill-lock";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

// POST /api/skills/check  body: { cwd, package?, scope? }
// Explicit user action — never called from GET /api/skills.
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      cwd?: unknown;
      package?: unknown;
      scope?: unknown;
    };
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });

    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const pkg = typeof body.package === "string" && body.package ? body.package : undefined;
    const scope = body.scope === "global" || body.scope === "project"
      ? (body.scope as SkillInstallScope)
      : undefined;
    if ((pkg && !scope) || (!pkg && scope)) {
      return NextResponse.json(
        { error: "package and scope must be provided together" },
        { status: 400 },
      );
    }

    const { skills } = await loadSkillsWithInstallInfo(cwd);
    const installs = skills
      .map((skill) => skill.install)
      .filter((install): install is NonNullable<typeof install> => Boolean(install))
      .filter((install) => !pkg || (install.package === pkg && install.scope === scope));

    if (pkg && installs.length === 0) {
      return NextResponse.json({ error: "Installed skill not found" }, { status: 404 });
    }

    const updates = await checkSkillUpdates(installs, {
      githubToken: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
    });
    return NextResponse.json({ updates }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // 5xx 经 `apiErrorResponse`（真实消息只进服务端日志）：这条路由以前直回
    // `errorDetail(error)`，与 AGENTS.md 的“Never return String(error)”相反。
    return apiErrorResponse(error, { context: "POST /api/skills/check" });
  }
}
