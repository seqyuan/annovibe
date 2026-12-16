/**
 * 「添加模型向导」的纯逻辑 —— 零 import，`npm test` 直接加载。
 *
 * 向导是**入口漏斗，不是第二条写路径**：这里只产出 `models[]` 条目与合并结果，
 * 注入编辑器 config 后由现有 Save 管线落盘（revision 栅栏 / 凭据脱敏 / sanitize 回读
 * 全部复用）。合并语义与 `DiscoverModelsDialog.importSelected` 同口径：
 * 同 id 跳过、已有 provider 字段保留、apiKey 只在填写时覆盖。
 *
 * 两条硬规则（设计评审的结论）：
 * - `contextWindow` / `maxTokens` **永远显式写值**：省略时 pi 默认 128000 / 16384，
 *   摘要句若写「默认 1M」而没落盘就是说谎。目录有值用目录值，没有用 pi 默认值，
 *   用户可改 —— 摘要永远描述将要写盘的数字。
 * - `reasoning: false` 显式写（与 `reasoningValueFor` 同语义），不写 `undefined`
 *   让下游默认值有机会翻案。
 */

export interface WizardModelMeta {
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
}

export interface WizardModelDraft {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  image: boolean;
  reasoning: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  compat?: Record<string, unknown>;
  /** 元数据是否来自目录（UI 提示用，不落盘）。 */
  fromCatalog: boolean;
}

/** pi 对省略字段的默认值（`model-config.js` 实测）——向导把它们显式化。 */
export const PI_DEFAULT_CONTEXT_WINDOW = 128000;
export const PI_DEFAULT_MAX_TOKENS = 16384;

/**
 * 「无需鉴权」占位 key（P4a，tech-debt §64）。
 *
 * 实测结论：pi **没有真正的免鉴权模式**——`pi-ai` 的 `getClientApiKey()` 要求非空 apiKey
 * 或一个 `authorization` header，否则抛 `No API key for provider`；`authHeader` 标志只管
 * Bearer 格式，不是跳过鉴权。本地端点（ollama / vllm）忽略 bearer token，所以写入一个占位
 * key 即可走通。占位值沿用 pi 自己的约定 `"unused"`（getClientApiKey 在有 authorization
 * header 时也返回它）。**这不是「不发鉴权」，是「发一个端点会忽略的占位 key」**——文案必须如实。
 */
export const NO_AUTH_PLACEHOLDER_KEY = "unused";

/** 向导有效 key：勾选免鉴权 → 占位 key；否则用户输入（trim）。 */
export function resolveWizardApiKey(apiKey: string, noAuth: boolean): string {
  return noAuth ? NO_AUTH_PLACEHOLDER_KEY : apiKey.trim();
}

export function draftFromCatalog(
  id: string,
  meta: WizardModelMeta | undefined,
  presetCompat?: Record<string, unknown>,
): WizardModelDraft {
  return {
    id,
    name: id,
    contextWindow: typeof meta?.contextWindow === "number" && meta.contextWindow > 0
      ? meta.contextWindow : PI_DEFAULT_CONTEXT_WINDOW,
    maxTokens: typeof meta?.maxTokens === "number" && meta.maxTokens > 0
      ? meta.maxTokens : PI_DEFAULT_MAX_TOKENS,
    image: meta?.input?.includes("image") ?? false,
    reasoning: meta?.reasoning ?? false,
    ...(meta?.thinkingLevelMap ? { thinkingLevelMap: { ...meta.thinkingLevelMap } } : {}),
    ...(presetCompat ? { compat: { ...presetCompat } } : {}),
    fromCatalog: Boolean(meta),
  };
}

/** 草稿 → models.json 条目。name 与 id 相同时不写（保持文件干净）。 */
export function draftToModelEntry(draft: WizardModelDraft): Record<string, unknown> {
  return {
    id: draft.id,
    ...(draft.name && draft.name !== draft.id ? { name: draft.name } : {}),
    contextWindow: draft.contextWindow,
    maxTokens: draft.maxTokens,
    input: draft.image ? ["text", "image"] : ["text"],
    reasoning: draft.reasoning,
    ...(draft.thinkingLevelMap && Object.keys(draft.thinkingLevelMap).length > 0
      ? { thinkingLevelMap: { ...draft.thinkingLevelMap } } : {}),
    ...(draft.compat && Object.keys(draft.compat).length > 0 ? { compat: { ...draft.compat } } : {}),
  };
}

/** id 行归一化：trim、丢空、去重（保序）。 */
export function normalizeModelIdRows(rows: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const row of rows) {
    const id = row.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * 向导目标 provider：显式名字优先；名字没占用时按 baseUrl 认亲
 * （与 discover 导入同规则，避免同一端点建出重复 provider）；都没有就用新名字。
 */
export function resolveWizardTarget(
  name: string,
  baseUrl: string,
  existingProviders: Record<string, { baseUrl?: string }>,
): string {
  if (existingProviders[name]) return name;
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized) {
    for (const [existingName, provider] of Object.entries(existingProviders)) {
      if (normalizeBaseUrl(provider.baseUrl ?? "") === normalized) return existingName;
    }
  }
  return name;
}

export interface WizardMergeResult {
  models: Array<Record<string, unknown>>;
  added: number;
  skippedIds: string[];
}

/** 同 id 跳过（不覆盖用户已有条目），其余追加。 */
export function mergeWizardModels(
  existingModels: readonly Record<string, unknown>[],
  newEntries: readonly Record<string, unknown>[],
): WizardMergeResult {
  const byId = new Map<string, Record<string, unknown>>();
  for (const model of existingModels) {
    if (typeof model.id === "string" && model.id) byId.set(model.id, model);
  }
  const skippedIds: string[] = [];
  let added = 0;
  for (const entry of newEntries) {
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!id) continue;
    if (byId.has(id)) {
      skippedIds.push(id);
      continue;
    }
    byId.set(id, entry);
    added += 1;
  }
  return { models: [...byId.values()], added, skippedIds };
}

/** token 数的紧凑显示（二进制/十进制 K、M 都认；不整除就原样显示，不造假精度）。 */
export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return String(n);
  if (n % 1000000 === 0) return `${n / 1000000}M`;
  if (n % 1048576 === 0) return `${n / 1048576}M`;
  if (n % 1000 === 0) return `${n / 1000}K`;
  if (n % 1024 === 0) return `${n / 1024}K`;
  return String(n);
}

/** 摘要句：只描述将要写盘的值（设计评审第 2 条）。 */
export function wizardSummaryLine(draft: WizardModelDraft): string {
  return [
    `视觉：${draft.image ? "开" : "关"}`,
    `思考：${draft.reasoning ? "开" : "关"}`,
    `上下文 ${formatTokenCount(draft.contextWindow)}`,
    `最大输出 ${formatTokenCount(draft.maxTokens)}`,
  ].join(" · ");
}