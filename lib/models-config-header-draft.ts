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
 * - `headers` 在 models.json schema 里有三处（provider / `models[]` / `modelOverrides[id]`），
 *   墓碑用 `kind` 区分（缺省按 `modelId` 推断，见 `headerScopeOf()`）。三个范围**互不通用**：
 *   同一个 model id 可以同时在 `models[]` 和 `modelOverrides` 里出现，按 id 合并会串台。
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
  /**
   * `modelOverrides` 是**对象簿**（id → override）。这里只解释条目里的 `headers`，
   * 其它字段（`api` / `reasoning` / `contextWindow` …）原样透传，所以值类型是 `unknown`
   * —— 与组件侧 `ProviderEntry.modelOverrides: Record<string, unknown>` 保持可赋值。
   */
  modelOverrides?: Record<string, unknown>;
}

/** 编辑器需要的最小配置形状（`ModelsJson` 结构上满足它）。 */
export interface HeaderDraftConfig {
  providers?: Record<string, DraftProviderEntry>;
}

/** `headers` 在 models.json 里的三个位置（与 `lib/models-config-secrets.ts` 的 `kind` 同口径）。 */
export type HeaderScope = "provider" | "model" | "modelOverride";

const HEADER_SCOPES: readonly HeaderScope[] = ["provider", "model", "modelOverride"];

/**
 * 一条删除墓碑：随 `PUT /api/models-config` 提交，让服务端按键名真的把 header 删掉。
 *
 * `kind` 缺省时按 `modelId` 推断（见 `headerScopeOf()`）：不带 `modelId` = provider 级，
 * 带 `modelId` = `providers[p].models[id]` 的 model 级 —— 这正是 0.8.164 之前唯一的两种墓碑，
 * 所以不带 `kind` 的旧墓碑行为不变。`modelOverride` 必须显式写 `kind`。
 */
export interface HeaderRemoval {
  provider: string;
  /** 缺省按 `modelId` 推断：有 modelId → `"model"`，否则 `"provider"`（与 0.8.160 的服务端解析一致）。 */
  kind?: HeaderScope;
  modelId?: string;
  names: string[];
}

/**
 * 一条墓碑作用在哪一处 `headers`（推断规则的**唯一入口**）。
 *
 * 显式的合法 `kind` 优先（`provider` 级即使带了 `modelId` 也算 provider 级 —— 与服务端
 * `removalKind()` 一致）；缺省或无法识别的值一律退回「有 `modelId` 就是 model 级」的旧行为。
 * 前端与后端必须同一口径，否则「模型级删除」会被写成一整片 provider 级删除。
 */
export function headerScopeOf(removal: { kind?: HeaderScope; modelId?: string }): HeaderScope {
  const kind = typeof removal.kind === "string" ? removal.kind.trim() : "";
  if ((HEADER_SCOPES as readonly string[]).includes(kind)) return kind as HeaderScope;
  return removal.modelId ? "model" : "provider";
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

/**
 * 某个范围（provider / model / modelOverride）的墓碑名字。
 *
 * 按 `(provider, scope, modelId)` 三元组匹配：同一个 model id 的 `model` 与 `modelOverride`
 * 墓碑是两件事，不能按 id 合并。
 */
function removedNamesFor(
  removed: readonly HeaderRemoval[],
  provider: string,
  scope: HeaderScope,
  modelId: string | undefined,
): string[] {
  const names: string[] = [];
  const id = scope === "provider" ? undefined : modelId;
  for (const removal of removed) {
    if (removal.provider !== provider) continue;
    if (headerScopeOf(removal) !== scope) continue;
    if ((scope === "provider" ? undefined : removal.modelId ?? undefined) !== id) continue;
    for (const name of removal.names ?? []) names.push(name);
  }
  return names;
}

/**
 * 某个范围的 `headers` 容器，以及**该条目本身是否存在**。
 *
 * `found: false` 表示墓碑无处可删（`models[]` 里没有这个 id / `modelOverrides` 里没有这个 key）
 * —— 调用方据此把整条墓碑丢弃，别让「已删掉的条目」继续占着 `headersRemoved`。
 */
function scopeTarget(
  provider: DraftProviderEntry,
  scope: HeaderScope,
  modelId: string | undefined,
): { found: boolean; headers?: HeaderMap } {
  if (scope === "provider") return { found: true, headers: provider.headers };
  if (!modelId) return { found: false };
  if (scope === "model") {
    const model = modelsById(provider).get(modelId);
    return model ? { found: true, headers: model.headers } : { found: false };
  }
  const overrides = provider.modelOverrides;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return { found: false };
  if (!Object.prototype.hasOwnProperty.call(overrides, modelId)) return { found: false };
  const override = overrides[modelId];
  if (!override || typeof override !== "object" || Array.isArray(override)) return { found: true };
  return { found: true, headers: (override as { headers?: HeaderMap }).headers };
}

/** 一个非数组对象（`modelOverrides` 的条目）。 */
function isOverrideEntry(value: unknown): value is { headers?: HeaderMap } & Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * 保存成功后把编辑器状态里的明文凭据（`apiKey` + 三处 `headers` 的值）清空。
 *
 * `baseline` 是保存前的磁盘基线（`savedSnapshotRef`，已脱敏），用来判断某个 header 名
 * 是不是「磁盘上本来就有」—— 只有这样的行才允许以空值留在编辑器里。
 * `aliases` 是重命名映射（`新名 → 磁盘旧名`），否则刚改名的 provider 拿不到基线里的 header。
 * `removed` 是本次提交的墓碑：这些名字保存后已不在磁盘上，不能再从基线补回编辑器。
 * `modelAliases` 是「provider → (新 model id → 旧 model id)」：改了 id 的行，基线里只有旧 id
 * 的条目，不按别名找回来，那一行的 header 行会在保存后整片消失（磁盘上其实还在）。
 *
 * 三处 `headers`（provider / `models[]` / `modelOverrides[id]`）各用**自己范围**的墓碑，
 * 同一个 `modelId` 在 `models[]` 与 `modelOverrides` 里各有一份时不会互相影响。
 */
export function blankSecretsForBaseline<T extends HeaderDraftConfig>(
  config: T,
  baseline: HeaderDraftConfig,
  aliases: Record<string, string> = {},
  removed: readonly HeaderRemoval[] = [],
  modelAliases: Record<string, Record<string, string>> = {},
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
      removedNamesFor(removed, name, "provider", undefined),
    );
    if (headers) next.headers = headers;
    else delete next.headers;
    if (Array.isArray(provider.models)) {
      // 基线按 id 配对（服务端 sanitize 会滤掉空 id 的模型，下标不一定对齐）。
      const storedModels = modelsById(storedProvider);
      const perProviderAliases = modelAliases[name] ?? {};
      next.models = provider.models.map((model) => {
        if (!model || typeof model !== "object" || Array.isArray(model)) return model;
        const id = typeof model.id === "string" ? model.id : "";
        const storedModel = id
          ? (storedModels.get(id) ?? storedModels.get(perProviderAliases[id] ?? ""))
          : undefined;
        const modelHeaders = blankedHeaders(
          model.headers,
          storedModel?.headers,
          removedNamesFor(removed, name, "model", id || undefined),
        );
        if (modelHeaders) return { ...model, headers: modelHeaders };
        const rest: DraftModelEntry = { ...model };
        delete rest.headers;
        return rest;
      });
    }
    // modelOverrides 是对象簿：只清 `headers` 的值，其它字段（api / reasoning / limits …）
    // 必须原样保留 —— 它们才是覆盖条目的主体，这里不解释、不增删。
    const overrides = provider.modelOverrides;
    if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
      const storedOverrides = storedProvider?.modelOverrides;
      const nextOverrides: Record<string, unknown> = {};
      for (const [overrideId, override] of Object.entries(overrides)) {
        if (!isOverrideEntry(override)) {
          nextOverrides[overrideId] = override;
          continue;
        }
        const storedOverride = storedOverrides && typeof storedOverrides === "object" && !Array.isArray(storedOverrides)
          ? storedOverrides[overrideId]
          : undefined;
        const overrideHeaders = blankedHeaders(
          override.headers,
          isOverrideEntry(storedOverride) ? storedOverride.headers : undefined,
          removedNamesFor(removed, name, "modelOverride", overrideId),
        );
        if (overrideHeaders) {
          nextOverrides[overrideId] = { ...override, headers: overrideHeaders };
          continue;
        }
        // headers 清空 → 删键，条目本身留下（删条目是「移除这个 key」，与墓碑无关）。
        const rest: { headers?: HeaderMap } & Record<string, unknown> = { ...override };
        delete rest.headers;
        nextOverrides[overrideId] = rest;
      }
      next.modelOverrides = nextOverrides;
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
 * 去重按 `(provider, scope, modelId)` 三元组：同一个 `modelId` 在 `models[]` 与
 * `modelOverrides` 里可以同时存在，只按 id 合并会让两处墓碑串台。返回条目的 `kind` 已规范化。
 */
export function addHeaderRemoval(
  removals: readonly HeaderRemoval[],
  provider: string,
  modelId: string | undefined,
  name: string,
  kind?: HeaderScope,
): HeaderRemoval[] {
  const needle = name.trim().toLowerCase();
  if (!needle) return [...removals];
  const scope = headerScopeOf({ kind, modelId });
  // provider 级墓碑不带 modelId（服务端会忽略它，留着只会让载荷多一份噪音）。
  const id = scope === "provider" ? undefined : modelId;
  const index = removals.findIndex((removal) => (
    removal.provider === provider
    && headerScopeOf(removal) === scope
    && (scope === "provider" ? undefined : removal.modelId ?? undefined) === id
  ));
  if (index === -1) {
    return [...removals, { provider, kind: scope, ...(id ? { modelId: id } : {}), names: [name.trim()] }];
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
 * - provider / model / override 条目本身已不存在（provider 删了、model 删了、override key 删了）
 *   → 整条丢（没有可删的 headers）；
 * - 某个名字当前又出现在**对应范围**的 headers 里（用户手打回来了）→ 从 names 里剔掉，
 *   否则服务端「先合并再删除」会把刚写回的值删掉；
 * - model / modelOverride 级没有 `modelId`（无处可删）→ 整条丢；
 * - names 为空 → 整条丢。
 *
 * 输出只在 `modelOverride` 时带显式 `kind`：provider / model 两级可由 `modelId` 推断，
 * 省略后载荷与 0.8.164 完全一致。
 */
export function headerRemovalPayload(
  config: HeaderDraftConfig,
  removals: readonly HeaderRemoval[],
): HeaderRemoval[] {
  const out: HeaderRemoval[] = [];
  for (const removal of removals) {
    const provider = config.providers?.[removal.provider];
    if (!provider || typeof provider !== "object") continue;
    const scope = headerScopeOf(removal);
    const modelId = scope === "provider" ? undefined : removal.modelId?.trim() || undefined;
    // model / modelOverride 级没有 id 就无处可删（服务端同样丢弃这类墓碑）。
    if (scope !== "provider" && !modelId) continue;
    const target = scopeTarget(provider, scope, modelId);
    if (!target.found) continue;
    const names = (removal.names ?? []).filter((name) => {
      const needle = typeof name === "string" ? name.trim() : "";
      if (!needle) return false;
      return !hasName(target.headers, needle);
    });
    if (names.length === 0) continue;
    out.push({
      provider: removal.provider,
      ...(scope === "modelOverride" ? { kind: scope } : {}),
      ...(modelId ? { modelId } : {}),
      names,
    });
  }
  return out;
}
