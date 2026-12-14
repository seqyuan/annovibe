import { NextRequest, NextResponse } from "next/server";
import { getProviders, getModels } from "@earendil-works/pi-ai/compat";
import { buildCatalogIdFallback, type CatalogFallbackEntry } from "@/lib/catalog-model-fallback";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * 向导步骤 ② 的目录默认值：按 model id 返回 reasoning / thinkingLevelMap /
 * contextWindow / maxTokens / input（`lib/catalog-model-fallback.ts` 的归属解析）。
 *
 * 与 `/api/models` 的修复路径分工：那边只修 reasoning/map（不碰用户可能有意调小的窗口）；
 * 这里服务**新建**自定义模型的预填 —— 没有用户旧值可覆盖，limits 一并给出是安全的。
 *
 * 只读 SDK 内置目录：不读 models.json、不读凭据、不触网。响应里没有任何秘密或路径。
 * `session` 类由 `classifyApiPath()` 的 fail-closed 默认保证（lib/api-auth.test.mjs 钉住）。
 */

const MAX_IDS = 50;
const MAX_ID_LENGTH = 200;

export async function GET(req: NextRequest) {
  try {
    const raw = req.nextUrl.searchParams.get("ids") ?? "";
    const ids = raw.split(",").map((id) => id.trim()).filter(Boolean);
    if (ids.length === 0) {
      return NextResponse.json({ error: "ids 参数不能为空" }, { status: 400 });
    }
    if (ids.length > MAX_IDS || ids.some((id) => id.length > MAX_ID_LENGTH)) {
      return NextResponse.json({ error: `ids 最多 ${MAX_IDS} 个，每个不超过 ${MAX_ID_LENGTH} 字符` }, { status: 400 });
    }

    const entries: CatalogFallbackEntry[] = [];
    for (const provider of getProviders()) {
      for (const model of getModels(provider)) {
        entries.push({
          provider,
          id: model.id,
          reasoning: model.reasoning,
          ...(model.thinkingLevelMap ? { thinkingLevelMap: { ...model.thinkingLevelMap } } : {}),
          ...(typeof model.contextWindow === "number" ? { contextWindow: model.contextWindow } : {}),
          ...(typeof model.maxTokens === "number" ? { maxTokens: model.maxTokens } : {}),
          ...(Array.isArray(model.input) ? { input: [...model.input] } : {}),
        });
      }
    }
    const fallback = buildCatalogIdFallback(entries);
    const defaults: Record<string, unknown> = {};
    for (const id of new Set(ids)) {
      const meta = fallback.get(id);
      if (meta) defaults[id] = meta;
    }
    return NextResponse.json({ defaults });
  } catch (error) {
    return apiErrorResponse(error, { context: "models-config/catalog-defaults" });
  }
}