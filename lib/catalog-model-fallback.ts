/**
 * 目录元数据的 **按 model id 兜底匹配** —— 纯模块，零 import。
 *
 * 背景（真实缺口）：`/api/models` 的 catalog 回填按 `normalizedProvider:id` 查表，
 * 自定义 / 中转 provider（`my-relay`）挂 `deepseek-v4-pro` 时匹配不到 → 无
 * `thinkingLevelMap` → UI 提供 minimal/medium，而该模型实际只支持 high/max，
 * 选中即一次注定失败的请求。
 *
 * 规则（保守优先，宁可不补也不补错）：
 * 1. 同一 id 在目录里只出现一次，或所有出现处的 `reasoning` + `thinkingLevelMap`
 *    完全一致 → 直接采用；
 * 2. 不一致时，只信「归属 provider」：归一化后 id 以 provider id 开头
 *    （`deepseek-v4-pro` → `deepseek`），或命中家族别名（kimi → moonshotai，glm → zai）；
 *    精确等于优先于前缀（`zai` 胜过 `zai-coding-cn`），同级取字典序第一个，保证确定性；
 * 3. 归属也找不到 → **跳过**（不猜）。
 *
 * 只回填 `reasoning` / `thinkingLevelMap` 这类「用户极少有意设置」的元数据；
 * `/api/models` 的修复路径**不回填** `contextWindow` / `maxTokens` —— models.json 里的窗口值
 * 可能是用户有意调小的（配合 session context budget），按 id 覆盖会把它悄悄改回去。
 * 表里同时携带 `contextWindow` / `maxTokens` / `input`，供**新建**自定义模型的向导预填
 * （`/api/models-config/catalog-defaults`）——新模型没有用户旧值可覆盖，预填是安全的。
 * 一致性判定**只看 reasoning/map**：limits 在不同 provider 下常有差异（token-plan 订阅的
 * 窗口与官方不同），若计入冲突会把本能修复的 id 也拖进「无归属则跳过」。
 *
 * 这里的家族别名是**元数据推断**，不是能力/认证判定 —— 后者永远能力驱动
 * （`lib/provider-listing.ts`），两者不要混。
 */

export interface CatalogFallbackEntry {
  provider: string;
  id: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
}

export interface CatalogModelMeta {
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
}

/** 家族 → 归属 provider（目录 id）。只列目录里真实存在、且 id 前缀对不上的家族。 */
const FAMILY_OWNERS: ReadonlyArray<readonly [string, string]> = [
  ["kimi", "moonshotai"],
  ["glm", "zai"],
];

/** 与 `app/api/models/route.ts` 的 normalizeProvider 同口径（小写 + 去连字符）。 */
function normalize(value: string): string {
  return value.toLowerCase().replace(/-/g, "");
}

function mapsEqual(
  a: Record<string, string | null> | undefined,
  b: Record<string, string | null> | undefined,
): boolean {
  if (!a || !b) return a === b || (!a && !b);
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

function metaOf(entry: CatalogFallbackEntry): CatalogModelMeta {
  return {
    ...(typeof entry.reasoning === "boolean" ? { reasoning: entry.reasoning } : {}),
    ...(entry.thinkingLevelMap ? { thinkingLevelMap: { ...entry.thinkingLevelMap } } : {}),
    ...(typeof entry.contextWindow === "number" ? { contextWindow: entry.contextWindow } : {}),
    ...(typeof entry.maxTokens === "number" ? { maxTokens: entry.maxTokens } : {}),
    ...(Array.isArray(entry.input) && entry.input.length > 0 ? { input: [...entry.input] } : {}),
  };
}

function consistent(entries: readonly CatalogFallbackEntry[]): boolean {
  const first = entries[0];
  return entries.every(
    (e) => e.reasoning === first.reasoning && mapsEqual(e.thinkingLevelMap, first.thinkingLevelMap),
  );
}

/**
 * 在一组同 id 的候选里找「归属 provider」。
 * 先按 id 前缀 / 家族别名收集候选，再按 精确 > 前缀 > 字典序 取第一个。
 */
function homeEntry(group: readonly CatalogFallbackEntry[]): CatalogFallbackEntry | undefined {
  const id = normalize(group[0].id);
  const candidates = group.filter((entry) => {
    const provider = normalize(entry.provider);
    if (id.startsWith(provider)) return true;
    return FAMILY_OWNERS.some(([family, owner]) => id.startsWith(family) && provider.startsWith(owner));
  });
  if (candidates.length === 0) return undefined;
  const sorted = [...candidates].sort((a, b) => {
    const pa = normalize(a.provider);
    const pb = normalize(b.provider);
    const exactA = FAMILY_OWNERS.some(([family, owner]) => id.startsWith(family) && pa === owner);
    const exactB = FAMILY_OWNERS.some(([family, owner]) => id.startsWith(family) && pb === owner);
    if (exactA !== exactB) return exactA ? -1 : 1;
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
  return sorted[0];
}

/**
 * 构建 id → 元数据 的兜底表。冲突且无归属的 id 不进表（调用方查不到就不回填）。
 */
export function buildCatalogIdFallback(
  entries: readonly CatalogFallbackEntry[],
): Map<string, CatalogModelMeta> {
  const groups = new Map<string, CatalogFallbackEntry[]>();
  for (const entry of entries) {
    if (!entry.id) continue;
    const group = groups.get(entry.id);
    if (group) group.push(entry);
    else groups.set(entry.id, [entry]);
  }
  const result = new Map<string, CatalogModelMeta>();
  for (const [id, group] of groups) {
    if (consistent(group)) {
      result.set(id, metaOf(group[0]));
      continue;
    }
    const home = homeEntry(group);
    if (home) result.set(id, metaOf(home));
  }
  return result;
}