/**
 * 模型可见性开关的纯逻辑（P4b，tech-debt §65）—— 零 import，`npm test` 直接加载。
 *
 * 写入目标是 pi 的 `settings.json` → `enabledModels`（pattern 列表：glob / fuzzy /
 * `provider/modelId` 精确项 / 可选 `:thinkingLevel` 后缀）。**没有排除语法**，所以
 * 「隐藏一个模型」只能把当前可见集合物化为**显式列表**（`provider/modelId`，带档位 pin）
 * 再删掉那一项；开启一个隐藏模型就是往这份显式列表里加回它。
 *
 * 两条硬规则（被 lib/model-visibility.test.mjs 钉住）：
 * - **至少保留一个可见模型**：隐藏最后一个可见模型被拒绝（`last-visible`）。
 * - **物化保留档位 pin**：`pins` 是 `provider:id` 键（`model-scope` 的口径），
 *   pattern 写作 `provider/id:level`。
 *
 * 物化的后果（UI 必须如实告知）：一旦写过显式列表，之后新增的模型默认不可见，
 * 需要再次打开。`enabledModels` 为 `undefined`（无 scope）时同样适用——要隐藏一个模型
 * 就必须开始写列表。
 */

export interface VisibilityModelInput {
  provider: string;
  id: string;
}

export type VisibilityToggleResult =
  | { ok: true; patterns: string[] }
  | { ok: false; code: "unknown-model" | "last-visible" };

/** `provider/id`——与 visibility API 的 `key` 口径一致。 */
export function visibilityModelKey(model: VisibilityModelInput): string {
  return `${model.provider}/${model.id}`;
}

/**
 * 把可见集合物化为显式 `enabledModels` pattern 列表（顺序跟 `models` 数组）。
 * `pins` 以 `provider:id` 为键（`model-scope` 的 `thinkingLevelPins` 口径），
 * 命中的项写成 `provider/id:level`。
 */
export function materializeVisibilityPatterns(
  models: readonly VisibilityModelInput[],
  visibleKeys: ReadonlySet<string>,
  pins: Readonly<Record<string, string>>,
): string[] {
  const patterns: string[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    const key = visibilityModelKey(model);
    if (seen.has(key) || !visibleKeys.has(key)) continue;
    seen.add(key);
    const level = pins[`${model.provider}:${model.id}`];
    patterns.push(level ? `${key}:${level}` : key);
  }
  return patterns;
}

/**
 * 切换一个模型的可见性 → 新的 `enabledModels` pattern 列表。
 *
 * - `key` 不在 `models` 里（不论想开想关）：`unknown-model`。
 * - 隐藏之后没有任何可见模型：`last-visible`（**不允许全关**）。
 * - 否则返回物化后的显式列表。
 */
export function applyVisibilityToggle(args: {
  models: readonly VisibilityModelInput[];
  visibleKeys: ReadonlySet<string>;
  pins: Readonly<Record<string, string>>;
  key: string;
  visible: boolean;
}): VisibilityToggleResult {
  const { models, visibleKeys, pins, key, visible } = args;
  const target = models.find((m) => visibilityModelKey(m) === key);
  if (!target) return { ok: false, code: "unknown-model" };

  const next = new Set(visibleKeys);
  if (visible) {
    next.add(key);
  } else {
    next.delete(key);
    if (next.size === 0) return { ok: false, code: "last-visible" };
  }
  return { ok: true, patterns: materializeVisibilityPatterns(models, next, pins) };
}

/** 当前 `enabledModels` 是否全是显式精确项（不含 glob / fuzzy）；UI 用它决定提示文案。 */
export function isExplicitPatternList(patterns: readonly string[] | null | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  return patterns.every((pattern) => {
    const base = pattern.replace(/:[a-z]+$/i, "");
    const slash = base.indexOf("/");
    return slash > 0 && !/[*?[\]]/.test(base);
  });
}
