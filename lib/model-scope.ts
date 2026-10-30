/**
 * `enabledModels` scoping for the web model selector.
 *
 * pi's setting uses the same syntax as the `--models` CLI flag:
 *   - glob patterns against `provider/modelId` or a bare `modelId`
 *   - fuzzy (case-insensitive substring) matching for non-glob patterns
 *   - an optional `:thinkingLevel` suffix (`anthropic/*:high`)
 *
 * 匹配语义归 pi 所有：这里不再维护第二套 glob/模糊实现，以免 UI 列表与 CLI
 * 选到的模型不一致。SDK 1.4.0 的公开入口只导出异步的
 * `resolveModelScopeWithDiagnostics(patterns, modelRuntime)`，它内部就是
 * `resolveModelScopeFromModels(patterns, await runtime.getAvailable(...))`，
 * 所以下面用一个**只提供 `getAvailable()`** 的最小 runtime 替身复用同一实现
 * （纯函数语义、不碰凭据、不发网络请求）。
 *
 * 代价是 `resolveModelScope()` 变成异步（唯一调用方是 `/api/models` 路由，
 * 本来就是 async）。
 */

import {
  resolveModelScopeWithDiagnostics,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";

export interface ScopeModel {
  provider: string;
  id: string;
  /** SDK 的模糊匹配也会看模型名（`fuzzyMatches` 里的 `model.name`）。 */
  name?: string;
}

export interface ModelScopeResult<T extends ScopeModel> {
  visible: T[];
  /** `provider:modelId` → thinking level pinned with a `:level` suffix. */
  thinkingLevelPins: Record<string, string>;
  /** Resolver diagnostics, e.g. a pattern that matched nothing or is ambiguous. */
  warnings: string[];
}

function modelKey(model: ScopeModel): string {
  return `${model.provider}:${model.id}`;
}

/**
 * 只实现 `resolveModelScopeWithDiagnostics()` 实际用到的那个方法。
 * 传进去的模型已经是 `/api/models` 组装好的列表，不需要再走 registry。
 *
 * 注意：这是**结构性替身**，不是 `ModelRuntime` 子类。SDK 一旦在解析过程中多调一个方法
 * （例如 1.5 改成读 `getAll()`），这里会在运行时炸 `is not a function` 而不是类型报错。
 * `lib/model-scope.test.mjs` 用真实调用覆盖了当前路径；升级 SDK 时请重跑它。
 */
function modelsOnlyRuntime(models: readonly ScopeModel[]): ModelRuntime {
  const shim = {
    getAvailable: async () => models as unknown as readonly Model<Api>[],
  };
  return shim as unknown as ModelRuntime;
}

/**
 * Resolve the visible model list for `patterns`.
 *
 * Falls back to every available model when no patterns are configured or when
 * the patterns resolve to nothing, so a stale/typo'd setting can never leave
 * the selector empty. Diagnostics are surfaced as warnings either way.
 *
 * `visible` 保持输入 `models` 的原顺序并按模型去重（SDK 返回的是按 pattern
 * 命中的顺序，直接用它会让列表顺序随 settings 抖动）。
 */
export async function resolveModelScope<T extends ScopeModel>(
  models: readonly T[],
  patterns: readonly string[] | undefined,
): Promise<ModelScopeResult<T>> {
  const cleaned = (patterns ?? []).map((pattern) => pattern.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return { visible: [...models], thinkingLevelPins: {}, warnings: [] };
  }

  const { scopedModels, diagnostics } = await resolveModelScopeWithDiagnostics(
    cleaned,
    modelsOnlyRuntime(models),
  );
  const warnings = diagnostics.map((diagnostic) => diagnostic.message);

  const matched = new Set(scopedModels.map((scoped) => modelKey(scoped.model)));
  if (matched.size === 0) {
    // no-match 兜底：模式写错/过期时宁可显示全部模型，也不给一个空选择器。
    return { visible: [...models], thinkingLevelPins: {}, warnings };
  }

  const thinkingLevelPins: Record<string, string> = {};
  for (const scoped of scopedModels) {
    if (scoped.thinkingLevel) thinkingLevelPins[modelKey(scoped.model)] = scoped.thinkingLevel;
  }

  return {
    visible: models.filter((model) => matched.has(modelKey(model))),
    thinkingLevelPins,
    warnings,
  };
}
