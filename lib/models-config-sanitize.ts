/**
 * models.json 写盘前的归一化。
 *
 * 从 app/api/models-config/route.ts 抽出，并在抽取时收紧了两处（写盘前的唯一一道关卡）：
 * - model 条目改成**白名单式**过滤：只保留 `id` 为非空白字符串的对象；
 * - cost 组归一化：半填字段补 0、负数/非有限数字丢弃、整个组无有效数字时删掉。
 * 编辑器允许只填一半字段，写进 pi 之后 `undefined` 会变成 JSON 里缺失的键，
 * 让下游按价格算成本时出现 NaN，所以在写盘这一层补齐。
 *
 * 刻意**不**处理 `modelOverrides`：那里的语义是「覆盖继承来的模型」，
 * 补默认值会把它变成一次完整的重定义。
 */

type JsonObject = Record<string, unknown>;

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
 * 归一化单个模型的 cost 组：
 * - 整个组没有有效数字字段时删除该键（半填/空对象不落盘）；
 * - 负价 / 非有限数字字段丢弃；
 * - `input` / `output` 缺失或无效补 0；
 * - 其余字段（cacheRead / cacheWrite 等）原样保留，未知键也不动。
 */
function sanitizeModelCost(cost: unknown): JsonObject | undefined {
  if (!isPlainObject(cost)) return undefined;
  const cleaned: JsonObject = {};
  for (const [key, value] of Object.entries(cost)) {
    // 数字但非法（负数 / NaN / Infinity）→ 丢弃该字段；非数字值原样留给后面的判定。
    if (typeof value === "number" && !isValidCostValue(value)) continue;
    cleaned[key] = value;
  }
  if (!Object.values(cleaned).some(isValidCostValue)) return undefined;
  return {
    ...cleaned,
    input: isValidCostValue(cleaned.input) ? cleaned.input : 0,
    output: isValidCostValue(cleaned.output) ? cleaned.output : 0,
  };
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
 * 过滤掉没有可用 id 的模型，顺带归一化 cost 组。未知键一律保留。
 */
export function sanitizeModelsConfig(data: JsonObject): JsonObject {
  if (!isPlainObject(data)) return { providers: {} };
  const providers = data.providers;
  if (!isPlainObject(providers)) return { ...data, providers: {} };
  const cleaned = Object.fromEntries(Object.entries(providers).map(([id, provider]) => {
    // 非对象 provider 原样留着，交给 SDK 自己报错，不要在编辑器这一层悄悄删数据
    if (!isPlainObject(provider)) return [id, provider];
    const models = provider.models;
    if (!Array.isArray(models)) return [id, provider];
    const kept = models
      .filter(isUsableModelEntry)
      .map((model) => {
        if (!("cost" in model)) return model;
        const { cost, ...rest } = model;
        const nextCost = sanitizeModelCost(cost);
        return nextCost ? { ...rest, cost: nextCost } : rest;
      });
    return [id, { ...provider, models: kept }];
  }));
  return { ...data, providers: cleaned };
}
