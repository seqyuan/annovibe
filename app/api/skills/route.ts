import { NextResponse } from "next/server";
import { readFileSync } from "fs";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import { isLoadedSkillPath } from "@/lib/skills-path-guard";
import { apiErrorResponse } from "@/lib/api-error";
import { FRONTMATTER_TOGGLE_MESSAGE, toggleFrontmatterBoolean } from "@/lib/skill-frontmatter-toggle";
import { DANGLING_LINK_MESSAGE, isDanglingLinkWriteError, writeFileAtomicResolvingLinksSync } from "@/lib/atomic-file";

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

    // 授权先于存在性探测（同 `/api/file-tree/rename|delete`）：`isLoadedSkillPath()`
    // 自己会把不存在的路径判成“不在加载集合里” → 403，所以这里不再先回 404。
    // 否则「根外 + 不存在」= 404、“根外 + 存在”= 403，两个状态码拼起来就是一个存在性探测器。
    const { skills } = await loadSkillsWithInstallInfo(cwd);
    if (!isLoadedSkillPath(filePath, skills)) {
      return NextResponse.json(
        { error: "filePath is not a skill loaded for this project" },
        { status: 403 },
      );
    }

    const content = readFileSync(filePath, "utf8");
    // 逐行的“手术式”编辑在 `lib/skill-frontmatter-toggle.ts`（纯函数，含 BOM / CRLF /
    // 行尾注释 / 重复 key / 跨行值 / 混合换行）。这里只负责：定位不到或形状不安全就**拒绝**（409），
    // 不猜、不重写整个文件。失败原因各自一句（闭集，见 FRONTMATTER_TOGGLE_MESSAGE）。
    const toggled = toggleFrontmatterBoolean(content, "disable-model-invocation", disableModelInvocation === true);
    if (!toggled.ok) {
      return NextResponse.json(
        { error: FRONTMATTER_TOGGLE_MESSAGE[toggled.reason], code: toggled.reason },
        { status: 409 },
      );
    }
    if (toggled.changed) {
      // 原子替换 + 写穿符号链接（共享 skills 仓的人常把 SKILL.md 做成链接）。
      try {
        writeFileAtomicResolvingLinksSync(filePath, toggled.content);
      } catch (error) {
        // “链接坏了”是用户能修的状态：409 + 可操作文案，不要压成 500。
        if (isDanglingLinkWriteError(error)) {
          return NextResponse.json({ error: DANGLING_LINK_MESSAGE, code: "DANGLING_LINK" }, { status: 409 });
        }
        throw error;
      }
    }
    return NextResponse.json({ success: true, changed: toggled.changed });
  } catch (e) {
    return apiErrorResponse(e, { context: "PATCH /api/skills" });
  }
}
