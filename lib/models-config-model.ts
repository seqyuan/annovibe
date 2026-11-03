/**
 * Pure helpers for the models.json editor.
 *
 * Extracted from components/ModelsConfig.tsx so the provider defaults that
 * have caused real misconfigurations (GPT-5 style models needing the Responses
 * API, name-encoded thinking levels, DeepSeek compat flags) can be unit tested.
 */

export interface ModelEntryLike {
  id: string;
  name?: string;
  api?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  compat?: Record<string, unknown>;
}

export const DEFAULT_PROVIDER_API = "openai-completions";
export const GPT5_RESPONSES_THINKING_MAP: Record<string, string> = { off: "none", xhigh: "xhigh" };

/**
 * `input` 数组里编辑器会画成复选框的能力值。
 *
 * 只包含 SDK `MODEL_INPUT_MODALITIES`（`["text","image"]`）里的值 —— 写 `pdf` / `audio` 会让
 * `ModelConfig.load()` 把**整份** models.json 判为无效，所以不提供这两个复选框。手写文件里的旧值
 * 由 `sanitizeModelsConfig()` 在保存时收敛（`toggleInputCapability` 仍会原样保留未知值）。
 */
export const INPUT_CAPABILITIES = ["text", "image"] as const;

const DEEPSEEK_COMPAT = {
  thinkingFormat: "deepseek",
  requiresReasoningContentOnAssistantMessages: true,
} as const;

export function normalizeModelToken(value?: string): string {
  return value?.toLowerCase().replace(/\s+/g, "-") ?? "";
}

export function looksLikeGpt5Series(value?: string): boolean {
  return /(^|[^a-z0-9])gpt-5($|[.-])/.test(normalizeModelToken(value));
}

export function hasEncodedThinkingLevel(value?: string): boolean {
  return /[.-](minimal|low|medium|high|xhigh)$/.test(normalizeModelToken(value));
}

export function modelPrefersOpenAIResponses(model: Pick<ModelEntryLike, "id" | "name">): boolean {
  return looksLikeGpt5Series(model.id) || looksLikeGpt5Series(model.name);
}

export function modelUsesNameEncodedThinking(model: Pick<ModelEntryLike, "id" | "name">): boolean {
  return modelPrefersOpenAIResponses(model)
    && (hasEncodedThinkingLevel(model.id) || hasEncodedThinkingLevel(model.name));
}

/**
 * GPT-5 generation models need the Responses API. Models whose thinking level is
 * encoded in the name must not also carry a reasoning flag or level map.
 *
 * 只补「未设置」（`undefined`）的字段，显式写下的 `false` / `{}` 一律原样保留。
 *
 * 真正把「关掉 reasoning」打回 `true` 的 bug 不在这个函数里：`false ?? true === false`，
 * 旧的 `??` 写法本来就会保留 `false`。问题出在编辑器 —— `components/ModelsConfig.tsx` 的
 * Reasoning 复选框曾用 `v || undefined` 写回，取消勾选实际写的是 `undefined`，于是默认值
 * 又补回 `true`。组件侧现已改写显式 `false`，这里负责「只在未设置时补默认值」。
 *
 * 行为变化：显式 `null` 现在原样保留（`null ?? true` 过去会补成 `true`）。pi 把 `null`
 * 当作「无映射」处理，保留它比悄悄改成 `true` 更安全。
 */
export function withGpt5ResponsesDefaults<T extends ModelEntryLike>(
  model: T,
  providerApi = DEFAULT_PROVIDER_API,
): T {
  if (!modelPrefersOpenAIResponses(model)) return model;

  const api = model.api ?? (providerApi === "openai-responses" ? undefined : "openai-responses");
  if (modelUsesNameEncodedThinking(model)) {
    const rest = { ...model };
    delete rest.reasoning;
    delete rest.thinkingLevelMap;
    return { ...rest, api } as T;
  }

  return {
    ...model,
    api,
    reasoning: model.reasoning === undefined ? true : model.reasoning,
    thinkingLevelMap: model.thinkingLevelMap === undefined
      ? GPT5_RESPONSES_THINKING_MAP
      : model.thinkingLevelMap,
  } as T;
}

/**
 * 只在两种情况下重新套用 GPT-5 默认值：
 * 1. `id` 变了（换了模型，默认值该重算）；
 * 2. 从「非 GPT-5」变成「GPT-5」（按 id 或 name 判定），否则换了目标模型也没补上 Responses API。
 *
 * 只改 `name`（仍然是同一个 GPT-5 模型）时刻意不动手：否则「改个显示名」会重跑一遍默认值
 * 补全，把用户关掉的 reasoning / 自定义的 `thinkingLevelMap` 重新写回去。
 */
export function withModelIdDefaults<T extends ModelEntryLike>(
  prev: Pick<ModelEntryLike, "id" | "name">,
  next: T,
  providerApi = DEFAULT_PROVIDER_API,
): T {
  const idChanged = prev.id !== next.id;
  const becameGpt5 = !modelPrefersOpenAIResponses(prev) && modelPrefersOpenAIResponses(next);
  if (!idChanged && !becameGpt5) return next;
  return withGpt5ResponsesDefaults(next, providerApi);
}

/**
 * Reasoning 复选框的取值。
 *
 * 取消勾选必须写**显式 `false`**，不能写 `undefined`（旧组件的 `v || undefined` 就是
 * 这样把「用户关掉了」变成「用户没设置」，下一次 GPT-5 默认值又把它补回 `true`）。
 * 抽成函数是为了让这条语义能被 `npm test` 锁住，而不是只靠手点。
 */
export function reasoningValueFor(checked: boolean): boolean {
  return checked;
}

/**
 * 勾选 / 取消一个 input 能力：
 * - `text` 始终保留（取消时自动勾回，而不是让模型失去文本输入）；
 * - 不在已知列表里的值原样保留，一次编辑不能把它们清掉。
 */
export function toggleInputCapability(
  current: string[] | undefined,
  kind: string,
  enabled: boolean,
): string[] {
  const selected = new Set(current ?? []);
  if (enabled) selected.add(kind);
  else selected.delete(kind);
  if (!selected.has("text")) selected.add("text");
  const known = INPUT_CAPABILITIES.filter((cap) => selected.has(cap));
  const unknown = [...selected].filter((cap) => !(INPUT_CAPABILITIES as readonly string[]).includes(cap));
  return [...known, ...unknown];
}

export interface NumericFieldOptions {
  /** 下界（含）。低于它的值会被 **clamp** 到它，而不是静默丢弃。 */
  min?: number;
  /** 只保留整数部分（`Math.trunc`，不四舍五入）。 */
  integer?: boolean;
}

/**
 * 数字输入框的唯一取值口径（`NumInput` 的每一个 `onChange` 都走这里）。
 *
 * 四条规则对应四种真实输入：
 * - 空串 / 纯空白 → `undefined`，语义是「未设 / 继承」—— 这是受控输入框清除值的唯一办法；
 * - `NaN` / `Infinity` 等非法文本（粘贴、浏览器允许的 `e` / `-` 中间态）→ `undefined`；
 * - `integer` 时取整数部分（token 数没有小数）；
 * - 低于 `min` 的值 clamp 到 `min`：`contextWindow: 0` 会被 pi 整份拒绝，而静默丢弃字段会让
 *   「用户明明填了」变成「继承默认」—— clamp 是唯一能看出发生过什么的行为。
 */
export function parseNumericField(raw: string, options: NumericFieldOptions = {}): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  let value = options.integer ? Math.trunc(parsed) : parsed;
  if (options.min !== undefined && value < options.min) value = options.min;
  return value;
}

export function hasDeepseekCompat(model: ModelEntryLike): boolean {
  return model.compat?.thinkingFormat === "deepseek";
}

export function setDeepseekCompat<T extends ModelEntryLike>(model: T, enabled: boolean): T {
  if (enabled) {
    return { ...model, compat: { ...(model.compat ?? {}), ...DEEPSEEK_COMPAT } } as T;
  }
  if (!model.compat) return model;
  const rest = { ...model.compat };
  delete rest.thinkingFormat;
  delete rest.requiresReasoningContentOnAssistantMessages;
  return { ...model, compat: Object.keys(rest).length ? rest : undefined } as T;
}

/**
 * 「探测模型」成功后的默认勾选：**只勾目标 provider 里还没有的 id**。
 *
 * 旧行为是 `setSelected(new Set(d.piModels.map(m => m.id)))` —— 已存在的模型也被勾上，
 * 于是 footer 的「N selected」与「导入后实际新增的条数」对不上（`importSelected` 按 id 跳过已存在的）。
 * 一个都没有新增时返回空集合，Import 按钮保持禁用，用户不会误按一个什么都不做的按钮。
 */
export function preselectDiscoveredModels(discoveredIds: readonly string[], existingIds: readonly string[]): Set<string> {
  const existing = new Set(existingIds);
  return new Set(discoveredIds.filter((id) => typeof id === "string" && id.length > 0 && !existing.has(id)));
}
