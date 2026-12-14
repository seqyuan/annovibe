/**
 * 「Add provider」picker 的展示过滤 —— 纯模块，零 import。
 *
 * 与 `lib/provider-listing.ts` 的分工必须分清：那边是**能力判定**（哪些 provider 声明了
 * apiKey / OAuth 登录），由 SDK 定义驱动、永不硬编码 id（AGENTS.md 的规则，Anthropic
 * 双认证的原始 bug 就是硬编码造成的）。这里只管**展示顺序与精选**：API 返回全量，
 * picker 默认只摆用户实际会用的几家，其余靠搜索或「显示全部」触达。
 *
 * 两条底线：
 * - 已配置的 provider 不经过这里（picker 只列未配置的；已配置的在左树里始终可见/可删）；
 * - 搜索必须能命中**全量**列表，而不是只在精选里搜 —— 否则精选之外的 provider 就永远
 *   配不上了，等于把能力列表硬编码成了白名单。
 *
 * 百炼（阿里云 DashScope）不在 SDK 目录里（`qwen-token-plan*` 是 Qwen token 订阅，
 * 不是百炼按量端点），所以它是一张**预设自定义模板**卡：预填 Base URL 的探测导入。
 */

/** 精选 provider 的展示顺序。id 与 SDK 目录一致；目录里不存在的 id 会被静默跳过。 */
export const FEATURED_PROVIDER_IDS = [
  "anthropic",
  "openai",
  "google",
  "deepseek",
  "moonshotai",
  "moonshotai-cn",
  "zai",
] as const;

/** 百炼预设：OpenAI 兼容端点 + 探测导入。apiKey 由用户在探测对话框里填。 */
export const BAILIAN_PRESET = {
  providerName: "bailian",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
} as const;

export interface PickerProviderLike {
  id: string;
  displayName: string;
}

/**
 * picker 的列表过滤。
 *
 * - 有搜索词 → 在**全量**里按 displayName / id 匹配（搜索可达）；
 * - 无搜索词 + showAll → 全量（保持 API 返回顺序）；
 * - 无搜索词 + 默认 → 只按 `FEATURED_PROVIDER_IDS` 的顺序摆精选。
 *
 * 调用方负责先滤掉已配置的 provider（picker 的职责是「新增」，不是凭据管理）。
 */
export function filterPickerProviders<T extends PickerProviderLike>(
  providers: readonly T[],
  opts: { query?: string; showAll?: boolean } = {},
): T[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  if (q) {
    return providers.filter(
      (p) => p.displayName.toLowerCase().includes(q) || p.id.toLowerCase().includes(q),
    );
  }
  if (opts.showAll) return [...providers];
  const byId = new Map(providers.map((p) => [p.id, p]));
  return FEATURED_PROVIDER_IDS
    .map((id) => byId.get(id))
    .filter((p): p is T => p !== undefined);
}

/** 百炼模板卡的搜索匹配（中英文都要能搜到）。 */
export function bailianCardMatches(query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return ["bailian", "百炼", "dashscope", "aliyun", "阿里云"].some((token) => token.includes(q) || q.includes(token));
}