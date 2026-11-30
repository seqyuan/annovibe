import { NextResponse } from "next/server";
import { runNpx } from "@/lib/npx";
import { buildSkillUpdateArgs } from "@/lib/skill-updates";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import type { SkillInstallScope } from "@/lib/skill-lock";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const UPDATE_TIMEOUT_MS = 5 * 60 * 1000;
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;

function cleanOutput(raw: string): string {
  return raw.replace(ANSI_RE, "").replace(/\r/g, "\n").trim();
}

function isSuccessfulInstall(output: string): boolean {
  return /Installation complete|Installed \d+ skill/i.test(output);
}

function tailOutput(output: string, lines = 20): string {
  return output.split("\n").filter(Boolean).slice(-lines).join("\n");
}

// POST /api/skills/update  body: { cwd, package, scope }
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      cwd?: unknown;
      package?: unknown;
      scope?: unknown;
    };
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    const pkg = typeof body.package === "string" ? body.package : "";
    const scope = body.scope === "global" || body.scope === "project"
      ? (body.scope as SkillInstallScope)
      : undefined;
    if (!cwd || !pkg || !scope) {
      return NextResponse.json(
        { error: "cwd, package, and scope are required" },
        { status: 400 },
      );
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const { skills } = await loadSkillsWithInstallInfo(cwd);
    const skill = skills.find(
      (item) => item.install?.package === pkg && item.install.scope === scope,
    );
    if (!skill?.install) {
      return NextResponse.json({ error: "Installed skill not found" }, { status: 404 });
    }
    if (!skill.install.canCheckForUpdates) {
      return NextResponse.json(
        { error: "This skill cannot be updated automatically" },
        { status: 400 },
      );
    }

    const args = buildSkillUpdateArgs(skill.install);
    console.log(`[skills/update] running: npx ${args.join(" ")}`);

    let stdout = "";
    let stderr = "";
    try {
      const result = await runNpx(args, {
        timeout: UPDATE_TIMEOUT_MS,
        cwd: scope === "project" ? cwd : undefined,
        env: { ...process.env, FORCE_COLOR: "0" },
      });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (error: unknown) {
      const detail = error as { stdout?: string; stderr?: string; message?: string; killed?: boolean; signal?: string };
      const failed = cleanOutput(`${detail.stdout ?? ""}${detail.stderr ?? ""}`);
      const timedOut = detail.killed || detail.signal === "SIGTERM" || /timed out|timeout/i.test(detail.message ?? "");
      // npm 的 stdout/stderr 是用户必须看见的域答案（AGENTS.md 允许 `expose` 的那一类），
      // 但 `error.message` 不是：execFile 的它长成 `Command failed: /usr/lib/…/npx-cli.js …`，
      // 里面是一条绝对路径。没有输出可展示时只回固定文案，真实原因进服务端日志。
      // 无条件留一行日志：`!failed` 里记不下“超时”这一类（execFile 超时也会带上已产生的输出，
      // 于是 failed 非空、日志就整条消失）。只记结构化字段，不记 `message`（它含绝对路径）。
      console.error(
        "[api] skills update failed:",
        { timedOut: Boolean(timedOut), hasOutput: Boolean(failed), signal: detail.signal ?? null },
      );
      return NextResponse.json(
        {
          error: timedOut
            ? `Skill update timed out after ${Math.round(UPDATE_TIMEOUT_MS / 60000)} minutes.\n${tailOutput(failed)}`
            : failed || "Skill update failed. See the server log for the underlying error.",
        },
        { status: 500 },
      );
    }

    const output = cleanOutput(`${stdout}${stderr}`);
    if (!isSuccessfulInstall(output)) {
      return NextResponse.json(
        { error: tailOutput(output) || "Skill update failed", output: tailOutput(output) },
        { status: 500 },
      );
    }

    const refreshed = await loadSkillsWithInstallInfo(cwd);
    const updatedSkill = refreshed.skills.find(
      (item) => item.install?.package === pkg && item.install.scope === scope,
    );
    return NextResponse.json({
      success: true,
      skill: updatedSkill,
      output: tailOutput(output),
    });
  } catch (error) {
    // 5xx 一律经 `apiErrorResponse`：真实消息进服务端日志，客户端拿稳定文案
    // （这条路由以前直回 `errorDetail(error)`，把绝对路径/模块名送给浏览器）。
    return apiErrorResponse(error, { context: "POST /api/skills/update" });
  }
}
