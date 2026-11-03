/**
 * `PUT /api/models-config` 的写盘闸门（纯函数、零 import）。
 *
 * 为什么不直接 import SDK 的 `ModelsConfigSchema`：它没有从包根导出（只有
 * `dist/core/model-config.js` 深路径），把 typebox 依赖和 SDK 的版本行为拉进 route 意味着一次
 * SDK 升级就会**静默改变我们拒绝什么**。规则表因此手写，逐条在注释里写明出处。
 *
 * 职责分界：本模块**只拒绝**；`lib/models-config-sanitize.ts` **只收敛**（补齐必填项、删掉必然非法
 * 的值）。route 的管线是 `① body → ② 形状 → ③ 读盘 → ④ 字段 → merge → sanitize → 写盘`，
 * 校验跑在 `sanitizeModelsConfig()` **之前**：sanitize 会静默丢弃空 id 的 model 行，跑在它后面就
 * 只剩「你刚才那行不见了」这种无法定位的错误。
 *
 * 零 import 还有一个用途：客户端（`components/ModelsConfig.tsx` 的 footer）也用同一份规则判断
 * 「现在能不能保存」，服务端与浏览器不能有第二套口径。
 */

export interface ModelsConfigIssue {
  /** 用 `.` 连接的字段路径，例如 `providers.alpha.models.0.contextWindow`。 */
  path: string;
  message: string;
}

export type ModelsConfigValidation =
  | { ok: true }
  | { ok: false; code: string; summary: string; issues: ModelsConfigIssue[] };

/** `providers` 缺失 / 不是对象。 */
export const MODELS_CONFIG_SHAPE_CODE = "MODELS_CONFIG_SHAPE";
export const MODELS_CONFIG_SHAPE_SUMMARY = "models.json 必须包含 providers 对象";

/** 字段级不合法（数值范围、model 身份）。 */
export const MODELS_CONFIG_INVALID_CODE = "MODELS_CONFIG_INVALID";

/** 单次响应最多回传的 issue 数（`summary` 里的总数仍是全量）。 */
export const MODELS_CONFIG_MAX_ISSUES = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * ② 形状闸门：body 是对象，且 `providers` 是对象（`ModelsConfigSchema.providers` 是
 * `Type.Record(Type.String(), ProviderConfigSchema)`，必填、必须先是对象）。
 *
 * 为什么对现有 UI 路径零影响：`GET` 恒返回 `providers` 对象（`redactModelsConfigSecrets` 对非
 * 对象按 `{}` 归位），客户端 `fetchModelsConfig()` 再兜一层 `providers: data.providers ?? {}`。
 * 所以编辑器保存路径送来的 body 一定带 `providers`；能触发这条 400 的只有脚本 / 手写请求，
 * 而那种请求在 merge 阶段会被 `stripUiOnlyKeys()` 原样写盘 —— 一次 `{}` 就能把用户的
 * models.json（含凭据）清空。
 */
export function validateModelsConfigShape(body: unknown): ModelsConfigValidation {
  if (!isPlainObject(body)) {
    return {
      ok: false,
      code: MODELS_CONFIG_SHAPE_CODE,
      summary: "models.json 必须是一个 JSON 对象",
      issues: [{ path: "root", message: "请求体必须是一个 JSON 对象" }],
    };
  }
  if (!isPlainObject(body.providers)) {
    return {
      ok: false,
      code: MODELS_CONFIG_SHAPE_CODE,
      summary: MODELS_CONFIG_SHAPE_SUMMARY,
      issues: [{ path: "providers", message: "缺少 providers 对象" }],
    };
  }
  return { ok: true };
}

// ── ④ 字段闸门 ────────────────────────────────────────────────────────────────
//
// 规则表逐条对照 SDK schema（`@earendil-works/pi-ai/dist/providers/model-schema.js` 与
// `@earendil-works/pi-coding-agent/dist/core/model-config.js`）。`ModelConfig.load()` 一旦校验
// 失败就 **整份 models.json 作废**（`new ModelConfig(new Map(), "Invalid models.json schema")`），
// 不是「该 provider 的模型消失」—— 所以这些数字必须在校验层就拦住，而不是让编辑器写进去。

/**
 * 下面两条判定**比 schema 更严**，它们是我们的语义约束，不是 schema 要求：
 * - `contextWindow` / `maxTokens` 只接受整数，而 schema 是 `Type.Number({ exclusiveMinimum: 0 })`
 *   （小数也过得了 SDK）；
 * - cost 的四个 rate 与 tier 的阈值必须是**非负**数，而 schema 是裸 `Type.Number()`（负价过得了 SDK）。
 *
 * 仍然更严的理由：token 数与 tier 阈值只能是整数，负价会让下游成本估算出现负值 —— 都是「写得进文件、
 * 语义荒谬」的值。放宽它们不是修 bug，是改产品语义（依据：2026-11 发版前审核 §12-3）。
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** `contextWindow` / `maxTokens`：schema 只要 `exclusiveMinimum: 0`，整数是本模块的额外约束（见上）。 */
function isPositiveInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value > 0;
}

/** cost 的四个 rate 与 tier 里的 tick：schema 是裸 `Type.Number()`，非负是本模块的额外约束。 */
function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isIntegerAtLeast(value: unknown, min: number): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= min;
}

/** cost 的 rate 键（`ModelCostRatesProperties`）：model 的 `cost` 与每个 tier 都是同一组。 */
const COST_RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** 每个 tier 必填的键（`ModelCostTierSchema` = 阈值 + 四个 rate，全部必填）。 */
const COST_TIER_KEYS = ["inputTokensAbove", ...COST_RATE_KEYS] as const;

/**
 * pi-ai 的 `MODEL_INPUT_MODALITIES`（`dist/providers/model-schema.js`）。本模块零 import 的代价是
 * 自己抄一份 `lib/models-config-sanitize.ts` 与 `lib/models-config-model.ts` 里也有同源常量，
 * 三处的一致性由单测互相钉住（见 `models-config-model.test.mjs` 对着 SDK 枚举的断言）。
 */
const MODEL_INPUT_MODALITIES = ["text", "image"] as const;

/** 把 `prefix` 下的数值字段收进 issue 列表。key 存在就必须合法（缺的由 sanitize 补 0）。 */
function checkNumbers(
  issues: ModelsConfigIssue[],
  container: Record<string, unknown>,
  keys: readonly string[],
  prefix: string,
  isValid: (value: unknown) => boolean,
  message: string,
): void {
  for (const key of keys) {
    const value = container[key];
    if (value === undefined) continue;
    if (!isValid(value)) issues.push({ path: `${prefix}.${key}`, message });
  }
}

function checkModelCost(issues: ModelsConfigIssue[], cost: unknown, prefix: string): void {
  if (cost === undefined) return;
  if (!isPlainObject(cost)) {
    issues.push({ path: prefix, message: "cost 必须是对象" });
    return;
  }
  checkNumbers(issues, cost, COST_RATE_KEYS, prefix, isNonNegativeNumber, "价格必须是非负数字");
  if (cost.tiers === undefined) return;
  if (!Array.isArray(cost.tiers)) {
    issues.push({ path: `${prefix}.tiers`, message: "tiers 必须是数组" });
    return;
  }
  cost.tiers.forEach((tier, index) => {
    const tierPath = `${prefix}.tiers.${index}`;
    // 非对象 tier 由 sanitize 丢弃（它保证不过 SDK schema）；这里只校验能被保留下来的形状。
    if (!isPlainObject(tier)) return;
    checkNumbers(issues, tier, COST_TIER_KEYS, tierPath, isNonNegativeNumber, "tier 的阈值与价格必须是非负数字");
  });
}

/**
 * `modelOverrides.<id>.cost`：`Type.Partial(ModelCostSchema)`。
 *
 * 顶层四个 rate **允许缺省**（「只覆盖 input 价格」是它的正常用法），但 `tiers[]` 的元素仍是完整的
 * `ModelCostTierSchema`：`inputTokensAbove` 与四个 rate 全部必填。半填的 tier 不会被任何一层修好
 * （sanitize 对 override **不补不丢**），一个 `tiers: [{inputTokensAbove: 5}]` 就让整份 models.json 作废。
 */
function checkOverrideCost(issues: ModelsConfigIssue[], cost: unknown, prefix: string): void {
  if (cost === undefined) return;
  if (!isPlainObject(cost)) {
    issues.push({ path: prefix, message: "cost 必须是对象" });
    return;
  }
  checkNumbers(issues, cost, COST_RATE_KEYS, prefix, isNonNegativeNumber, "价格必须是非负数字");
  if (cost.tiers === undefined) return;
  if (!Array.isArray(cost.tiers)) {
    issues.push({ path: `${prefix}.tiers`, message: "tiers 必须是数组" });
    return;
  }
  cost.tiers.forEach((tier, index) => {
    const tierPath = `${prefix}.tiers.${index}`;
    // override 的 tiers 不会被 sanitize 丢弃，所以「不是对象」这一层也得在这里拦。
    if (!isPlainObject(tier)) {
      issues.push({ path: tierPath, message: "tier 必须是对象" });
      return;
    }
    checkNumbers(issues, tier, COST_TIER_KEYS, tierPath, isNonNegativeNumber, "tier 的阈值与价格必须是非负数字");
    for (const key of COST_TIER_KEYS) {
      // 缺键（而不是非法值）单独报：`checkNumbers` 跳过 `undefined`，而 tier 的四个 rate 是必填的。
      if (tier[key] === undefined) {
        issues.push({ path: `${tierPath}.${key}`, message: "tier 必须写全 inputTokensAbove 与四个 rate" });
      }
    }
  });
}

/**
 * `modelOverrides.<id>.input`：`Type.Array(ModelInputModalitySchema)` —— 枚举外的值直接拒绝。
 *
 * 与 `models[].input` 的口径**不同**，这是有意的：每个 model 条目在编辑器里都有输入模态复选框，
 * 手写的 `pdf` 有 UI 出口（保存时收敛掉）；而 override 面板**没有** input 字段，一个手写的非法值
 * 只能靠手改 models.json 修 —— 静默放过它就等于把「整份配置作废」留给下一次启动。
 * 非数组仍交给 sanitize 删键（与 `models[].input` 同口径，收敛后不会让文件失效）。
 */
function checkOverrideInput(issues: ModelsConfigIssue[], input: unknown, prefix: string): void {
  if (!Array.isArray(input)) return;
  input.forEach((value, index) => {
    if (typeof value === "string" && (MODEL_INPUT_MODALITIES as readonly string[]).includes(value)) return;
    issues.push({ path: `${prefix}.${index}`, message: "input 只允许 text / image（SDK 的 MODEL_INPUT_MODALITIES）" });
  });
}

function checkPromptCache(issues: ModelsConfigIssue[], promptCache: unknown, prefix: string): void {
  if (promptCache === undefined) return;
  if (!isPlainObject(promptCache)) {
    issues.push({ path: prefix, message: "promptCache 必须是对象" });
    return;
  }
  // `ModelPromptCacheSchema`：`Type.Number({ exclusiveMinimum: 0 })`（缓存寿命，单位秒，可以是小数）。
  checkNumbers(
    issues,
    promptCache,
    ["short", "long"],
    prefix,
    (value) => isFiniteNumber(value) && value > 0,
    "缓存时长必须是大于 0 的数字（秒）",
  );
}

function checkInputLimits(issues: ModelsConfigIssue[], inputLimits: unknown, prefix: string): void {
  if (inputLimits === undefined) return;
  if (!isPlainObject(inputLimits)) {
    issues.push({ path: prefix, message: "inputLimits 必须是对象" });
    return;
  }
  checkNumbers(issues, inputLimits, ["maxRequestBytes"], prefix, (v) => isIntegerAtLeast(v, 1), "必须是 >= 1 的整数");
  const images = inputLimits.images;
  if (images === undefined) return;
  const imagesPath = `${prefix}.images`;
  if (!isPlainObject(images)) {
    issues.push({ path: imagesPath, message: "images 必须是对象" });
    return;
  }
  checkNumbers(issues, images, ["maxPerMessage", "maxPerRequest"], imagesPath, (v) => isIntegerAtLeast(v, 1), "必须是 >= 1 的整数");
  const resize = images.resize;
  if (resize === undefined) return;
  const resizePath = `${imagesPath}.resize`;
  if (!isPlainObject(resize)) {
    issues.push({ path: resizePath, message: "resize 必须是对象" });
    return;
  }
  checkNumbers(issues, resize, ["maxWidth", "maxHeight", "maxBytes"], resizePath, (v) => isIntegerAtLeast(v, 1), "必须是 >= 1 的整数");
  checkNumbers(issues, resize, ["jpegQuality"], resizePath, (v) => isIntegerAtLeast(v, 1) && (v as number) <= 100, "必须是 1..100 的整数");
}
/**
 * provider 草稿的完整性（**照抄 pi 的合成规则**，不是我们自创的规则）。
 *
 * `applyModelsJson()`（`dist/core/provider-composer.js`）在合成 provider 时有两处会抛错：
 * 1. 设了 `oauth` 却没 `baseUrl` → `"baseUrl" is required when "oauth" is set.`；
 * 2. 既没有 `models`，也没有 `baseUrl` / `headers` / `compat` / `modelOverrides` / `apiKey` / `oauth` /
 *    `authHeader` → `must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`
 *
 * 以前这两种只能等 pi 去合成（或用户真的用到那个 provider）时才炸；编辑器可以在保存前就说清楚。
 * 同一份规则也被 `validateModelsConfigFields()` 收进字段闸门，所以脚本走 `PUT` 也拦得住。
 */
export interface ProviderDraftError {
  path: string;
  message: string;
}

export function providerDraftErrors(providers: unknown): ProviderDraftError[] {
  if (!isPlainObject(providers)) return [];
  const errors: ProviderDraftError[] = [];
  for (const [name, provider] of Object.entries(providers)) {
    if (!isPlainObject(provider)) continue;
    const path = `providers.${name}`;
    if (provider.oauth && !provider.baseUrl) {
      errors.push({ path: `${path}.baseUrl`, message: `provider「${name}」设了 oauth，必须同时写 baseUrl（pi 合成时会报错）` });
      continue;
    }
    // 与 pi 的判断逐字对齐：`config.modelOverrides && Object.keys(...).length > 0` ——
    // 连手写的 `"modelOverrides": "abc"` 在 pi 眼里也算「有内容」（字符串也有索引键），
    // 所以这里也不能用 `isPlainObject` 先筛掉，否则我们比 pi 更严、把能加载的文件拒了。
    const overrides = provider.modelOverrides;
    const hasOverrides = Boolean(overrides) && Object.keys(overrides as object).length > 0;
    const hasModels = Array.isArray(provider.models) && provider.models.length > 0;
    if (hasModels || provider.baseUrl || provider.headers || provider.compat || hasOverrides
      || provider.apiKey || provider.oauth || provider.authHeader !== undefined) continue;
    errors.push({
      path,
      message: `provider「${name}」还是空的：至少要有 baseUrl / models / headers / compat / modelOverrides / 凭据之一，否则 pi 无法合成它`,
    });
  }
  return errors;
}

/**
 * ④ 字段闸门（`providers` 层面；形状已由 `validateModelsConfigShape()` 保证）。
 *
 * 覆盖面与**刻意的缺口**（依据都在 schema 里）：
 * - `models[i].id` 必填、非空、**同 provider 内唯一**（`ModelDefinitionSchema.id = minLength 1`）；
 *   重复 id 会让 `mergeModelEntries()` 的 Map 语义静默吞掉一条，也是「改名迁移凭据」的前提。
 * - `models[i]` / `modelOverrides.<id>` 的 `contextWindow` / `maxTokens`：`exclusiveMinimum: 0`。
 * - `cost` 的四个 rate 与 `tiers[]` 里的 tick：负数 / `NaN` / `Infinity` 会让成本估算坏掉。
 *   **缺的键不报错**：`sanitizeModelsConfig()` 会补 0（半填是编辑器的正常状态）。
 * - **不做** `modelOverrides.*.cost` 顶层四 rate 的必填要求：override 是 `Type.Partial(ModelCostSchema)`，
 *   半填合法。但它的 `tiers[]` 元素仍是完整的 `ModelCostTierSchema`（阈值 + 四个 rate 全必填），
 *   而 sanitize 对 override **不补不丢** —— 所以这里必须拦（`checkOverrideCost`）。
 * - **不做** `models[].input[]` 的枚举拒绝：`pdf` / `audio` 由 `sanitizeModelsConfig()` 收敛到 SDK 的
 *   `["text","image"]`。若在这里拒绝，磁盘上早就手写了 `pdf` 的文件会**永久保存失败**且 UI 无出口
 *   （那个复选框就在编辑器里）。`modelOverrides.<id>.input[]` 相反：面板没有这个字段，只能拒绝
 *   （`checkOverrideInput`）。
 * - `promptCache.{short,long}` 与 `inputLimits.*`：`minimum: 1` / `maximum: 100`。
 * - provider 完整性（`oauth` 无 `baseUrl`、整个 provider 空着）：由 `providerDraftErrors()` 提供，
 *   在这里一并收进闸门 —— 编辑器 footer 与服务端 `PUT` 是同一份规则。
 */
export function validateModelsConfigFields(providers: unknown): ModelsConfigValidation {
  // 形状闸门拥有这一层（route 里它先跑，客户端只管 footer）。
  if (!isPlainObject(providers)) return { ok: true };

  const issues: ModelsConfigIssue[] = providerDraftErrors(providers);

  for (const [providerName, provider] of Object.entries(providers)) {
    // 非对象 provider 由 sanitize 原样保留、由 SDK 报错（编辑器不能悄悄删数据）。
    if (!isPlainObject(provider)) continue;
    const providerPath = `providers.${providerName}`;

    if (Array.isArray(provider.models)) {
      const seenIds = new Map<string, number>();
      provider.models.forEach((model, index) => {
        if (!isPlainObject(model)) return; // 非对象行由 sanitize 丢弃
        const modelPath = `${providerPath}.models.${index}`;
        const id = typeof model.id === "string" ? model.id.trim() : "";
        if (!id) {
          issues.push({ path: `${modelPath}.id`, message: "model 必须有非空的 id" });
        } else if (seenIds.has(id)) {
          issues.push({
            path: `${modelPath}.id`,
            message: `model id 与第 ${(seenIds.get(id) as number) + 1} 行重复：${id}`,
          });
        } else {
          seenIds.set(id, index);
        }
        checkNumbers(issues, model, ["contextWindow", "maxTokens"], modelPath, isPositiveInteger, "必须是大于 0 的整数");
        checkModelCost(issues, model.cost, `${modelPath}.cost`);
        checkPromptCache(issues, model.promptCache, `${modelPath}.promptCache`);
        checkInputLimits(issues, model.inputLimits, `${modelPath}.inputLimits`);
      });
    }

    if (isPlainObject(provider.modelOverrides)) {
      for (const [overrideId, override] of Object.entries(provider.modelOverrides)) {
        if (!isPlainObject(override)) continue;
        const overridePath = `${providerPath}.modelOverrides.${overrideId}`;
        checkNumbers(issues, override, ["contextWindow", "maxTokens"], overridePath, isPositiveInteger, "必须是大于 0 的整数");
        checkOverrideCost(issues, override.cost, `${overridePath}.cost`);
        checkOverrideInput(issues, override.input, `${overridePath}.input`);
      }
    }
  }

  if (issues.length === 0) return { ok: true };
  return {
    ok: false,
    code: MODELS_CONFIG_INVALID_CODE,
    summary: `models.json 有 ${issues.length} 处字段不合法，未写盘`,
    issues: issues.slice(0, MODELS_CONFIG_MAX_ISSUES),
  };
}
