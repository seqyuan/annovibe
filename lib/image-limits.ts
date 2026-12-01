/**
 * 会话模型的图片缩放上限（纯函数，`node --test` 可直测；不 import 任何 SDK 运行时）。
 *
 * 为什么需要这个模块：pi 的默认单图上限是 2000×2000 / 4.5MB base64
 * （`pi-coding-agent` → `utils/image-resize-core.js`），而 `read` 工具读一张 2000px 的
 * plot PNG 就会把 4.5MB 的 base64 落进会话 JSONL —— 本机实测一个 51MB / 609 行的会话里
 * 49MB 是 36 张这样的图。缩图是唯一的官方旋钮：模型声明了
 * `inputLimits.images.resize`，pi 就用它处理 **用户 prompt 图**（`_normalizePromptImages`）
 * 和 **工具结果图**（`normalizeToolResultImages` + `read` 工具本身），且落盘的就是处理后的
 * 结果 —— 所以它同时治「粘一张 8MB 截图」和「read 一张 4.5MB PNG」。
 *
 * 1568 / 1MB 是起始值，不是实测最优：1568 是 Anthropic 文档里的视觉输入推荐长边
 * （超过部分会被服务端再缩一次，白花带宽），1MB 覆盖 1568px PNG 的常见体积，把 SDK 默认
 * 的 4.5MB 天花板砍到约 1/4.5。真要调，只改这一处。
 *
 * **「模型声明了就尊重」这条规则必须是「用户声明了才尊重」。** 实测过：`inputLimits.images.resize
 * = 2000/2000/4718592/80` 被烧进 pi-ai 的**厂商目录数据**（
 * `pi-ai/dist/providers/data/*.json`，每个带视觉的模型都带着这一组），所以按模型对象判断
 * 「已声明」会让本模块对**所有有目录条目的模型**都变成空操作 —— 也就是永远空操作。
 * 15an 探针第一次跑出来就是目录那组数字，正是这个原因。
 * 唯一算「用户声明」的地方是用户自己的 `models.json`（`models[]` 条目或 `modelOverrides`），
 * 那才是人的显式选择；目录里的同名字段是库的默认值，不是选择。
 */

/** pi 的 `ModelInputLimits.images.resize` 形状（schema 见 pi-ai `model-schema`）。 */
export interface ImageResizeLimits {
  maxWidth: number;
  maxHeight: number;
  maxBytes: number;
  jpegQuality: number;
}

/**
 * 只在**用户**没有在 `models.json` 里声明时填充的默认值（目录预置的同名字段会被它换掉）。
 *
 * 四个字段都给全：`resizeOptions` 是整体替换语义，只填一个字段会让 pi 用默认值补其余字段
 * （等于把 4.5MB 又放回来），所以「填充」必须是一次完整的声明。
 */
export const DEFAULT_IMAGE_RESIZE_LIMITS: ImageResizeLimits = {
  maxWidth: 1568,
  maxHeight: 1568,
  maxBytes: 1_000_000,
  jpegQuality: 82,
};

/** 结构化约束：pi 的 `Model.inputLimits` 满足它，`Model` 因此可以原样传进来并原类型返回。 */
export interface ImageLimitModelShape {
  inputLimits?: {
    maxRequestBytes?: number;
    images?: {
      resize?: Partial<ImageResizeLimits>;
      maxPerMessage?: number;
      maxPerRequest?: number;
    };
  };
}

/**
 * 用户在 `models.json` 里为这个 provider+model 声明的缩放上限，没声明就是 `null`。
 *
 * 两处都算（pi 的合成顺序见 `pi-coding-agent/dist/core/provider-composer.js`：
 * `modelOverrides.<id>` 是**最上层**的用户配置，在 `models[]` 之后套用），所以先看
 * `modelOverrides`，再看 `models[]` 里 `id === modelId` 的那一条。两处都写时 override 赢 ——
 * 那是 pi 自己的优先级，不是我们另定一套。
 *
 * 读的是用户手写的 JSON，**绝不 throw**：一个手滑的 `"providers": "x"` 只该让这里答
 * 「没有声明」，不该让会话启动炸掉。取值走 `parseImageResizeLimits()`（同一条
 * 「只认四个正数」的规则），所以 `{maxBytes: 0}` / 字符串 / 缺字段都等价于没声明。
 */
export function userDeclaredImageResize(
  modelsJson: unknown,
  provider: string,
  modelId: string,
): Partial<ImageResizeLimits> | null {
  if (!modelsJson || typeof modelsJson !== "object") return null;
  const providers = (modelsJson as { providers?: unknown }).providers;
  if (!providers || typeof providers !== "object") return null;
  const entry = (providers as Record<string, unknown>)[provider];
  if (!entry || typeof entry !== "object") return null;
  const providerConfig = entry as { models?: unknown; modelOverrides?: unknown };

  if (providerConfig.modelOverrides && typeof providerConfig.modelOverrides === "object") {
    const override = (providerConfig.modelOverrides as Record<string, unknown>)[modelId];
    const declared = resizeOfOverride(override);
    if (declared) return declared;
  }
  if (Array.isArray(providerConfig.models)) {
    for (const model of providerConfig.models) {
      if (!model || typeof model !== "object") continue;
      if ((model as { id?: unknown }).id !== modelId) continue;
      return parseImageResizeLimits(
        (model as { inputLimits?: { images?: { resize?: unknown } } }).inputLimits?.images?.resize,
      );
    }
  }
  return null;
}

/** `modelOverrides.<id>.inputLimits.images.resize`，形状同 `models[]` 条目。 */
function resizeOfOverride(override: unknown): Partial<ImageResizeLimits> | null {
  if (!override || typeof override !== "object") return null;
  return parseImageResizeLimits(
    (override as { inputLimits?: { images?: { resize?: unknown } } }).inputLimits?.images?.resize,
  );
}

/**
 * 给模型补上图片缩放上限；用户在 `models.json` 里声明过就原样返回。
 *
 * **为什么由调用方传 `userDeclared`、而不是在这里看 `model.inputLimits`：** 见文件头 ——
 * 目录数据把 2000/4.5MB 烧进了每个视觉模型，模型对象上的「已声明」分不出人和库。
 * 调用方持有 `models.json`，才有资格回答「这是不是用户写的」。`userDeclared` 非 `null` ⇒
 * **返回同一个对象**（身份相等，零拷贝）：用户写多少就是多少，我们连 `maxBytes` 都不上限。
 *
 * **克隆，绝不就地改。** `modelRuntime.getModel()` 给的是共享目录对象：直接写
 * `inputLimits` 会把一个会话级的默认值变成全局默认值，污染所有其它会话（与
 * `withContextBudget` 同一条规矩）。覆盖是**整体替换** `resize`：目录里的 4.5MB 必须被
 * 我们的默认值换掉，合并只会把 4.5MB 留下来。
 *
 * 其余字段（`images.maxPerMessage` / `maxPerRequest` / `inputLimits.maxRequestBytes`）
 * 逐个展开保留：这个函数只负责「换 resize」，顺手丢掉别人的字段就是另一类静默降级。
 *
 * `options` 没有默认值是有意的：一个静默的缺省会让调用方漏传时悄悄退回「永远空操作」，
 * 而那正是这个模块第一版翻车的方式。
 */
export function withImageResizeLimits<T extends ImageLimitModelShape>(
  model: T,
  options: { userDeclared: Partial<ImageResizeLimits> | null },
): T {
  if (options.userDeclared) return model;
  const inputLimits = model.inputLimits ?? {};
  const images = inputLimits.images ?? {};
  return {
    ...model,
    inputLimits: {
      ...inputLimits,
      images: { ...images, resize: { ...DEFAULT_IMAGE_RESIZE_LIMITS } },
    },
  } as T;
}

/**
 * `get_state` 的线上投影：只保留四个数字字段，没有就是 `null`。
 *
 * 与 `parseContextBudget` 同一类东西 —— 一个闭集，没有自由文本、没有路径，所以浏览器
 * 拿到的只是「生效的缩放上限是什么」。返回 `Partial` 是因为模型可以只声明一部分字段
 * （那时 pi 自己补默认值），把缺失的字段编成 0 会是假的「上限为 0」。
 */
export function parseImageResizeLimits(value: unknown): Partial<ImageResizeLimits> | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const out: Partial<ImageResizeLimits> = {};
  for (const key of ["maxWidth", "maxHeight", "maxBytes", "jpegQuality"] as const) {
    const n = source[key];
    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[key] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}
