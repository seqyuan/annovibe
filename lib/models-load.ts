import { existsSync } from "fs";
import { join, resolve } from "path";
import { ModelRuntime, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ThinkingLevelMap } from "@earendil-works/pi-ai";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import {
  withModelRuntimeError,
  withSafeModelLoadFailure,
  type ModelsData,
  type ModelsPayload,
  type ModelsListItem,
} from "./models-cache";
import { resolveModelScope } from "./model-scope";
import { fallbackThinkingLevelsFor } from "./thinking-levels";
import { buildCatalogIdFallback, type CatalogFallbackEntry } from "./catalog-model-fallback";
import { isProjectCwdAllowed } from "./file-access";
import { getProjectTrustStatus } from "./project-trust";
import { readModelsJsonBestEffort } from "./models-config-write";
import { classifyModelsRuntimeError } from "./models-config-diagnostic";

/**
 * 单个模型在模型选择器中的可见性（`enabledModels` 的解析结果）。
 * `key` 是 `provider/id`（SDK 的 scope pattern 语法），`visible` 是当前是否在 scope 里。
 */
export interface VisibilityModelInfo {
  key: string;
  provider: string;
  id: string;
  name: string;
  visible: boolean;
}

/** `enabledModels` 的完整解析快照：给可见性开关 UI 用（P4b，tech-debt §65）。 */
export interface ModelVisibilityInfo {
  /** settings.json 里的 `enabledModels` 原样（未设置时 `null`）。 */
  patterns: string[] | null;
  /** `provider:id` → 锁定的思考档位（来自 `:level` 后缀）。 */
  pins: Record<string, string>;
  /** 全部可用模型（**不受 scope 过滤**）及其可见状态。 */
  models: VisibilityModelInfo[];
  /** scope 解析告警（如未命中的 pattern）。 */
  warnings: string[];
}

/**
 * `?cwd=` 的文件边界校验（`/api/models` 与 `/api/models/visibility` 共用一份）。
 * 只接受已在允许根目录里的**现有目录**；不能回显绝对路径。
 */
export async function resolveModelsCwd(rawCwd: string | null | undefined): Promise<{ cwd?: string; error?: string }> {
  const trimmed = (rawCwd ?? "").trim();
  if (!trimmed) return {};
  const candidate = resolve(trimmed);
  if (!(await isProjectCwdAllowed(candidate))) return { error: "该目录不在允许访问的项目目录内" };
  return { cwd: candidate };
}

type ModelListItem = ModelsListItem & {
  thinkingLevelMap?: Record<string, string | null>;
};

/** Normalize provider names for comparison (case-insensitive, strip hyphens).
 *  models.json may use "moonshot-ai" while pi SDK uses "moonshotai". */
function normalizeProvider(name: string): string {
  return name.toLowerCase().replace(/-/g, "");
}

/**
 * `models[]` 重新声明会丢掉 catalog 的 `reasoning`；用户显式声明时以用户为准。
 * 与下面 `loadModels()` 里的元数据修复共用一份判断，避免两处漂移。
 */
function resolveReasoning(
  model: { reasoning?: boolean },
  catalog: { reasoning?: boolean } | undefined,
  userDeclared: ModelListItem | undefined,
): boolean | undefined {
  if (model.reasoning === false && userDeclared?.reasoning === undefined && catalog?.reasoning === true) {
    return true;
  }
  return model.reasoning;
}

/** 从 registry model 取能力字段；字段缺失时不写入，避免无意义的 `undefined`。 */
function modelCapabilities(model: {
  reasoning?: boolean;
  contextWindow?: number;
}): Pick<ModelListItem, "reasoning" | "contextWindow"> {
  return {
    ...(typeof model.reasoning === "boolean" ? { reasoning: model.reasoning } : {}),
    ...(typeof model.contextWindow === "number" ? { contextWindow: model.contextWindow } : {}),
  };
}

function parseThinkingLevelMap(value: unknown): Record<string, string | null> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string | null> = {};
  for (const [level, mapped] of Object.entries(value as Record<string, unknown>)) {
    if (typeof mapped === "string" || mapped === null) result[level] = mapped;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Catalog backfill lookup for `thinkingLevelMap` / `reasoning`.
 *
 * `byProvider` 按 "normalizedProvider:id" 查表：models.json `models[]` 条目会**整体替换**
 * 内置目录模型（不是合并），重声明会丢掉目录的 `thinkingLevelMap` / `compat`，而 registry
 * 对缺省的 `reasoning` 默认 `false`。这一层让 `/api/models` 把重声明丢掉的元数据补回来。
 * provider 名归一化后 "moonshot-ai" 能匹配目录的 "moonshotai"。
 *
 * `byId` 是按 model id 的兑底（`lib/catalog-model-fallback.ts`）：自定义 / 中转 provider
 * （`my-relay`）挂 `deepseek-v4-pro` 时 byProvider 查不到，没有这一层 UI 会提供模型实际
 * 不支持的档位（minimal/medium）。只补 reasoning / map，**不补** contextWindow / maxTokens
 * （用户可能有意调小窗口，按 id 覆盖会把它悄悄改回去）。
 */
function buildCatalogThinkingLevelLookup(): {
  byProvider: Map<string, { thinkingLevelMap?: ThinkingLevelMap; reasoning?: boolean }>;
  byId: Map<string, { thinkingLevelMap?: ThinkingLevelMap; reasoning?: boolean }>;
} {
  const byProvider = new Map<string, { thinkingLevelMap?: ThinkingLevelMap; reasoning?: boolean }>();
  const entries: CatalogFallbackEntry[] = [];
  try {
    for (const provider of getProviders()) {
      for (const m of getModels(provider)) {
        byProvider.set(`${normalizeProvider(provider)}:${m.id}`, {
          reasoning: m.reasoning,
          ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
        });
        entries.push({
          provider,
          id: m.id,
          reasoning: m.reasoning,
          ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
        });
      }
    }
  } catch { /* catalog unavailable — no backfill */ }
  return { byProvider, byId: buildCatalogIdFallback(entries) };
}

/**
 * 按会话 cwd 打开 settings.json。
 *
 * `cwd` 缺省时保持历史行为（进程 cwd、不传 projectTrusted）：`/api/models` 的
 * 老调用方（未带 `?cwd=`）必须与升级前完全一致。
 *
 * 传了 cwd 时把项目信任状态一并交给 SDK —— 未信任的项目里 `.pi/settings.json`
 * 里的扩展等资源不能被 `/api/models` 顺带加载。
 */
export function createSettings(cwd: string | undefined): SettingsManager {
  if (!cwd) return SettingsManager.create(process.cwd(), getAgentDir());
  return SettingsManager.create(cwd, getAgentDir(), {
    projectTrusted: getProjectTrustStatus(cwd).trusted,
  });
}

/** `loadModels` 的返回值（`/api/models` 直接用；visible 相关字段仅在要求时附加）。 */
export type ModelsLoadResult = ModelsPayload & { visibility?: ModelVisibilityInfo };

/**
 * `includeVisibility: true` 时附加 `visibility` 快照（全部模型 + 当前 scope）。
 * 只给 `/api/models/visibility` 用；`/api/models` 的热路径不传，不改变响应形状。
 */
export async function loadModels(cwd?: string, options?: { includeVisibility?: boolean }): Promise<ModelsLoadResult> {
  const nameMap = new Map<string, string>();
  let modelList: ModelListItem[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  // `SettingsManager.create()` 会走项目信任的资源遍历（`getProjectTrustStatus()` →
  // `hasTrustRequiringProjectResources()` 向上找 `.agents/skills`），一次请求只建一份：
  // 建三份等于冷路径跑三遍，而且三份可能读到不同时刻的快照（默认模型与 enabledModels 不一致）。
  // 构造失败与「读字段失败」分开处理：这里只把构造失败吞成 `undefined`，
  // 下面两处各自的 try/catch 语义完全不变。
  let settingsInstance: SettingsManager | undefined;
  let settingsResolved = false;
  const getSettings = (): SettingsManager | undefined => {
    if (!settingsResolved) {
      settingsResolved = true;
      try {
        settingsInstance = createSettings(cwd);
      } catch {
        settingsInstance = undefined;
      }
    }
    return settingsInstance;
  };
  // `ModelRuntime.create()` 失败后保留原始错误，仅用于判定“是否走过 compat 兜底”；
  // 它不会被写进返回值（见 withModelRuntimeError）。
  let catalogError: unknown = null;
  // 磁盘上的 models.json 不合法时 pi **不抛错**：它丢掉整份配置，`getAvailable()` 正常返回
  // 空列表。只把抛错当失败会让空菜单没有任何解释（§50），所以这里单独收一条固定提示。
  let modelsConfigError: string | null = null;

  // Read models.json early (before the try block) so it's available in both
  // the normal path and the compat fallback.
  let configuredProviders: string[] = [];
  const configuredProviderModels = new Map<string, Set<string> | null>();
  try {
    const agentDir = getAgentDir();
    const modelsJsonPath = join(agentDir, "models.json");
    try {
      if (existsSync(modelsJsonPath)) {
        // 与 `GET /api/models-config` 同一读盘口径（BOM / `//` 注释 / 尾逗号）。
        // 裸 `JSON.parse()` 会把 pi 能加载的文件看成「一个 provider 都没配」：这里退回
        // 不过滤整个内置目录，而 `readUserConfiguredModels()` 会连用户手写的
        // contextWindow / thinkingLevelMap 一起忽略。见 `lib/models-config-write.ts`。
        const raw = readModelsJsonBestEffort(modelsJsonPath);
        const providers = raw.providers ?? {};
        configuredProviders = Object.keys(providers);
        for (const [providerName, providerConfig] of Object.entries(providers)) {
          const models = (providerConfig as Record<string, unknown>).models;
          configuredProviderModels.set(providerName, Array.isArray(models)
            ? new Set(models.map((model) => String((model as Record<string, unknown>).id ?? "")).filter(Boolean))
            : null);
        }
      }
    } catch { /* fall through to empty */ }
  } catch { /* getAgentDir failed */ }

  // 目录里第一个模型的 id，供 settings 没给出默认模型时兜底。
  let firstCatalogModelId: string | undefined;

  try {
    const configuredSet = new Set(configuredProviders.map(normalizeProvider));

    const modelRuntime = await ModelRuntime.create();
    const allAvailable = await modelRuntime.getAvailable();
    modelsConfigError = classifyModelsRuntimeError(modelRuntime.getError());
    const registryProviders = new Set(allAvailable.map((model) => model.provider));
    // Explicit models arrays are authoritative. A normalized provider alias is
    // only used when the registry did not preserve the models.json provider key.
    const available = configuredSet.size > 0
      ? allAvailable.filter((model) => {
        const exactModels = configuredProviderModels.get(model.provider);
        if (exactModels !== undefined) return exactModels === null || exactModels.has(model.id);
        for (const [providerName, modelIds] of configuredProviderModels) {
          if (registryProviders.has(providerName)) continue;
          if (normalizeProvider(providerName) !== normalizeProvider(model.provider)) continue;
          return modelIds === null || modelIds.has(model.id);
        }
        return false;
      })
      : allAvailable;
    const catalogLookup = buildCatalogThinkingLevelLookup();
    const catalogFor = (m: { provider: string; id: string }) =>
      catalogLookup.byProvider.get(`${normalizeProvider(m.provider)}:${m.id}`) ?? catalogLookup.byId.get(m.id);
    const userModels = readUserConfiguredModels();
    modelList = available.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
      ...modelCapabilities({
        reasoning: resolveReasoning(
          m,
          catalogFor(m),
          userModels.get(`${m.provider}:${m.id}`),
        ),
        contextWindow: m.contextWindow,
      }),
    }));
    for (const m of available) {
      const key = `${m.provider}:${m.id}`;
      nameMap.set(key, m.name);
      const catalog = catalogFor(m);
      const userDeclared = userModels.get(`${m.provider}:${m.id}`);
      // Repair metadata a `models[]` redeclaration drops (see helper doc),
      // while respecting an explicit user-declared value.
      const thinkingLevelMap = (m.thinkingLevelMap ?? catalog?.thinkingLevelMap) as typeof m.thinkingLevelMap;
      let effective: typeof m = m;
      if (thinkingLevelMap && thinkingLevelMap !== m.thinkingLevelMap) {
        effective = { ...m, thinkingLevelMap };
      }
      const reasoning = resolveReasoning(m, catalog, userDeclared);
      if (reasoning !== undefined && reasoning !== effective.reasoning) {
        effective = { ...effective, reasoning };
      }
      thinkingLevels[key] = getSupportedThinkingLevels(effective);
      if (thinkingLevelMap) thinkingLevelMaps[key] = thinkingLevelMap;
    }

    firstCatalogModelId = (available[0] ?? allAvailable[0])?.id;
  } catch (error) {
    // registry / 模型目录整体失败：`ModelRuntime.create()` 在 Next.js 打包上下文里会抛错，
    // `getAvailable()` / catalog 回填也可能抛。退到 pi-ai compat 函数（绕过 runtime）。
    // settings 读取已经移出本 try（见下方独立兜底），设置不可用不再归为目录失败。
    catalogError = error;
    // 只记错误类型：message 可能带路径甚至凭据片段，但对排查「是不是打包/解析问题」
    // 已经够用（安全审核建议）。
    console.error("[api/models]", error instanceof Error ? error.name : typeof error);
    modelList = buildModelListFromCompat(configuredProviders);
    firstCatalogModelId = modelList[0]?.id;
    for (const m of modelList) {
      const key = `${m.provider}:${m.id}`;
      nameMap.set(key, m.name);
      thinkingLevels[key] = fallbackThinkingLevelsFor(m);
      if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
    }
  }

  // 默认模型来自 settings.json。它有自己的兜底：`SettingsManager.create()` 碰到
  // NFS 拖影 / 权限 / 并发写时抛错是局部故障，模型列表仍然可用，
  // 不应该因此把整份目录标成「已回退到兼容模式」。
  try {
    const settings = getSettings();
    const provider = settings?.getDefaultProvider();
    const modelId = settings?.getDefaultModel();
    if (provider) {
      defaultModel = { provider, modelId: modelId ?? firstCatalogModelId ?? "" };
    }
  } catch {
    // settings 不可用：defaultModel 保持 null，列表照常返回。
  }

  // Apply the `enabledModels` scope the same way the CLI does. A stale or
  // typo'd pattern must never leave the selector empty, so resolveModelScope
  // falls back to every model and reports warnings.
  let enabledModels: string[] | undefined;
  try {
    enabledModels = getSettings()?.getEnabledModels();
  } catch {
    // Settings unavailable — show all models.
  }
  // 匹配语义由 SDK 的 `resolveModelScopeFromModels()` 提供（见 lib/model-scope.ts）。
  // 先在 scope 过滤**之前**留一份全量列表：可见性开关需要“全部模型 + 当前可见”两份。
  const unscopedModels = modelList;
  const scope = await resolveModelScope(modelList, enabledModels);
  modelList = scope.visible;
  const visibleKeys = new Set(modelList.map((model) => `${model.provider}:${model.id}`));
  for (const key of [...nameMap.keys()]) {
    if (!visibleKeys.has(key)) {
      nameMap.delete(key);
      delete thinkingLevels[key];
      delete thinkingLevelMaps[key];
    }
  }
  if (defaultModel && !visibleKeys.has(`${defaultModel.provider}:${defaultModel.modelId}`)) {
    const first = modelList[0];
    defaultModel = first ? { provider: first.provider, modelId: first.id } : null;
  }

  const result: ModelsData = {
    models: Object.fromEntries(nameMap),
    modelList,
    defaultModel,
    thinkingLevels,
    thinkingLevelMaps,
    thinkingLevelPins: scope.thinkingLevelPins,
    modelScopeWarnings: scope.warnings,
  };
  const visibility: ModelVisibilityInfo | undefined = options?.includeVisibility
    ? {
      patterns: enabledModels ?? null,
      pins: scope.thinkingLevelPins,
      models: unscopedModels.map((m) => ({
        key: `${m.provider}/${m.id}`,
        provider: m.provider,
        id: m.id,
        name: m.name,
        visible: visibleKeys.has(`${m.provider}:${m.id}`),
      })),
      warnings: scope.warnings,
    }
    : undefined;
  const withVisibility = <T extends object>(payload: T): T & { visibility?: ModelVisibilityInfo } =>
    visibility ? { ...payload, visibility } : payload;
  // 配置本身有问题：列表为空时按总失败下发（**故意不带 `modelList`**，否则客户端会用空数组
  // 覆盖上一份好列表）；列表还在（内置 provider 有凭据）时只挂提示。
  if (modelsConfigError) {
    return modelList.length === 0
      ? withVisibility(withSafeModelLoadFailure(emptyModelsData(), modelsConfigError))
      : withVisibility(withSafeModelLoadFailure(result, modelsConfigError));
  }
  // 走过 compat 兜底时告诉客户端：列表可能不全、思考等级可能不准。
  return withVisibility(withModelRuntimeError(result, catalogError));
}

/**
 * 加载整体失败时的兜底形状：**故意不带 `modelList`**。
 *
 * 客户端拿到 `modelList: []` 会用空数组覆盖上一次的好数据（旧行为是 500，
 * 客户端失败就保留旧列表），所以这里只下发一个可以安全合并的派生数据集合。
 */
export function emptyModelsData(): Omit<ModelsData, "modelList"> {
  return {
    models: {},
    defaultModel: null,
    thinkingLevels: {},
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    modelScopeWarnings: [],
  };
}

function readUserConfiguredModels(): Map<string, ModelListItem> {
  const map = new Map<string, ModelListItem>();
  try {
    const agentDir = getAgentDir();
    const modelsJsonPath = join(agentDir, "models.json");
    if (!existsSync(modelsJsonPath)) return map;
    const raw = readModelsJsonBestEffort(modelsJsonPath);
    const providers = raw.providers ?? {};
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      const models = (providerConfig as Record<string, unknown>).models as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(models)) continue;
      for (const m of models) {
        const id = String(m.id ?? "");
        const name = String(m.name ?? id);
        const input = Array.isArray(m.input) ? (m.input as string[]).filter((v): v is string => typeof v === "string") : undefined;
        const thinkingLevelMap = parseThinkingLevelMap(m.thinkingLevelMap);
        map.set(`${providerName}:${id}`, {
          id,
          name: name || id,
          provider: providerName,
          ...(input && input.length > 0 ? { input } : {}),
          ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
          ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
          ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
        });
      }
    }
  } catch { /* ignore */ }
  return map;
}

/**
 * Build model list when ModelRuntime.create() is unavailable inside Next.js.
 *
 * The compat API (getProviders / getModels) only knows SDK-built-in providers
 * (moonshotai, deepseek, …) – NOT user-configured custom providers from
 * models.json (deep-provider, moonshot-ai, …).  We therefore use models.json
 * as the authoritative source and optionally enrich with SDK data.
 *
 * Provider names are kept as models.json keys, which registry.find() accepts
 * (verified for both hyphenated and unhyphenated forms).
 */
function buildModelListFromCompat(configuredProviders: string[]): ModelListItem[] {
  const result: ModelListItem[] = [];
  const userModels = readUserConfiguredModels();

  if (configuredProviders.length > 0) {
    // Build a lookup of SDK data for enrichment: normalized provider → SDK provider name
    let sdkProvMap: Map<string, string> | undefined;
    // 按 id 的兑底表：中转 / 自定义 provider 名匹配不到 SDK，但模型 id 可能是已知模型。
    let idFallback: ReturnType<typeof buildCatalogIdFallback> | undefined;
    try {
      const sdkProviders = getProviders();
      sdkProvMap = new Map();
      const fallbackEntries: CatalogFallbackEntry[] = [];
      for (const sp of sdkProviders) {
        sdkProvMap.set(normalizeProvider(sp), sp);
        for (const m of getModels(sp)) {
          fallbackEntries.push({
            provider: sp,
            id: m.id,
            reasoning: m.reasoning,
            ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
          });
        }
      }
      idFallback = buildCatalogIdFallback(fallbackEntries);
    } catch { /* sdkProvMap stays undefined → no enrichment */ }

    for (const providerName of configuredProviders) {
      // Collect user-configured models for this provider.
      const providerModels: ModelListItem[] = [];
      for (const [, m] of userModels) {
        if (m.provider !== providerName) continue;
        providerModels.push({
          id: m.id,
          name: m.name,
          provider: providerName, // keep models.json key as canonical provider
          ...(m.input && m.input.length > 0 ? { input: [...m.input] } : {}),
          ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
          ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
          ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
        });
      }
      if (providerModels.length === 0) continue;

      // Try to enrich with SDK model data (input types like ["text","image"]).
      const normName = normalizeProvider(providerName);
      const sdkProv = sdkProvMap?.get(normName);
      if (sdkProv) {
        try {
          const sdkModels = (getModels as unknown as (provider: string) => Array<{
            id: string;
            input?: string[];
            reasoning?: boolean;
            contextWindow?: number;
            thinkingLevelMap?: Record<string, string | null>;
          }>)(sdkProv);
          const sdkById = new Map<string, (typeof sdkModels)[0]>();
          for (const sm of sdkModels) {
            sdkById.set(normalizeProvider(sm.id), sm);
          }
          for (const pm of providerModels) {
            const normId = normalizeProvider(pm.id);
            const sdkMatch = sdkById.get(normId);
            if (sdkMatch) {
              if (Array.isArray(sdkMatch.input) && sdkMatch.input.length > 0) pm.input = [...sdkMatch.input];
              if (pm.reasoning === undefined && typeof sdkMatch.reasoning === "boolean") pm.reasoning = sdkMatch.reasoning;
              if (pm.contextWindow === undefined && typeof sdkMatch.contextWindow === "number") pm.contextWindow = sdkMatch.contextWindow;
              if (!pm.thinkingLevelMap && sdkMatch.thinkingLevelMap) pm.thinkingLevelMap = { ...sdkMatch.thinkingLevelMap };
            }
          }
        } catch { /* enrichment failed – use models.json data as-is */ }
      }

      // id 兑底：只补用户极少有意设置的 reasoning / thinkingLevelMap，不碰窗口 / 输出上限。
      // 用户显式写下的值（含 reasoning: false）永远优先。
      for (const pm of providerModels) {
        const fb = idFallback?.get(pm.id);
        if (!fb) continue;
        if (pm.reasoning === undefined && typeof fb.reasoning === "boolean") pm.reasoning = fb.reasoning;
        if (!pm.thinkingLevelMap && fb.thinkingLevelMap) pm.thinkingLevelMap = { ...fb.thinkingLevelMap };
      }

      result.push(...providerModels);
    }
  } else {
    // No configured providers: show all SDK built-in models.
    try {
      const seen = new Set<string>();
      for (const provider of getProviders()) {
        const models = getModels(provider);
        for (const m of models) {
          const key = m.provider + ':' + m.id;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({
            id: m.id,
            name: m.name,
            provider: m.provider,
            ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
            ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
            ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
            ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
          });
        }
      }
    } catch { /* fallback also failed — return empty */ }
  }

  return result;
}
