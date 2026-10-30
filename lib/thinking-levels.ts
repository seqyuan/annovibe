/**
 * Thinking levels, in one place.
 *
 * The SDK exposes `THINKING_LEVEL_OPTIONS` internally (dist/core/defaults.js)
 * but not through its public entry, and the previous copies in
 * `components/ComposerModelMenu.tsx`, `components/ModelsConfig.tsx` and
 * `app/api/models/route.ts` had all silently dropped `"max"` — a model that
 * supports it could never be selected in the UI.
 *
 * `lib/thinking-levels.test.mjs` pins this list to the SDK's own array, so an
 * SDK upgrade that adds or removes a level fails the test instead of drifting.
 */

/** Every level pi accepts, in display order. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * The composer adds `"auto"` on top: it means "do not send a level and let pi
 * resolve one", so it is a UI-only pseudo level.
 */
export const COMPOSER_THINKING_LEVELS = ["auto", ...THINKING_LEVELS] as const;
export type ComposerThinkingLevel = (typeof COMPOSER_THINKING_LEVELS)[number];

export const THINKING_LEVEL_DESC: Record<ComposerThinkingLevel, string> = {
  auto: "沿用 pi 默认设置",
  off: "关闭推理",
  minimal: "最少推理",
  low: "低强度推理",
  medium: "中等推理",
  high: "高强度推理",
  xhigh: "最高强度推理",
  max: "最高强度（模型支持时）",
};

export function isThinkingLevel(value: string): value is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

/**
 * Levels to offer for one model.
 *
 * `available` comes from `getSupportedThinkingLevels()`; `null`/`undefined`
 * means "unknown", in which case every level is offered (pi clamps unsupported
 * ones). `"auto"` is always first.
 */
export function composerLevelsFor(
  available: readonly string[] | null | undefined,
): ComposerThinkingLevel[] {
  if (!available) return [...COMPOSER_THINKING_LEVELS];
  const allowed = new Set(available);
  return COMPOSER_THINKING_LEVELS.filter((level) => level === "auto" || allowed.has(level));
}

/**
 * compat 兜底路径（`ModelRuntime` 不可用）下的思考等级推导。
 *
 * 语义必须与 pi 的 `getSupportedThinkingLevels()` 一致：
 * - 非 reasoning 模型只有 `off`；
 * - `thinkingLevelMap[level] === null` 表示显式不支持，排除；
 * - `xhigh` / `max` 只有映射存在时才支持，其余档位默认支持。
 */
export function fallbackThinkingLevelsFor(model: {
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null> | null;
}): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    return (level !== "xhigh" && level !== "max") || mapped !== undefined;
  });
}
