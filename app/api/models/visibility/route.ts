import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { createSettings, loadModels, resolveModelsCwd, type ModelVisibilityInfo } from "@/lib/models-load";
import { invalidateModelsCache } from "@/lib/models-cache";
import { applyVisibilityToggle, visibilityModelKey } from "@/lib/model-visibility";

export const dynamic = "force-dynamic";

/**
 * 模型可见性（`settings.json` 的 `enabledModels`）—— P4b，tech-debt §65。
 *
 * - `GET ?cwd=`：返回全部可用模型 + 各自是否可见 + 当前 `enabledModels` 原样 + 档位 pin。
 *   读盘新鲜（不走 `/api/models` 的 60s 缓存）：glob 手改 settings.json 后开关态立即反映。
 * - `PUT { cwd?, key: "provider/id", visible }`：切换一个模型的可见性。
 *   隐藏最后一个可见模型被拒绝（422 `MODEL_VISIBILITY_LAST`）。
 *   写入走 SDK 的 `SettingsManager.setEnabledModels()`（只 merge 这个字段，其它字段不动 +
 *   自己的文件锁），写完 `invalidateModelsCache()` 让 `/api/models` 立即反映。
 *
 * **没有排除语法**：`enabledModels` 只有“允许哪些”，所以任何切换都会把当前可见集合物化为
 * 显式 `provider/id` 列表（保留 `:level` pin）——见 `lib/model-visibility.ts` 的模块注释。
 */

function visibilityPayload(info: ModelVisibilityInfo | undefined):
  | { ok: true; visibility: ModelVisibilityInfo }
  | { ok: false; error: string } {
  // loadModels 在整体失败时（模型目录拿不到）仍会带上 visibility（全部可见的解析快照）；
  // 缺失只在异常形状下出现。
  if (!info) return { ok: false, error: "模型目录暂时不可用" };
  return { ok: true, visibility: info };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const { cwd, error } = await resolveModelsCwd(url.searchParams.get("cwd"));
    if (error) return NextResponse.json({ error }, { status: 400 });
    const data = await loadModels(cwd, { includeVisibility: true });
    const payload = visibilityPayload(data.visibility);
    if (!payload.ok) return NextResponse.json({ error: payload.error }, { status: 503 });
    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/models/visibility" });
  }
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; key?: unknown; visible?: unknown };
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const visible = body.visible;
    if (!key || typeof visible !== "boolean") {
      return NextResponse.json({ error: "key 与 visible(boolean) 必填", code: "MODEL_VISIBILITY_BAD_REQUEST" }, { status: 400 });
    }
    const cwdParam = typeof body.cwd === "string" ? body.cwd : null;
    const { cwd, error } = await resolveModelsCwd(cwdParam);
    if (error) return NextResponse.json({ error }, { status: 400 });

    const data = await loadModels(cwd, { includeVisibility: true });
    const payload = visibilityPayload(data.visibility);
    if (!payload.ok) return NextResponse.json({ error: payload.error }, { status: 503 });
    const info = payload.visibility;

    // 项目级 `.pi/settings.json` 的 `enabledModels` 会覆盖全局（merge 语义）。这种时候
    // 写全局不会生效——在开头就拒绝，别让开关看起来保存了却没变化。
    const settings = createSettings(cwd);
    if (cwd && Array.isArray(settings.getProjectSettings().enabledModels)) {
      return NextResponse.json(
        { error: "项目级 .pi/settings.json 的 enabledModels 覆盖了全局设置，请直接编辑它", code: "MODEL_VISIBILITY_PROJECT_OVERRIDE" },
        { status: 409 },
      );
    }

    const models = info.models.map((m) => ({ provider: m.provider, id: m.id }));
    const visibleKeys = new Set(info.models.filter((m) => m.visible).map(visibilityModelKey));
    const result = applyVisibilityToggle({ models, visibleKeys, pins: info.pins, key, visible });
    if (!result.ok) {
      if (result.code === "last-visible") {
        return NextResponse.json(
          { error: "至少保留一个可见模型", code: "MODEL_VISIBILITY_LAST" },
          { status: 422 },
        );
      }
      return NextResponse.json(
        { error: "该模型不在当前可用列表中", code: "MODEL_VISIBILITY_UNKNOWN_MODEL" },
        { status: 400 },
      );
    }

    // 写 settings.json：只改 enabledModels（SDK 的 SettingsManager 按 modifiedFields merge 回
    // 当前文件内容，其它字段不动）。错误不会从 setEnabledModels 抛出 —— 它进 queue，由
    // flush() 后的 drainErrors() 取出。
    settings.setEnabledModels(result.patterns);
    await settings.flush();
    if (settings.drainErrors().length > 0) {
      return NextResponse.json({ error: "写入 settings.json 失败", code: "MODEL_VISIBILITY_WRITE_FAILED" }, { status: 500 });
    }
    // `/api/models` 的 60s 缓存必须立刻作废，否则开关看起来没生效。
    invalidateModelsCache();

    // 重新读一遍作为权威结果（含新 patterns）。
    const after = await loadModels(cwd, { includeVisibility: true });
    const afterPayload = visibilityPayload(after.visibility);
    if (!afterPayload.ok) return NextResponse.json({ error: afterPayload.error }, { status: 503 });
    return NextResponse.json(afterPayload);
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/models/visibility" });
  }
}
