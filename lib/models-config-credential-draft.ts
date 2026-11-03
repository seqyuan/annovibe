/**
 * 编辑器凭据草稿里「别名 / 墓碑」的纯逻辑（零 import，客户端与服务端共用规则）。
 *
 * 两件事：
 * 1. **`modelIdFrom`**：改 model id 时，磁盘上的 model 级 `headers` 是按 id 存的，
 *    新 id 查不到就只能拿到「没有可保留的值」→ 整个 `headers` 键消失，而 header 值从不回传
 *    浏览器，丢了不可恢复。所以编辑器要随 PUT 提交 `{ [provider]: { 新id: 旧id } }`，
 *    让服务端按旧 id 取回原值。**嵌套 map 不是数组**：map 让「同一新 id 有两个来源」不可表达，
 *    与 `apiKeyFrom` 同构。
 * 2. **`apiKeyRemoved`**：`apiKey` 的语义是「空 / 缺省 = 沿用磁盘现值」，所以删掉一个已存的内联 key
 *    需要一个显式的删除通道（与 `headersRemoved` 同形）。落盘结果是**没有这个键**，不是 `""`。
 *
 * 畸形输入一律忽略（不抛、不让整份配置保存失败）：这两个键是编辑器自己的脚手架，
 * 浏览器里任何脏状态都不该阻断保存。
 */

/** `modelIdFrom` 解析结果：provider → (新 id → 旧 id)。 */
export type ModelIdAliases = Map<string, Map<string, string>>;

/** `{ [provider]: { 新id: 旧id } }`。非对象 / 空串 / 自指的条目忽略。 */
export function parseModelIdAliases(raw: unknown): ModelIdAliases {
  const aliases: ModelIdAliases = new Map();
  if (!isPlainObject(raw)) return aliases;
  for (const [providerName, entries] of Object.entries(raw)) {
    if (!isPlainObject(entries)) continue;
    const perProvider = new Map<string, string>();
    for (const [newId, oldId] of Object.entries(entries)) {
      // 自指没有意义（id 没变），空串会指向一个不存在的条目 —— 都忽略。
      if (typeof oldId !== "string") continue;
      if (!newId || !oldId || newId === oldId) continue;
      perProvider.set(newId, oldId);
    }
    if (perProvider.size > 0) aliases.set(providerName, perProvider);
  }
  return aliases;
}

/**
 * 提交前过滤：只保留「provider 还在、新 id 也在 `models[]` 里」的别名。
 *
 * 改了 id 又把那一行删掉、或者干脆删了 provider —— 别名都不该再发出去。
 */
export function modelIdAliasPayload(
  aliases: ModelIdAliases,
  providers: Record<string, { models?: Array<{ id?: string }> }> | undefined,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [providerName, perProvider] of aliases) {
    const models = providers?.[providerName]?.models;
    if (!Array.isArray(models)) continue;
    const ids = new Set(models.map((model) => (typeof model?.id === "string" ? model.id : "")).filter(Boolean));
    const kept: Record<string, string> = {};
    for (const [newId, oldId] of perProvider) {
      if (ids.has(newId)) kept[newId] = oldId;
    }
    if (Object.keys(kept).length > 0) out[providerName] = kept;
  }
  return out;
}

/** `apiKeyRemoved`：`string[]` → 集合（大小写敏感，provider 名就是 `models.json` 的键）。 */
export function parseApiKeyRemovals(raw: unknown): Set<string> {
  const removed = new Set<string>();
  if (!Array.isArray(raw)) return removed;
  for (const value of raw) {
    if (typeof value === "string" && value.length > 0) removed.add(value);
  }
  return removed;
}

/**
 * 提交前过滤：只保留「provider 还在、并且用户没有重新填 key」的墓碑。
 *
 * 先 Clear 了 key、后来又打了一个新 key —— 那不是删除，是一次替换，墓碑必须剔掉，
 * 否则服务端会先把旧值迁过来再删掉，用户刚填的 key 看起来「保存了但没生效」。
 */
export function apiKeyRemovalPayload(
  removals: Iterable<string>,
  providers: Record<string, { apiKey?: string }> | undefined,
): string[] {
  const out: string[] = [];
  for (const name of removals) {
    const provider = providers?.[name];
    if (!provider) continue;
    const typed = typeof provider.apiKey === "string" ? provider.apiKey.trim() : "";
    if (typed.length > 0) continue;
    out.push(name);
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
