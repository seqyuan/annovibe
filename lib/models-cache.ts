export interface ModelsListItem {
  id: string;
  name: string;
  provider: string;
  input?: string[];
  /** 模型是否支持思考等级（`getSupportedThinkingLevels` 的输入）。 */
  reasoning?: boolean;
  /** 上下文窗口（token 数），供 UI 显示 `200k` 一类的容量提示。 */
  contextWindow?: number;
}

export interface ModelsData {
  models: Record<string, string>;
  modelList: ModelsListItem[];
  defaultModel: { provider: string; modelId: string } | null;
  thinkingLevels: Record<string, string[]>;
  thinkingLevelMaps: Record<string, Record<string, string | null>>;
  /** `provider/modelId` → thinking level pinned by an `enabledModels` `:level` suffix. */
  thinkingLevelPins: Record<string, string>;
  /** Resolver diagnostics, e.g. an `enabledModels` pattern that matched nothing. */
  modelScopeWarnings: string[];
  /**
   * 模型目录不可用时的**固定**提示文案。绝不承载原始错误（路径 / 模块名 /
   * 网络栈信息），客户端只需判断非空即渲染 banner。
   */
  modelError?: string;
}

/**
 * 模型目录**部分**不可用（走了 compat 兜底，列表仍可能可用）时的固定文案。
 * 整体不可用另有 `MODEL_CATALOG_EMPTY`，两者不要混用。
 *
 * 失败原因是服务端内部细节（`ModelRuntime.create()` 在 Next.js 打包上下文里
 * 抛错、models.json 解析失败……），对用户没有可操作性，因此只暴露这一句。
 */
export const MODEL_CATALOG_UNAVAILABLE =
  "模型目录读取失败，已回退到兼容模式，部分模型与思考等级可能不可用";

/**
 * 加载**整体**失败（连兼容模式都没拿到列表）时的文案。
 *
 * 与 `MODEL_CATALOG_UNAVAILABLE` 分开：那句说的是「已回退到兼容模式，列表可能不全」，
 * 这里根本没有列表。两条状态用一句话会让 banner 与事实不符。
 */
export const MODEL_CATALOG_EMPTY = "无法读取模型目录，请检查 models.json 与服务端日志";

/**
 * 加载彻底失败的兜底：保留已有数据形状，只挂上固定文案。
 * 调用方负责给出一个空但结构完整的 `ModelsData`；总失败路径可以故意不带
 * `modelList`（见 `app/api/models/route.ts` 的 `emptyModelsData`），所以形状是
 * 部分的也接受。
 */
export function withSafeModelLoadFailure<T extends Partial<ModelsData>>(
  data: T,
  message: string = MODEL_CATALOG_UNAVAILABLE,
): T & { modelError: string } {
  return { ...data, modelError: message };
}

/**
 * `ModelRuntime.create()` 失败、走了 compat 兜底时打标记。
 *
 * `error` 为空（没有失败）时**返回原对象引用**：缓存与 React 渲染都依赖这个
 * 恒等性，不要无条件拷贝。`error` 的内容只用于判断是否发生失败，绝不拼进返回值。
 */
export function withModelRuntimeError(data: ModelsData, error?: unknown): ModelsData {
  if (error === undefined || error === null) return data;
  return withSafeModelLoadFailure(data);
}

interface ModelsCacheState {
  entries: Map<string, { data: ModelsData; expiresAt: number }>;
  inFlight: Map<string, Promise<ModelsData>>;
  generation: number;
}

declare global {
  var __annovibeModelsCacheState: ModelsCacheState | undefined;
}

const MODELS_CACHE_TTL_MS = 60_000;
const MAX_MODELS_CACHE_ENTRIES = 8;

function getState(): ModelsCacheState {
  if (!globalThis.__annovibeModelsCacheState) {
    globalThis.__annovibeModelsCacheState = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
    };
  }
  return globalThis.__annovibeModelsCacheState;
}

export function invalidateModelsCache(): void {
  const state = getState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

/**
 * Cache the fairly expensive `/api/models` build (models.json parse, registry
 * construction, full provider/model catalog walk).
 *
 * Concurrent callers share one in-flight load. A mutation that calls
 * `invalidateModelsCache()` bumps the generation; a load that started before
 * the bump is not stored, so callers never observe stale data after a write.
 *
 * 带 `modelError` 的快照不写缓存（失败应当是瞬时的，且「重试」必须真的重算），
 * 但会原样返回给本次调用方。`GET /api/models?refresh=1` 可直接调
 * `invalidateModelsCache()` 穿透缓存。
 */
export function loadModelsWithCache(
  key: string,
  loader: () => Promise<ModelsData>,
): Promise<ModelsData> {
  const state = getState();
  const cached = state.entries.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return Promise.resolve(cached.data);
    state.entries.delete(key);
  }

  const existing = state.inFlight.get(key);
  if (existing) return existing;

  const generation = state.generation;
  const loadPromise = Promise.resolve()
    .then(loader)
    .then((data) => {
      if (state.generation === generation && state.inFlight.get(key) === loadPromise) {
        // 带 `modelError` 的快照**不进缓存**：目录失败往往是瞬时的（models.json 正在被写、
        // NFS 抖动、registry 首次构造失败）。缓存 60s 会把一次瞬时故障固化成一条固定的
        // banner，也让 banner 上的「重试」按钮命中同一条缓存而变成空转控件。
        // 仍然把 data 正常返回给本次调用方；in-flight 的清理在 finally 里照旧。
        if (!data.modelError) {
          const now = Date.now();
          for (const [entryKey, entry] of state.entries) {
            if (entry.expiresAt <= now) state.entries.delete(entryKey);
          }
          while (state.entries.size >= MAX_MODELS_CACHE_ENTRIES) {
            const oldest = state.entries.keys().next().value;
            if (oldest === undefined) break;
            state.entries.delete(oldest);
          }
          state.entries.set(key, { data, expiresAt: now + MODELS_CACHE_TTL_MS });
        }
      }
      return data;
    })
    .finally(() => {
      if (state.inFlight.get(key) === loadPromise) state.inFlight.delete(key);
    });

  state.inFlight.set(key, loadPromise);
  return loadPromise;
}
