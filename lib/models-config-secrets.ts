/**
 * models.json 里 provider 凭据的「写-only」语义。
 *
 * 目标：`GET /api/models-config` 之后浏览器再也拿不到任何凭据片段，而编辑器照常保存。
 * 按 SDK 的 models.json schema（`dist/core/model-config.js`），凭据字段有两类：
 * - `apiKey`：provider 级，写法可以是字面量 / `$ENV_VAR` / `!shell-command`；
 * - `headers`：**值**与 `apiKey` 同语义（SDK 原文 “Request headers. Values resolve like apiKey.”），
 *   并且出现在 **provider**、**models[]**、**modelOverrides[]** 三处。
 *
 * 三条规则支撑这个闭环：
 * - 读方向 `redactModelsConfigSecrets()` 把 provider 的 `apiKey` 与三处 `headers` 的**值**
 *   换成 `""`（键与数量保留），并用 `apiKeyConfigured` / `headersConfigured` /
 *   `headersConfiguredProvider` 告诉 UI「磁盘上有凭据」—— 只回答是/否，不回显内容。
 * - 写方向 `mergeModelsConfigSecrets()` 在落盘前把「空字符串 / 缺省 / 非字符串」的凭据值
 *   按名字还原成磁盘上的原值：`apiKey` 整条恢复，`headers` 逐 key 合并；
 *   `next.apiKeyFrom[新名] = 旧名` 让重命名 provider 也能把凭据迁过去；
 *   `next.headersRemoved` 是唯一的删除通道（省略 ≠ 删除，见 `applyHeaderRemovals`）。
 * - 落盘前删掉所有 UI 专用键（`apiKeyFrom` / `headersRemoved` / `apiKeyConfigured` /
 *   `headersConfigured` / `headersConfiguredProvider` / `configError`），它们只活在一次
 *   GET→PUT 的载荷里，不属于 models.json schema。
 *
 * 纯函数、无依赖，`npm test` 能直接跑（不 import SDK，也不碰文件系统）。
 */

// 带扩展名的相对 import：`npm test` 用 `node --experimental-strip-types` 直接跑 `.mjs`，
// 那种加载方式要求相对路径带扩展名（`allowImportingTsExtensions` 已开，webpack 也接受）。
import {
  parseApiKeyRemovals,
  parseModelIdAliases,
} from "./models-config-credential-draft.ts";

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * 是否算「已配置」：任何非空白字符串都算。`apiKey` 与 `headers` 的值共用这一条判定。
 *
 * 刻意不区分字面量 / `$ENV_VAR` / `!shell-command`：判断「配没配」对 `!cmd` 也要给 true，
 * 但无论哪种形式都**不**回显内容 —— 命令里可能嵌着 token，截断展示同样是泄露。
 */
export function isSecretConfigured(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** 过渡期的旧名字（语义早已覆盖 `headers` 的值，保留导出避免调用点全改）。 */
export const isApiKeyConfigured = isSecretConfigured;

/**
 * UI 专用键：只出现在 GET/PUT 的载荷里，绝不能落进 models.json。
 *
 * `apiKeyFrom` 是 PUT 方向的重命名别名，另外三个是 GET 方向的状态位（浏览器可能把整份
 * 响应对象原样 PUT 回来）。`configError` 同理：它是 GET 的降级提示，不是配置字段。
 */
const UI_ONLY_KEYS = [
  "apiKeyFrom",
  "modelIdFrom",
  "apiKeyRemoved",
  "headersRemoved",
  "apiKeyConfigured",
  "headersConfigured",
  "headersConfiguredProvider",
  "configError",
  "configNotice",
] as const;

function stripUiOnlyKeys(config: JsonObject): JsonObject {
  let out = config;
  for (const key of UI_ONLY_KEYS) {
    if (!(key in out)) continue;
    if (out === config) out = { ...config };
    delete out[key];
  }
  return out;
}

/**
 * 脱敏一组 headers 的值：键与数量保留，值一律 `""`。
 *
 * 非对象（损坏的配置）也换成 `{}`，宁可丢形状也不把未知内容透传给浏览器。
 */
function redactHeaders(headers: unknown): { headers?: JsonObject; configured: boolean } {
  if (headers === undefined) return { configured: false };
  if (!isPlainObject(headers)) return { headers: {}, configured: false };
  const redacted: JsonObject = {};
  let configured = false;
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = "";
    if (isSecretConfigured(value)) configured = true;
  }
  return { headers: redacted, configured };
}

/** 脱敏单个 model / modelOverride 条目里的 `headers`。 */
function redactModelEntry(entry: unknown): { entry: unknown; configured: boolean } {
  if (!isPlainObject(entry) || !("headers" in entry)) return { entry, configured: false };
  const { headers, configured } = redactHeaders(entry.headers);
  return { entry: { ...entry, headers }, configured };
}

/**
 * 读方向：脱敏 + 报告「哪些 provider 有凭据」。
 *
 * 返回的 `config` 里每个对象型 provider 的 `apiKey` 都是 `""`，provider / models[] /
 * modelOverrides[] 三处 `headers` 的值同样都是 `""`（键保留，语义明确是「有值但不给你」）；
 * `apiKeyConfigured` / `headersConfigured` / `headersConfiguredProvider` 只给布尔值。
 * 非对象 provider 原样返回，交给 UI 报错。
 *
 * 两个 header 布尔表的区别：`headersConfigured` 是「provider **或** 它任一 model 有值」
 * （历史字段，向后兼容），`headersConfiguredProvider` 只算 provider 级 `headers` ——
 * provider 详情的输入框只能拿后者当「值已保存」的依据，否则「只有 model 级 header」的
 * provider 会让 provider 级的空行显示成「已保存」。
 */
export function redactModelsConfigSecrets(data: unknown): {
  config: JsonObject;
  apiKeyConfigured: Record<string, boolean>;
  /** @deprecated 「provider 或其任一 model 有 header」的 OR；provider 级判断请用 `headersConfiguredProvider`。 */
  headersConfigured: Record<string, boolean>;
  headersConfiguredProvider: Record<string, boolean>;
} {
  if (!isPlainObject(data)) {
    return {
      config: { providers: {} },
      apiKeyConfigured: {},
      headersConfigured: {},
      headersConfiguredProvider: {},
    };
  }
  const providers = isPlainObject(data.providers) ? data.providers : {};
  const apiKeyConfigured: Record<string, boolean> = {};
  const headersConfigured: Record<string, boolean> = {};
  const headersConfiguredProvider: Record<string, boolean> = {};
  const redacted: JsonObject = {};
  for (const [name, provider] of Object.entries(providers)) {
    if (!isPlainObject(provider)) {
      redacted[name] = provider;
      continue;
    }
    apiKeyConfigured[name] = isSecretConfigured(provider.apiKey);
    const providerLevel = redactHeaders(provider.headers);
    // 该 provider 或其任一模型有非空 header 值 → true（UI 只需要一个是/否）。
    let anyHeader = providerLevel.configured;
    const next: JsonObject = { ...provider, apiKey: "" };
    if (providerLevel.headers !== undefined) next.headers = providerLevel.headers;

    if (Array.isArray(provider.models)) {
      next.models = provider.models.map((model) => {
        const result = redactModelEntry(model);
        if (result.configured) anyHeader = true;
        return result.entry;
      });
    }
    if (isPlainObject(provider.modelOverrides)) {
      const overrides: JsonObject = {};
      for (const [id, override] of Object.entries(provider.modelOverrides)) {
        const result = redactModelEntry(override);
        if (result.configured) anyHeader = true;
        overrides[id] = result.entry;
      }
      next.modelOverrides = overrides;
    }
    headersConfigured[name] = anyHeader;
    headersConfiguredProvider[name] = providerLevel.configured;
    redacted[name] = next;
  }
  return {
    config: { ...data, providers: redacted },
    apiKeyConfigured,
    headersConfigured,
    headersConfiguredProvider,
  };
}

/** 只保留值是非空字符串的 header（空值会被 SDK 当成「解析失败」）。 */
function configuredHeaderValues(headers: unknown): Record<string, string> | undefined {
  if (!isPlainObject(headers)) return undefined;
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string" && value.trim()) kept[key] = value;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * 写方向：合并一组 headers。
 *
 * 逐 key 合并，不是整组替换：
 * - 值是非空字符串 → 覆盖（`trim()` 掉粘贴带进来的空白）；
 * - 空字符串 / 缺省 / 非字符串 → 按 header 名从磁盘原值恢复，磁盘上也没有就丢掉这条；
 * - `next` 里没写的 header 视为「未编辑」，同样从磁盘恢复 ——
 *   这条保护的是手改 models.json 的人（一次从编辑器保存不会洗掉手工加的头）。
 *   因此「删除」不能靠省略表达，必须走顶层 `headersRemoved` 墓碑（见 `applyHeaderRemovals`）。
 *
 * 结果没有任何有效值时返回 `undefined`，调用方据此删掉整个 `headers` 键
 * （不落盘 `""` 这种半配置状态）。
 */
function mergeHeaders(incoming: unknown, stored: unknown): JsonObject | undefined {
  const incomingHeaders = isPlainObject(incoming) ? incoming : {};
  const storedHeaders = isPlainObject(stored) ? stored : {};

  // HTTP 头名大小写不敏感：`authorization` 与 `Authorization` 是同一个头。
  // 按小写名建索引，incoming 的拼写胜出（用户可能在改大小写），磁盘上的旧拼写随之丢弃——
  // 否则会落盘出两个只差大小写的认证头，一次请求带两份凭据。
  const storedByLower = new Map<string, { name: string; value: unknown }>();
  for (const [name, value] of Object.entries(storedHeaders)) {
    storedByLower.set(name.toLowerCase(), { name, value });
  }

  const merged: JsonObject = {};
  const replaced = new Set<string>();
  for (const [key, value] of Object.entries(incomingHeaders)) {
    const lower = key.toLowerCase();
    const previous = storedByLower.get(lower);
    if (previous) replaced.add(lower);
    if (isSecretConfigured(value)) {
      merged[key] = (value as string).trim();
      continue;
    }
    if (isSecretConfigured(previous?.value)) merged[key] = previous!.value as string;
  }
  for (const [lower, entry] of storedByLower) {
    if (replaced.has(lower)) continue;
    if (isSecretConfigured(entry.value)) merged[entry.name] = entry.value as string;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/** 合并一个 model / modelOverride 条目：只有 `headers` 需要凭据语义。 */
function mergeModelSecrets(model: JsonObject, stored: JsonObject | undefined): JsonObject {
  const merged = mergeHeaders(model.headers, stored?.headers);
  if (merged === undefined && !("headers" in model)) return model;
  const rest: JsonObject = { ...model };
  delete rest.headers;
  return merged === undefined ? rest : { ...rest, headers: merged };
}

/**
 * 墓碑指向哪个 `headers` 位置。
 *
 * `headers` 在 models.json schema 里有三处（见文件头注释），三者的删除路径互不相同：
 * `providers[p].headers` / `providers[p].models[id].headers` /
 * `providers[p].modelOverrides[id].headers`。
 */
type HeaderRemovalKind = "provider" | "model" | "modelOverride";

const HEADER_REMOVAL_KINDS: readonly HeaderRemovalKind[] = ["provider", "model", "modelOverride"];

/**
 * `headersRemoved` 的一条墓碑。
 *
 * 形状（`PUT /api/models-config` 载荷里的顶层数组）：
 * ```jsonc
 * // provider 级：删掉 provider.headers 里的这些名字
 * { "provider": "zenmux", "kind": "provider", "names": ["Authorization"] }
 * // model 级：删掉 providers[p].models[<id>].headers 里的这些名字
 * { "provider": "zenmux", "kind": "model", "modelId": "glm-4", "names": ["x-api-key"] }
 * // override 级：删掉 providers[p].modelOverrides[<id>].headers 里的这些名字
 * { "provider": "zenmux", "kind": "modelOverride", "modelId": "glm-4", "names": ["x-tenant"] }
 * ```
 *
 * `kind` 是可选的向后兼容字段：缺省时按 `modelId` 推断（有 → `"model"`，没有 → `"provider"`），
 * 这正是 0.8.158 之前唯一的两种墓碑。`modelOverride` 必须显式写 `kind` ——
 * 同一个 `modelId` 在 `models[]` 和 `modelOverrides` 里可以同时存在，靠推断分不开。
 *
 * 为什么要有墓碑：`mergeHeaders()` 的默认语义是「省略 = 未编辑，沿用磁盘原值」，
 * 所以「`next` 里没有这个 key」不能再同时表示「删除」。墓碑把删除意图显式写出来，
 * 两条语义（保护手改配置 vs 编辑器删掉一行）就不再冲突。
 * 删除按**大小写不敏感**的名字匹配（与 `buildDiscoveryHeaders` 的口径一致）。
 */
interface HeaderRemoval {
  provider: string;
  /** 缺省按 `modelId` 推断（有 → `model`，没有 → `provider`）。 */
  kind?: HeaderRemovalKind;
  /** `kind` 为 `model` / `modelOverride` 时要删的条目 id。 */
  modelId?: string;
  names: string[];
}

/**
 * 决定一条墓碑的作用位置。
 *
 * 显式的合法 `kind` 优先（`kind: "provider"` 时即使带了 `modelId` 也按 provider 级删）；
 * 缺省或无法识别的 `kind` 一律退回「有 `modelId` 就是 model 级」的旧行为 ——
 * 客户端可能把同一份墓碑多送几次，宁可沿用老语义也不要整条丢弃。
 */
function removalKind(entry: JsonObject, modelId: string): HeaderRemovalKind {
  const kind = typeof entry.kind === "string" ? entry.kind.trim() : "";
  if ((HEADER_REMOVAL_KINDS as readonly string[]).includes(kind)) return kind as HeaderRemovalKind;
  return modelId ? "model" : "provider";
}

/** 解析并清洗墓碑数组（畸形条目直接忽略，绝不报错）。 */
function parseHeaderRemovals(value: unknown): HeaderRemoval[] {
  if (!Array.isArray(value)) return [];
  const removals: HeaderRemoval[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const provider = typeof entry.provider === "string" ? entry.provider.trim() : "";
    if (!provider) continue;
    const names = Array.isArray(entry.names)
      ? entry.names
          .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
          .map((name) => name.trim())
      : [];
    if (names.length === 0) continue;
    const modelId = typeof entry.modelId === "string" ? entry.modelId.trim() : "";
    const kind = removalKind(entry, modelId);
    // model / modelOverride 级没有 id 就无处可删；provider 级不需要 id。
    if (kind !== "provider" && !modelId) continue;
    removals.push(kind === "provider" ? { provider, kind, names } : { provider, kind, modelId, names });
  }
  return removals;
}

/** 删掉一组 header 名（大小写不敏感）；删空时返回 `undefined`，调用方据此整键删除。 */
function withoutHeaderNames(headers: unknown, lowerNames: Set<string>): JsonObject | undefined {
  if (!isPlainObject(headers)) return undefined;
  const kept: JsonObject = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!lowerNames.has(key.toLowerCase())) kept[key] = value;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * 在合并之后应用墓碑：这是「编辑器删掉一行 → 保存后真的不再发送」的唯一路径。
 *
 * 删不存在的名字 / 不存在的 provider / 不匹配的 model id 都是 no-op（不报错）：
 * 客户端可能把同一份墓碑多送几次，也可能在同一请求里改了 provider 名。
 * 重复 model id 时遍历全部命中条目一起删（删除语义下“都删掉”比“只删最后一个”安全）。
 *
 * `kind` 决定落在哪一处 `headers`：provider 级 / `models[]` 条目 / `modelOverrides[id]` 条目。
 * `modelOverrides` 是**对象簿**（id → override），所以 override 级是按 key 取值、删完 headers
 * 后条目本身要留下（override 还带着别的字段，例如 `maxTokens`）。
 */
function applyHeaderRemovals(providers: JsonObject, removals: HeaderRemoval[]): JsonObject {
  if (removals.length === 0) return providers;
  const out: JsonObject = { ...providers };
  for (const removal of removals) {
    const provider = out[removal.provider];
    if (!isPlainObject(provider)) continue;
    const kind = removal.kind ?? (removal.modelId ? "model" : "provider");
    const lowerNames = new Set(removal.names.map((name) => name.toLowerCase()));
    const nextProvider: JsonObject = { ...provider };
    if (kind === "provider") {
      const headers = withoutHeaderNames(provider.headers, lowerNames);
      if (headers === undefined) delete nextProvider.headers;
      else nextProvider.headers = headers;
    } else if (removal.modelId !== undefined && kind === "model") {
      if (Array.isArray(provider.models)) {
        nextProvider.models = provider.models.map((model) => {
          if (!isPlainObject(model) || model.id !== removal.modelId) return model;
          if (!("headers" in model)) return model;
          const headers = withoutHeaderNames(model.headers, lowerNames);
          const rest: JsonObject = { ...model };
          if (headers === undefined) delete rest.headers;
          else rest.headers = headers;
          return rest;
        });
      }
    } else if (removal.modelId !== undefined) {
      // modelOverride：`modelOverrides` 是对象簿，只动该 id 的条目。
      if (isPlainObject(provider.modelOverrides)) {
        const override = provider.modelOverrides[removal.modelId];
        if (isPlainObject(override) && "headers" in override) {
          const headers = withoutHeaderNames(override.headers, lowerNames);
          const rest: JsonObject = { ...override };
          if (headers === undefined) delete rest.headers;
          else rest.headers = headers;
          nextProvider.modelOverrides = { ...provider.modelOverrides, [removal.modelId]: rest };
        }
      }
    }
    out[removal.provider] = nextProvider;
  }
  return out;
}

/**
 * `apiKeyRemoved` 删除通道：合并**之后**把列出的 provider 的 `apiKey` 整键删掉。
 *
 * 落盘结果是「没有这个键」而不是 `"apiKey": ""` —— 空串在 schema 里是 `minLength: 1` 的非法值，
 * 而「没有键」正是「沿用环境变量 / 不内联」的写法。不在 `providers` 里的名字直接忽略
 * （删掉 provider 又提交它的墓碑不该复活任何东西）。
 */
function applyApiKeyRemovals(providers: JsonObject, removals: Set<string>): JsonObject {
  if (removals.size === 0) return providers;
  let out = providers;
  for (const name of removals) {
    const provider = providers[name];
    if (!isPlainObject(provider) || !("apiKey" in provider)) continue;
    if (out === providers) out = { ...providers };
    const next: JsonObject = { ...provider };
    delete next.apiKey;
    out[name] = next;
  }
  return out;
}

/**
 * `models[]` 按 `id` 配对：同一个 id 才共享 header 原值。
 *
 *
 * `aliases` 是「新 id → 旧 id」的单跳映射（`modelIdFrom`）：改 id 时磁盘上只有旧 id 的条目，
 * 直连查不到就按别名取回原值。**只查一跳**（不跟随链）—— 编辑器已经把它压平，
 * 服务端再跟随只会让「a→b、b→a 互换」这类输入产生环。
 */
function mergeModelEntries(next: unknown, stored: unknown, aliases?: Map<string, string>): unknown {
  if (!Array.isArray(next)) return next;
  const storedById = new Map<string, JsonObject>();
  if (Array.isArray(stored)) {
    for (const model of stored) {
      if (isPlainObject(model) && typeof model.id === "string") storedById.set(model.id, model);
    }
  }
  return next.map((model) => {
    if (!isPlainObject(model)) return model;
    const id = typeof model.id === "string" ? model.id : undefined;
    const direct = id ? storedById.get(id) : undefined;
    const aliased = !direct && id ? storedById.get(aliases?.get(id) ?? "") : undefined;
    return mergeModelSecrets(model, direct ?? aliased);
  });
}

/** `modelOverrides` 是 `{ [modelId]: override }`，按 model id 配对。 */
function mergeModelOverrides(next: unknown, stored: unknown): unknown {
  if (!isPlainObject(next)) return next;
  const storedOverrides = isPlainObject(stored) ? stored : {};
  const merged: JsonObject = {};
  for (const [id, override] of Object.entries(next)) {
    if (!isPlainObject(override)) {
      merged[id] = override;
      continue;
    }
    const storedOverride = storedOverrides[id];
    merged[id] = mergeModelSecrets(override, isPlainObject(storedOverride) ? storedOverride : undefined);
  }
  return merged;
}

/**
 * 找这个 provider 在磁盘上的原条目。
 *
 * 先按同名找；找不到时用 `next.apiKeyFrom[新名] = 旧名` 去旧快照里找 —— 编辑器重命名
 * provider 时只换了 key，provider 对象里的 `apiKey` 仍是脱敏后的 `""`，没有这个别名
 * 就等于「磁盘上没存过 key」，一次重命名保存会静默丢掉它。
 */
function storedProvider(
  name: string,
  previousProviders: JsonObject,
  aliases: JsonObject,
): JsonObject | undefined {
  const direct = previousProviders[name];
  if (isPlainObject(direct)) return direct;
  const alias = aliases[name];
  if (typeof alias === "string") {
    const renamed = previousProviders[alias];
    if (isPlainObject(renamed)) return renamed;
  }
  return undefined;
}

/** 合并单个 provider：`apiKey` + 三处 `headers`。 */
function mergeProviderSecrets(
  provider: JsonObject,
  stored: JsonObject | undefined,
  modelAliases?: Map<string, string>,
): JsonObject {
  const result: JsonObject = { ...provider };

  // apiKey：非空字符串才覆盖，否则按名从磁盘恢复；磁盘本来就没有时**不写**这个键
  // （避免落盘出 `"apiKey": ""` 这种半配置状态）。
  delete result.apiKey;
  const incomingKey = provider.apiKey;
  if (isSecretConfigured(incomingKey)) {
    result.apiKey = (incomingKey as string).trim();
  } else if (isSecretConfigured(stored?.apiKey)) {
    result.apiKey = stored?.apiKey;
  }

  const mergedHeaders = mergeHeaders(provider.headers, stored?.headers);
  if (mergedHeaders === undefined) delete result.headers;
  else result.headers = mergedHeaders;

  if ("models" in provider) result.models = mergeModelEntries(provider.models, stored?.models, modelAliases);
  if ("modelOverrides" in provider) {
    result.modelOverrides = mergeModelOverrides(provider.modelOverrides, stored?.modelOverrides);
  }
  return result;
}

/**
 * 写方向：用 `next` 的非凭据字段，凭据字段按「空值保留磁盘原值」合并。
 *
 * - `next.providers` 里非对象的条目原样保留（与 sanitize 的策略一致，不悄悄删数据）；
 * - `next` 里某个 provider 的 `apiKey` 非空字符串 → 采用（`trim()` 去掉粘贴带进来的空白）；
 *   空字符串 / 缺省 / 非字符串 → 沿用 `previous` 的值；
 *   `next.apiKeyFrom[新名] = 旧名` 时去旧条目里找（重命名迁移，`headers` 一起迁）；
 * - `headers` 逐 key 合并（见 `mergeHeaders`）；
 * - `next` 里删掉的 provider 直接消失，它的旧凭据不会被复活；
 * - `next.headersRemoved` 是删除通道：合并之后把墓碑里列出的 header 名删掉
 *   （见 `applyHeaderRemovals`；`kind` 区分 provider / models[] / modelOverrides[] 三处）；
 * - 落盘前删掉所有 UI 专用键（含 `headersRemoved` 自己）。
 */
export function mergeModelsConfigSecrets(next: unknown, previous: unknown): JsonObject {
  if (!isPlainObject(next)) return {};
  const nextProviders = next.providers;
  if (!isPlainObject(nextProviders)) return stripUiOnlyKeys(next);
  const previousProviders = isPlainObject(previous) && isPlainObject(previous.providers)
    ? previous.providers as JsonObject
    : {};
  const aliases = isPlainObject(next.apiKeyFrom) ? next.apiKeyFrom as JsonObject : {};
  const modelAliases = parseModelIdAliases(next.modelIdFrom);

  const merged: JsonObject = {};
  for (const [name, provider] of Object.entries(nextProviders)) {
    if (!isPlainObject(provider)) {
      merged[name] = provider;
      continue;
    }
    merged[name] = mergeProviderSecrets(
      provider,
      storedProvider(name, previousProviders, aliases),
      modelAliases.get(name),
    );
  }
  // 墓碑必须在合并之后应用：合并负责「空值/省略 → 磁盘原值」，墓碑负责「显式删除」。
  const withRemovals = applyHeaderRemovals(merged, parseHeaderRemovals(next.headersRemoved));
  // apiKey 的墓碑同理，且**排在别名迁移之后**：先按 `apiKeyFrom` 取回旧名下的值，再按
  // `apiKeyRemoved` 删掉（改名 + 删除同时出现时，「删」是用户的最后意图）。
  const withKeyRemovals = applyApiKeyRemovals(withRemovals, parseApiKeyRemovals(next.apiKeyRemoved));
  return stripUiOnlyKeys({ ...next, providers: withKeyRemovals });
}

/**
 * 从磁盘上的 models.json 快照里取出某个 provider 的凭据。
 *
 * 供 `/api/models-config/test`、`/api/models-config/discover` 在**服务端**回填：
 * 编辑器手里那份 provider 是 GET 脱敏过的（`apiKey` / `headers` 的值都是 `""`），
 * 若直接拿去建临时 models.json 或发起探测，凭据只剩 models.json 内联字段的 provider
 * 会恒定失败。返回值是明文，调用方**绝不能**把它写进任何响应。
 */
export function storedProviderSecrets(
  data: unknown,
  providerName: string,
): { apiKey?: string; headers?: Record<string, string> } {
  const providers = isPlainObject(data) && isPlainObject(data.providers) ? data.providers : undefined;
  const provider = providers?.[providerName];
  if (!isPlainObject(provider)) return {};
  const secrets: { apiKey?: string; headers?: Record<string, string> } = {};
  if (isSecretConfigured(provider.apiKey)) secrets.apiKey = (provider.apiKey as string).trim();
  const headers = configuredHeaderValues(provider.headers);
  if (headers) secrets.headers = headers;
  return secrets;
}

/**
 * 从磁盘快照里取出某个 **model 条目**（`providers[p].models[].headers`）的凭据。
 *
 * 与 `storedProviderSecrets()` 同一用途：`/api/models-config/test` 建临时 models.json 时，
 * 编辑器送来的是脱敏过的 model 条目（header 值是 `""`，或已被前端剥掉），
 * 只靠 model 级 header 认证的模型不补回来就恒定 401。
 *
 * 按 `id` 配对，重复 id 时后者胜（与 `mergeModelEntries()` 的 Map 语义一致）。
 * 返回值是明文，调用方**绝不能**把它写进任何响应。
 */
export function storedModelSecrets(
  data: unknown,
  providerName: string,
  modelId: string,
): { headers?: Record<string, string> } {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return {};
  const providers = isPlainObject(data) && isPlainObject(data.providers) ? data.providers : undefined;
  const provider = providers?.[providerName];
  if (!isPlainObject(provider) || !Array.isArray(provider.models)) return {};
  let found: JsonObject | undefined;
  for (const model of provider.models) {
    if (isPlainObject(model) && model.id === id) found = model;
  }
  if (!found) return {};
  const headers = configuredHeaderValues(found.headers);
  return headers ? { headers } : {};
}
