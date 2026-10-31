/**
 * models.json 编辑器里「headers 草稿 ⇄ 磁盘基线」之间的纯逻辑。
 *
 * 背景：凭据是写-only（见 `lib/models-config-secrets.ts`），`GET /api/models-config` 只回传
 * `headers` 的**键**，值一律是 `""`。于是编辑器必须自己回答三个问题：
 * 1. 保存成功后，哪些 header 行还该留在编辑器里？（`blankedHeaders`）
 * 2. 保存成功后，哪些行已经被用户删掉、不能再从基线「复活」？（`blankedHeaders` 的墓碑参数）
 * 3. 发出去之前，哪些「空值」不能当凭据发送？（`stripEmptyHeaderValues`）
 *
 * 这些判断原本写在 `components/ModelsConfig.tsx` 里，而 `npm test` 只跑 `lib/**`，
 * 所以「保存完立刻 dirty / 删掉的 header 又回来了」这类最容易出错的逻辑没有任何覆盖。
 * 搬到这里之后只用最小本地类型（不 import 组件、不 import SDK），能被单测直接跑。
 *
 * 约定：
 * - 名字一律**大小写不敏感**地比较（服务端 `headersRemoved` 也是这个口径，HTTP 头本身也不区分大小写），
 *   但保留用户输入/基线的原始大小写。
 * - 墓碑（`HeaderRemoval`）只在「该范围内当前确实没有这个名字」时生效：删掉一行后又手打回同样的名字，
 *   墓碑自动失效，不会把刚写回来的值删掉。
 */

/** 一组请求头（值可能是脱敏后的 `""`）。 */
export interface HeaderMap {
  [name: string]: string;
}

/** 编辑器需要的最小 model 条目形状（`models[]`）。 */
interface DraftModelEntry {
  id?: string;
  headers?: HeaderMap;
}

/** 编辑器需要的最小 provider 条目形状。 */
interface DraftProviderEntry {
  apiKey?: string;
  headers?: HeaderMap;
  models?: DraftModelEntry[];
}

/** 编辑器需要的最小配置形状（`ModelsJson` 结构上满足它）。 */
export interface HeaderDraftConfig {
  providers?: Record<string, DraftProviderEntry>;
}

/**
 * 一条删除墓碑：随 `PUT /api/models-config` 提交，让服务端按键名真的把 header 删掉。
 *
 * 不带 `modelId` = provider 级；带 `modelId` = `providers[p].models[id]` 的 model 级。
 */
export interface HeaderRemoval {
  provider: string;
  modelId?: string;
  names: string[];
}

function hasName(headers: HeaderMap | undefined, name: string): boolean {
  const needle = name.trim().toLowerCase();
  if (!needle || !headers) return false;
  return Object.keys(headers).some((key) => key.trim().toLowerCase() === needle);
}

/**
 * 生效的墓碑名字（小写）：只保留「当前 headers 里确实没有」的那些。
 *
 * 用「当前没有」而不是「墓碑被显式撤销」作为判据，是因为编辑器的行状态是本地自增 uid 的，
 * 用户删掉再手打回同名行时没有任何事件可以可靠地撤销墓碑；按存在性判断既简单又不会误删。
 */
function activeRemovedNames(headers: HeaderMap | undefined, names: Iterable<string> | undefined): Set<string> {
  const active = new Set<string>();
  if (!names) return active;
  for (const name of names) {
    const needle = typeof name === "string" ? name.trim().toLowerCase() : "";
    if (!needle) continue;
    if (!hasName(headers, needle)) active.add(needle);
  }
  return active;
}

/**
 * 保存成功后编辑器里该保留哪些 header 行（值一律 `""`，与 GET 的脱敏形态一致）。
 *
 * 保留集 = 基线里本来就有的 key（去掉墓碑）∪ 本次填了非空值的 key。
 * - 只填了名字没填值的行不会被 `mergeHeaders` 落盘（没有磁盘原值可沿用），算进来会让编辑器
 *   一保存完就判成 dirty；
 * - 被用户删掉的行若仍在基线里，服务端会「按名恢复」到磁盘，所以要用墓碑把它排除，
 *   否则编辑器里会立刻「复活」一行 —— 与磁盘和用户的意图都不一致。
 *
 * 磁盘上存在空值 header（已经半损坏的 models.json）时这里会把它保留成 `""`，而服务端的
 * `mergeHeaders` 会把它丢掉 → 保存后仍可能 dirty 一次。这是既有行为（磁盘本来就没有可保留的值），
 * 编辑器会在下一次保存后收敛。
 */
export function blankedHeaders(
  headers: HeaderMap | undefined,
  baselineHeaders: HeaderMap | undefined,
  removedNames?: Iterable<string>,
): HeaderMap | undefined {
  const removed = activeRemovedNames(headers, removedNames);
  const kept: HeaderMap = {};
  for (const key of Object.keys(baselineHeaders ?? {})) {
    if (!key.trim()) continue;
    if (removed.has(key.trim().toLowerCase())) continue;
    kept[key] = "";
  }
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (!key.trim()) continue;
    if (!(typeof value === "string" && value.trim().length > 0)) continue;
    // 本次真的写了值（服务端已落盘），保留一行空值即可。
    kept[key] = "";
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * `models[]` 按 id 建索引，**同 id 后者胜**。
 *
 * 服务端 `mergeModelEntries` 用 `storedById.set()` 遍历（后者覆盖前者），编辑器必须同序，
 * 否则重复 id 时编辑器显示 A 组 header、磁盘实际是 B 组，保存后还会立刻 dirty。
 */
function modelsById(provider: DraftProviderEntry | undefined): Map<string, DraftModelEntry> {
  const map = new Map<string, DraftModelEntry>();
  for (const model of provider?.models ?? []) {
    if (model && typeof model === "object" && typeof model.id === "string") map.set(model.id, model);
  }
  return map;
}

/** 找 provider 在基线里的条目：先同名，再用重命名别名（与服务端 `storedProvider()` 同序）。 */
function storedProviderEntry(
  baseline: HeaderDraftConfig,
  name: string,
  renamedFrom: string | undefined,
): DraftProviderEntry | undefined {
  const direct = baseline.providers?.[name];
  if (direct) return direct;
  if (renamedFrom) return baseline.providers?.[renamedFrom];
  return undefined;
}

/** 某个范围（provider 级或 model 级）的墓碑名字。 */
function removedNamesFor(
  removed: readonly HeaderRemoval[],
  provider: string,
  modelId: string | undefined,
): string[] {
  const names: string[] = [];
  for (const removal of removed) {
    if (removal.provider !== provider) continue;
    if ((removal.modelId ?? undefined) !== (modelId ?? undefined)) continue;
    for (const name of removal.names ?? []) names.push(name);
  }
  return names;
}

/**
 * 保存成功后把编辑器状态里的明文凭据（`apiKey` + 两级 `headers` 的值）清空。
 *
 * `baseline` 是保存前的磁盘基线（`savedSnapshotRef`，已脱敏），用来判断某个 header 名
 * 是不是「磁盘上本来就有」—— 只有这样的行才允许以空值留在编辑器里。
 * `aliases` 是重命名映射（`新名 → 磁盘旧名`），否则刚改名的 provider 拿不到基线里的 header。
 * `removed` 是本次提交的墓碑：这些名字保存后已不在磁盘上，不能再从基线补回编辑器。
 */
export function blankSecretsForBaseline<T extends HeaderDraftConfig>(
  config: T,
  baseline: HeaderDraftConfig,
  aliases: Record<string, string> = {},
  removed: readonly HeaderRemoval[] = [],
): T {
  const entries = Object.entries(config.providers ?? {});
  if (entries.length === 0) return config;
  const providers = Object.fromEntries(entries.map(([name, provider]) => {
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) return [name, provider];
    const storedProvider = storedProviderEntry(baseline, name, aliases[name]);
    const next: DraftProviderEntry = { ...provider, apiKey: "" };
    const headers = blankedHeaders(
      provider.headers,
      storedProvider?.headers,
      removedNamesFor(removed, name, undefined),
    );
    if (headers) next.headers = headers;
    else delete next.headers;
    if (Array.isArray(provider.models)) {
      // 基线按 id 配对（服务端 sanitize 会滤掉空 id 的模型，下标不一定对齐）。
      const storedModels = modelsById(storedProvider);
      next.models = provider.models.map((model) => {
        if (!model || typeof model !== "object" || Array.isArray(model)) return model;
        const id = typeof model.id === "string" ? model.id : "";
        const storedModel = id ? storedModels.get(id) : undefined;
        const modelHeaders = blankedHeaders(
          model.headers,
          storedModel?.headers,
          removedNamesFor(removed, name, id || undefined),
        );
        if (modelHeaders) return { ...model, headers: modelHeaders };
        const rest: DraftModelEntry = { ...model };
        delete rest.headers;
        return rest;
      });
    }
    return [name, next];
  }));
  return { ...config, providers } as T;
}

/**
 * 去掉值为空的 `headers`。
 *
 * 凭据是写-only：GET 回来的值恒为空，而空值不等于「没声明」—— 当作凭据发出去会让服务端
 * （以及实际请求）拿一个空 header 去试认证。临时配置里丢掉这些键，才不会凭空多出空 header。
 *
 * 空对象（`headers: {}`）也算「没声明」：键要一并删掉（`"headers": {}` 与缺省完全等价），
 * 免得 test / discover 载荷里多出一份无意义的噪音。
 */
export function stripEmptyHeaderValues<T extends { headers?: HeaderMap }>(entry: T): T {
  if (!entry.headers) return entry;
  const entries = Object.entries(entry.headers);
  const kept = entries.filter(([, value]) => typeof value === "string" && value.trim().length > 0);
  // 全保留且非空 → 原样返回同一个对象（保持引用不变，调用方的 memo 不受影响）。
  if (kept.length > 0 && kept.length === entries.length) return entry;
  const next = { ...entry };
  if (kept.length > 0) next.headers = Object.fromEntries(kept);
  else delete next.headers;
  return next;
}

/**
 * 记一条删除墓碑（同一范围内同名只记一次，大小写不敏感）。
 *
 * 调用方只在「这个名字在基线里存在」时调用（新增后又删掉的空行磁盘上从没出现过，不必记）。
 */
export function addHeaderRemoval(
  removals: readonly HeaderRemoval[],
  provider: string,
  modelId: string | undefined,
  name: string,
): HeaderRemoval[] {
  const needle = name.trim().toLowerCase();
  if (!needle) return [...removals];
  const index = removals.findIndex((removal) => (
    removal.provider === provider && (removal.modelId ?? undefined) === (modelId ?? undefined)
  ));
  if (index === -1) {
    return [...removals, { provider, ...(modelId ? { modelId } : {}), names: [name.trim()] }];
  }
  const target = removals[index];
  if (target.names.some((existing) => existing.trim().toLowerCase() === needle)) return [...removals];
  const next = [...removals];
  next[index] = { ...target, names: [...target.names, name.trim()] };
  return next;
}

/**
 * 把墓碑聚合成 `PUT /api/models-config` 的 `headersRemoved` 载荷。
 *
 * 只提交仍然有意义的部分：
 * - provider / model 已被删掉 → 整条丢；
 * - 某个名字当前又出现在该范围的 headers 里（用户手打回来了）→ 从 names 里剔掉，
 *   否则服务端「先合并再删除」会把刚写回的值删掉；
 * - names 为空 → 整条丢。
 */
export function headerRemovalPayload(
  config: HeaderDraftConfig,
  removals: readonly HeaderRemoval[],
): HeaderRemoval[] {
  const out: HeaderRemoval[] = [];
  for (const removal of removals) {
    const provider = config.providers?.[removal.provider];
    if (!provider) continue;
    const headers = removal.modelId
      ? modelsById(provider).get(removal.modelId)?.headers
      : provider.headers;
    const names = (removal.names ?? []).filter((name) => {
      const needle = typeof name === "string" ? name.trim() : "";
      if (!needle) return false;
      return !hasName(headers, needle);
    });
    if (names.length === 0) continue;
    out.push({ provider: removal.provider, ...(removal.modelId ? { modelId: removal.modelId } : {}), names });
  }
  return out;
}
