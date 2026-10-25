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
    reasoning: model.reasoning ?? true,
    thinkingLevelMap: model.thinkingLevelMap ?? GPT5_RESPONSES_THINKING_MAP,
  } as T;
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
