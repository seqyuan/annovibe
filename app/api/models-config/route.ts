import { NextResponse } from "next/server";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { invalidateModelsCache } from "@/lib/models-cache";
import { apiErrorResponse } from "@/lib/api-error";
import { redactModelsConfigSecrets } from "@/lib/models-config-secrets";
import { modelsConfigRevision } from "@/lib/models-config-revision";
import type { ModelsJsonFeatures } from "@/lib/models-config-json";
import { MODELS_JSON_FAILURE_MESSAGE, readModelsJson, writeModelsConfigSync } from "@/lib/models-config-write";

export const dynamic = "force-dynamic";

/** 并发版本号走的 HTTP 头（不是 body 字段 —— 见 `docs/tech-debt.md` §15 的理由）。 */
const REVISION_HEADER = "X-Models-Config-Revision";

/**
 * 文件用了 pi 允许、但写回时会丢掉的写法（`//` 注释 / 尾逗号）时给 UI 的提示。
 *
 * 不说这句话的后果是静默改写：手写文件的人下次看到 diff 才发现注释没了。
 */
function jsoncNotice(features: ModelsJsonFeatures): string | null {
  const drops = [
    features.comments ? "// 注释" : null,
    features.trailingCommas ? "尾逗号" : null,
  ].filter((part): part is string => part !== null);
  if (drops.length === 0) return null;
  return `models.json 里有 ${drops.join(" 与 ")}（pi 允许这样写）：保存时会写回标准 JSON，这些会被去掉。`;
}

function getModelsPath(): string {
  return join(getAgentDir(), "models.json");
}

/**
 * 凭据写-only：响应里 provider 的 `apiKey` 一律脱敏成 `""`，另外用
 * `apiKeyConfigured: { [provider]: boolean }` 告诉 UI「磁盘上有 key」。
 * `headers`（provider / models[] / modelOverrides[] 三处）的值与 `apiKey` 同语义
 * —— SDK 原文 “Request headers. Values resolve like apiKey.” —— 同样全部换成 `""`
 * （键与数量保留），另给两个布尔表：`headersConfigured`（provider 或其任一 model 有值）
 * 与 `headersConfiguredProvider`（只算 provider 级，provider 详情页用这个）。
 * 字面量 / `$ENV_VAR` / `!shell-command` 都按同一标准处理：命令内容同样不回显（可能内嵌 token）。
 *
 * 读盘口径、失败分类、写盘管线都在 `lib/models-config-write.ts`（同步、可单测）；
 * 本路由只负责把结果映射成 HTTP。
 */
export async function GET() {
  const { data, raw, failure, features } = readModelsJson(getModelsPath());
  const { config, apiKeyConfigured, headersConfigured, headersConfiguredProvider } =
    redactModelsConfigSecrets(data);
  const notice = failure ? null : jsoncNotice(features);
  return NextResponse.json(
    {
      ...config,
      apiKeyConfigured,
      headersConfigured,
      headersConfiguredProvider,
      // 读不出来时 GET 仍然宽容（编辑器能打开、用户能手工修），但要给 UI 一个提示位。
      ...(failure ? { configError: MODELS_JSON_FAILURE_MESSAGE[failure] } : {}),
      // 注释 / 尾逗号会在这个编辑器保存时被去掉：提示而不是阻止（pi 能读它）。
      ...(notice ? { configNotice: notice } : {}),
    },
    // 并发版本号：放在快照**外面**（响应体形状保持不变，老客户端零影响）。
    { headers: { [REVISION_HEADER]: modelsConfigRevision(raw) } },
  );
}

export async function PUT(req: Request) {
  try {
    // 唯一挂起点。**它之后整段必须是同步的** —— 那是 revision 栅栏成立的前提：
    // 只有「读盘 → 比对 → 写盘」之间没有 `await`，两个并发 PUT 才不会各自读到同一份旧盘。
    // 管线本体在 `writeModelsConfigSync()`（同步函数），别把它的步骤搬回这里。
    const body: unknown = await req.json();
    const result = writeModelsConfigSync({
      path: getModelsPath(),
      body,
      expectedRevision: req.headers.get(REVISION_HEADER),
    });
    if (!result.ok) {
      // `expose`：这些文案必须到达用户（形状/字段错误、并发冲突、文件读不出来）。
      // 通用 500 文案会让人反复点 Save，而真正的出路在文案里。
      return apiErrorResponse(new Error(result.message), {
        context: "PUT /api/models-config",
        status: result.status,
        code: result.code,
        expose: true,
        extra: result.issues ? { fields: result.issues } : undefined,
      });
    }
    invalidateModelsCache();
    return NextResponse.json(
      { success: true },
      { headers: { [REVISION_HEADER]: result.revision } },
    );
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/models-config" });
  }
}
