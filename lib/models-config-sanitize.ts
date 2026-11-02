/**
 * models.json 写盘前的归一化 —— **只收敛**，不再引入新的拒绝面。
 *
 * 从 app/api/models-config/route.ts 抽出，写盘前的最后一道关卡。职责与
 * `lib/models-config-validate.ts` 严格分开：那边负责「拒绝」（400 + 字段路径），这边负责把
 * 「编辑器允许但 pi 不认」的形状收敛成能过 SDK schema 的样子。`route` 的管线是
 * `① body → ② 形状 → ③ 读盘 → ④ 字段 → merge → sanitize → 写盘`，所以这里看到的是合并后的结果：
 *
 * - model 条目改成**白名单式**过滤：只保留 `id` 为非空白字符串的对象；
 * - cost 组补齐**四个** rate（`ModelCostSchema` 里 input/output/cacheRead/cacheWrite 全是必填
 *   的 `Type.Number()`；只补两个的话，用户只填一个价格框就会让整份 models.json 被
 *   `ModelConfig.load()` 判为无效 —— 是整份作废，不是「该模型消失」）；
 * - `cost.tiers[]` 逐条清洗：阈值算不出来的条目丢掉，其余补齐四个 rate；
 * - provider / model 的可选串字段（`name` / `api` / `baseUrl`）为空串时**删键**：它们是
 *   `minLength: 1`，空串直接让整份文件失效，而语义上「空」就等于「未设 / 继承」；
 * - `models[].input` 收敛到 SDK 的 `MODEL_INPUT_MODALITIES`（`["text","image"]`）：手写文件里的
 *   `pdf` / `audio` 在保存后消失，而不是让整份配置失效。过滤后为空则删键（回落到 schema 默认）。
 *
 * `modelOverrides.<id>` 只收敛 `input`（与 `models[]` 同口径），**不补也不丢** `cost`：
 * `cost` 是 `Type.Partial(ModelCostSchema)`，补默认 rate 会把它从「只覆盖 input 价格」变成
 * 「重定义整块价格」；`tiers[]` 里缺 rate 的条目由 `lib/models-config-validate.ts` 的
 * `checkOverrideCost()` 拦下（在这里补 0 或丢掉一条都在改用户没写过的价格档位）。
 */

type JsonObject = Record<string, unknown>;

/** cost 的四个 rate（`ModelCostRatesProperties`）：model 的 `cost` 与每个 tier 是同一组。 */
const COST_RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** SDK 的 `MODEL_INPUT_MODALITIES`；`lib/models-config-model.ts` 的复选框列表与之同源。 */
const INPUT_MODALITIES = ["text", "image"] as const;

/** `minLength: 1` 的可选串字段：空串 / 纯空白按「未设」处理。 */
const OPTIONAL_STRING_KEYS = ["name", "api", "baseUrl"] as const;

function isPlainObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * cost 里的数字必须「有限且非负」。负价 / `Infinity` 会让下游成本估算出现
 * 负数或 `Infinity`，一律视为无效值丢弃。
 */
function isValidCostValue(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/**
 * 清洗单个 cost tier。
 *
 * `inputTokensAbove` 算不出来时整条丢掉（它是 tier 的定位依据，补 0 会变成「对所有请求生效」这种
 * 用户没写过的语义）；其余数字字段非法就丢弃，四个 rate 缺失则补 0。
 */
function sanitizeCostTier(tier: unknown): JsonObject | undefined {
  if (!isPlainObject(tier)) return undefined;
  if (!isValidCostValue(tier.inputTokensAbove)) return undefined;
  const cleaned: JsonObject = {};
  for (const [key, value] of Object.entries(tier)) {
    if (typeof value === "number" && !isValidCostValue(value)) continue;
    cleaned[key] = value;
  }
  for (const key of COST_RATE_KEYS) {
    if (!isValidCostValue(cleaned[key])) cleaned[key] = 0;
  }
  return cleaned;
}

/**
 * 归一化单个模型的 cost 组：
 * - 没有有效 rate 且没有可用 tier 时删除该键（空对象 / 半填的非数字不落盘）；
 * - 负价 / 非有限数字字段丢弃；
 * - `input` / `output` / `cacheRead` / `cacheWrite` 缺失或无效补 0（SDK 全部必填）；
 * - 其余字段（未知键）原样保留。
 */
function sanitizeModelCost(cost: unknown): JsonObject | undefined {
  if (!isPlainObject(cost)) return undefined;
  const cleaned: JsonObject = {};
  for (const [key, value] of Object.entries(cost)) {
    // `tiers` 单独处理：非数组（schema 要求 `Type.Array`）直接丢弃。
    if (key === "tiers") continue;
    // 数字但非法（负数 / NaN / Infinity）→ 丢弃该字段；非数字值原样留给后面的判定。
    if (typeof value === "number" && !isValidCostValue(value)) continue;
    cleaned[key] = value;
  }
  const tiers = Array.isArray(cost.tiers)
    ? cost.tiers.map(sanitizeCostTier).filter((tier): tier is JsonObject => tier !== undefined)
    : [];
  const hasRates = COST_RATE_KEYS.some((key) => isValidCostValue(cleaned[key]));
  if (!hasRates && tiers.length === 0) return undefined;
  for (const key of COST_RATE_KEYS) {
    if (!isValidCostValue(cleaned[key])) cleaned[key] = 0;
  }
  if (tiers.length > 0) cleaned.tiers = tiers;
  return cleaned;
}

/**
 * 只保留「对象且 id 是非空白字符串」的模型条目（白名单式）。
 *
 * 空 id / 数字 id / `null` 都会让 provider 条目在 pi 里不可用，而且很容易在编辑器里
 * 造出来，所以在落盘前就滤掉，而不是靠下游自己报错。
 */
function isUsableModelEntry(model: unknown): boolean {
  return isPlainObject(model) && typeof model.id === "string" && model.id.trim().length > 0;
}

/**
 * 删掉空串 / 纯空白的可选串字段。
 *
 * 空串在 schema 里非法（`minLength: 1`），而「空」在编辑器里的语义就是「未设 / 继承默认」，
 * 所以正确做法是删键而不是写 `""`。这条在 merge **之后**执行，所以碰不到「留空 = 沿用」的凭据路径。
 */
function withoutBlankOptionalStrings(entry: JsonObject): JsonObject {
  let out = entry;
  for (const key of OPTIONAL_STRING_KEYS) {
    const value = out[key];
    if (typeof value !== "string" || value.trim().length > 0) continue;
    if (out === entry) out = { ...entry };
    delete out[key];
  }
  return out;
}

/**
 * `input` 数组收敛到 SDK 的枚举：非数组删键，只留 `text` / `image` 且去重；
 * 过滤后为空同样删键（回落到 schema 默认 `["text"]`）。
 */
function sanitizeModelInput(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const kept = new Set<string>();
  for (const value of input) {
    if (typeof value === "string" && (INPUT_MODALITIES as readonly string[]).includes(value)) kept.add(value);
  }
  return kept.size > 0 ? [...kept] : undefined;
}

/** 收敛单个 model 条目：cost 组、input 枚举、空的可选串字段。未知键一律保留。 */
function sanitizeModelEntry(model: JsonObject): JsonObject {
  let next = model;
  if ("cost" in next) {
    const { cost, ...rest } = next;
    const nextCost = sanitizeModelCost(cost);
    next = nextCost ? { ...rest, cost: nextCost } : rest;
  }
  if ("input" in next) {
    const { input, ...rest } = next;
    const nextInput = sanitizeModelInput(input);
    next = nextInput ? { ...rest, input: nextInput } : rest;
  }
  return withoutBlankOptionalStrings(next);
}

/**
 * 过滤掉没有可用 id 的模型，顺带收敛 cost / input / 空的串字段。未知键一律保留。
 */
export function sanitizeModelsConfig(data: JsonObject): JsonObject {
  if (!isPlainObject(data)) return { providers: {} };
  const providers = data.providers;
  if (!isPlainObject(providers)) return { ...data, providers: {} };
  const cleaned = Object.fromEntries(Object.entries(providers).map(([id, provider]) => {
    // 非对象 provider 原样留着，交给 SDK 自己报错，不要在编辑器这一层悄悄删数据
    if (!isPlainObject(provider)) return [id, provider];
    const withCleanStrings = withoutBlankOptionalStrings(provider);
    const models = withCleanStrings.models;
    const withCleanModels = Array.isArray(models)
      ? { ...withCleanStrings, models: models.filter(isUsableModelEntry).map(sanitizeModelEntry) }
      : withCleanStrings;
    return [id, sanitizeProviderOverrides(withCleanModels)];
  }));
  return { ...data, providers: cleaned };
}

/**
 * 收敛单个 override 条目：只碰 `input`，`cost` / `tiers` 原样保留（见文件头的取舍）。
 */
function sanitizeModelOverride(override: JsonObject): JsonObject {
  if (!("input" in override)) return override;
  const { input, ...rest } = override;
  const nextInput = sanitizeModelInput(input);
  return nextInput ? { ...rest, input: nextInput } : rest;
}

/**
 * provider 的 `modelOverrides` 簿：逐条收敛 `input` 枚举，其余键（含 `cost`）不动。
 *
 * 非对象（手写的 `"modelOverrides": "abc"`）**原样保留**：编辑器只提示、拒绝编辑，删掉数据比留着更糟。
 */
function sanitizeProviderOverrides(provider: JsonObject): JsonObject {
  const overrides = provider.modelOverrides;
  if (!isPlainObject(overrides)) return provider;
  return {
    ...provider,
    modelOverrides: Object.fromEntries(Object.entries(overrides).map(([id, override]) => [
      id,
      isPlainObject(override) ? sanitizeModelOverride(override) : override,
    ])),
  };
}
