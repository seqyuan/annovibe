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
 *   换成 `""`（键与数量保留），并用 `apiKeyConfigured` / `headersConfigured` 告诉 UI
 *   「磁盘上有凭据」—— 只回答是/否，不回显内容。
 * - 写方向 `mergeModelsConfigSecrets()` 在落盘前把「空字符串 / 缺省 / 非字符串」的凭据值
 *   按名字还原成磁盘上的原值：`apiKey` 整条恢复，`headers` 逐 key 合并；
 *   `next.apiKeyFrom[新名] = 旧名` 让重命名 provider 也能把凭据迁过去。
 * - 落盘前删掉 `apiKeyFrom` / `apiKeyConfigured` / `headersConfigured` 三个 UI 专用键，
 *   它们只活在一次 GET→PUT 的载荷里，不属于 models.json schema。
 *
 * 纯函数、无依赖，`npm test` 能直接跑（不 import SDK，也不碰文件系统）。
 */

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
const UI_ONLY_KEYS = ["apiKeyFrom", "apiKeyConfigured", "headersConfigured", "configError"] as const;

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
 * `apiKeyConfigured` / `headersConfigured` 只给布尔值。非对象 provider 原样返回，交给 UI 报错。
 */
export function redactModelsConfigSecrets(data: unknown): {
  config: JsonObject;
  apiKeyConfigured: Record<string, boolean>;
  headersConfigured: Record<string, boolean>;
} {
  if (!isPlainObject(data)) {
    return { config: { providers: {} }, apiKeyConfigured: {}, headersConfigured: {} };
  }
  const providers = isPlainObject(data.providers) ? data.providers : {};
  const apiKeyConfigured: Record<string, boolean> = {};
  const headersConfigured: Record<string, boolean> = {};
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
    redacted[name] = next;
  }
  return { config: { ...data, providers: redacted }, apiKeyConfigured, headersConfigured };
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
 * - `next` 里没写的 header 视为「未编辑」，同样从磁盘恢复。
 *
 * 结果没有任何有效值时返回 `undefined`，调用方据此删掉整个 `headers` 键
 * （不落盘 `""` 这种半配置状态）。
 */
function mergeHeaders(incoming: unknown, stored: unknown): JsonObject | undefined {
  const incomingHeaders = isPlainObject(incoming) ? incoming : {};
  const storedHeaders = isPlainObject(stored) ? stored : {};
  const merged: JsonObject = {};
  for (const [key, value] of Object.entries(incomingHeaders)) {
    if (isSecretConfigured(value)) {
      merged[key] = (value as string).trim();
      continue;
    }
    const previousValue = storedHeaders[key];
    if (isSecretConfigured(previousValue)) merged[key] = previousValue;
  }
  for (const [key, value] of Object.entries(storedHeaders)) {
    if (key in incomingHeaders) continue;
    if (isSecretConfigured(value)) merged[key] = value;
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

/** `models[]` 按 `id` 配对：同一个 id 才共享 header 原值。 */
function mergeModelEntries(next: unknown, stored: unknown): unknown {
  if (!Array.isArray(next)) return next;
  const storedById = new Map<string, JsonObject>();
  if (Array.isArray(stored)) {
    for (const model of stored) {
      if (isPlainObject(model) && typeof model.id === "string") storedById.set(model.id, model);
    }
  }
  return next.map((model) => {
    if (!isPlainObject(model)) return model;
    const storedModel = typeof model.id === "string" ? storedById.get(model.id) : undefined;
    return mergeModelSecrets(model, storedModel);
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
function mergeProviderSecrets(provider: JsonObject, stored: JsonObject | undefined): JsonObject {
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

  if ("models" in provider) result.models = mergeModelEntries(provider.models, stored?.models);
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
 * - 落盘前删掉 `apiKeyFrom` / `apiKeyConfigured` / `headersConfigured`。
 */
export function mergeModelsConfigSecrets(next: unknown, previous: unknown): JsonObject {
  if (!isPlainObject(next)) return {};
  const nextProviders = next.providers;
  if (!isPlainObject(nextProviders)) return stripUiOnlyKeys(next);
  const previousProviders = isPlainObject(previous) && isPlainObject(previous.providers)
    ? previous.providers as JsonObject
    : {};
  const aliases = isPlainObject(next.apiKeyFrom) ? next.apiKeyFrom as JsonObject : {};

  const merged: JsonObject = {};
  for (const [name, provider] of Object.entries(nextProviders)) {
    if (!isPlainObject(provider)) {
      merged[name] = provider;
      continue;
    }
    merged[name] = mergeProviderSecrets(provider, storedProvider(name, previousProviders, aliases));
  }
  return stripUiOnlyKeys({ ...next, providers: merged });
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
