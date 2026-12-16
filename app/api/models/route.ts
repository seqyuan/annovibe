import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  invalidateModelsCache,
  loadModelsWithCache,
  modelsCacheKey,
  withSafeModelLoadFailure,
  MODEL_CATALOG_EMPTY,
} from "@/lib/models-cache";
import { emptyModelsData, loadModels, resolveModelsCwd } from "@/lib/models-load";

export const dynamic = "force-dynamic";

/**
 * `?refresh=1` 穿透 60s 缓存（composer banner 上的「重试」按钮），**全清**所有
 * cwd 的条目；`?cwd=` 让设置解析走该项目的 settings.json（默认模型 / enabledModels /
 * 项目信任），缓存按 `agentDir + cwd` 分键。
 * 不带参数时行为完全不变（进程 cwd、单一缓存键）。
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const { cwd, error } = await resolveModelsCwd(url.searchParams.get("cwd"));
    if (error) return NextResponse.json({ error }, { status: 400 });
    if (url.searchParams.get("refresh") === "1") {
      invalidateModelsCache();
    }
    const agentDir = getAgentDir();
    const data = await loadModelsWithCache(modelsCacheKey(agentDir, cwd), () => loadModels(cwd));
    return Response.json(data);
  } catch (error) {
    // 外层 catch 实际上只可能被这些情况触发：`getAgentDir()` 抛错、
    // `resolveModelScope()` 抛错，或 `buildModelListFromCompat()` 里的漏网异常
    // （registry / settings 的失败已经被内层 try 吃掉）。
    // 不能回 500，否则 composer 的模型菜单直接白屏。给空目录 + 固定提示。
    console.error("[api/models]", error instanceof Error ? error.name : typeof error);
    return Response.json(withSafeModelLoadFailure(emptyModelsData(), MODEL_CATALOG_EMPTY));
  }
}
