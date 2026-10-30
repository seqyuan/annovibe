/**
 * 模型菜单的搜索过滤（纯函数）。
 *
 * 从 `components/ComposerModelMenu.tsx` 里抽出来，好让「只匹配模型名与 id、
 * **不**匹配 provider」这条语义能被单测钉住：provider 是分组标题，已经在屏幕上
 * 显示出来了，再让它参与匹配会让「anthropic」这类查询把整组都选中。
 */
export interface ModelFilterOption {
  /** 展示名。 */
  name: string;
  /** 模型 id。 */
  modelId: string;
}

export interface ModelFilterGroup<T extends ModelFilterOption> {
  provider: string;
  options: T[];
}

/**
 * 过滤后按 provider 分组，空组直接丢弃。
 *
 * - 空 query（或只有空白）：**原样返回**入参数组（同一引用），调用方放在
 *   `useMemo` 里时不会因为「没过滤」也产生新数组而触发下游重渲染；
 * - 大小写不敏感，子串匹配；
 * - 不匹配 provider，只看 `name` / `modelId`。
 */
export function filterModelGroups<T extends ModelFilterOption>(
  groups: ModelFilterGroup<T>[],
  query: string,
): ModelFilterGroup<T>[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return groups;
  return groups
    .map((group) => ({
      provider: group.provider,
      options: group.options.filter((option) =>
        option.name.toLowerCase().includes(normalized)
        || option.modelId.toLowerCase().includes(normalized)),
    }))
    .filter((group) => group.options.length > 0);
}
