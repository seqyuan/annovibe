import { NextResponse } from "next/server";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import { isLoadedSkillPath } from "@/lib/skills-path-guard";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

// GET /api/skills?cwd=<path>
// Uses DefaultResourceLoader (same logic as AgentSession startup) so settings.json
// skill paths, package skills, and .agents/skills directories are all included.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cwd = searchParams.get("cwd");
  if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });

  try {
    const { skills, diagnostics } = await loadSkillsWithInstallInfo(cwd);
    return NextResponse.json({ skills, diagnostics });
  } catch (e) {
    return apiErrorResponse(e, { context: "GET /api/skills" });
  }
}

// PATCH /api/skills — toggle disable-model-invocation on a SKILL.md file
//
// The write target must be a skill the server's own loader returned for `cwd`
// (see lib/skills-path-guard.ts). Without that check this route was an
// arbitrary-file write: it only verified that the path exists.
export async function PATCH(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; filePath?: string; disableModelInvocation?: boolean };
    const { filePath, disableModelInvocation } = body;
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });
    if (typeof filePath !== "string" || !filePath.trim()) {
      return NextResponse.json({ error: "filePath required" }, { status: 400 });
    }
    if (!existsSync(filePath)) return NextResponse.json({ error: "file not found" }, { status: 404 });

    const { skills } = await loadSkillsWithInstallInfo(cwd);
    if (!isLoadedSkillPath(filePath, skills)) {
      return NextResponse.json(
        { error: "filePath is not a skill loaded for this project" },
        { status: 403 },
      );
    }

    const content = readFileSync(filePath, "utf8");
    const key = "disable-model-invocation";

    // Use parseFrontmatter to check current value, then do a surgical line edit
    // to preserve the original YAML formatting of all other fields.
    const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
    const alreadySet = Boolean(frontmatter[key]);

    let updated = content;
    if (disableModelInvocation && !alreadySet) {
      // Add key after the opening --- line
      updated = content.replace(/^---\r?\n/, `---\n${key}: true\n`);
      // If no frontmatter exists, create one
      if (updated === content) updated = `---\n${key}: true\n---\n${content}`;
    } else if (!disableModelInvocation && alreadySet) {
      // Remove the key line entirely
      updated = content.replace(new RegExp(`^${key}\\s*:.*\\r?\\n`, "m"), "");
    }

    writeFileSync(filePath, updated, "utf8");
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiErrorResponse(e, { context: "PATCH /api/skills" });
  }
}
