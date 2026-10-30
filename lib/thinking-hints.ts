/**
 * 「推理强度」并非所有模型都接受：给 composer 的 effort pane 提供一行低调的说明。
 *
 * 三态来自 `/api/models` 的 `thinkingLevels` 映射：
 * - `undefined` / `null` —— 服务端没有这个模型的档位信息（旧目录、compat 兜底、
 *   自定义模型没声明 reasoning）。pi 会自己钳到支持的最大档，但用户在 UI 里的
 *   选择可能没有效果，所以要提示「可能被忽略」；
 * - `["off"]` —— 模型/供应商不接受推理强度参数。这是**唯一**的现实形态：
 *   SDK 的 `getSupportedThinkingLevels()` 对非 reasoning 模型返回 `["off"]`，
 *   服务端的兜底 `fallbackThinkingLevelsFor()` 同样是 `["off"]`，所以
 *   `/api/models` 下发的数组永远不会是空数组 `[]`（`[]` 只做防御性处理）；
 * - 其余（含 `["off","high"]`）—— 已知且可调，正常渲染档位，**不需要**提示
 *   （`hint` 为 `null`）。
 *
 * 纯函数、无 import：`npm test` 直接跑。
 */
export type ThinkingAvailabilityKind = "known" | "unknown" | "unsupported";

export interface ThinkingAvailability {
  kind: ThinkingAvailabilityKind;
  /** 要渲染的一行灰字；`known` 时为 `null`（什么都不显示）。 */
  hint: string | null;
}

export const THINKING_UNKNOWN_HINT = "该模型未声明可用档位，选择可能被忽略";
export const THINKING_UNSUPPORTED_HINT = "该模型/供应商不接受推理强度参数";

export function describeThinkingAvailability(
  available: readonly string[] | null | undefined,
): ThinkingAvailability {
  if (available === null || available === undefined) {
    return { kind: "unknown", hint: THINKING_UNKNOWN_HINT };
  }
  // `["off"]` = 只有「关闭」一档，等于不接受推理强度参数。
  // `[]` 不会由 `/api/models` 产出，但当成同一种「没有可调档位」处理更稳。
  if (available.length === 0 || (available.length === 1 && available[0] === "off")) {
    return { kind: "unsupported", hint: THINKING_UNSUPPORTED_HINT };
  }
  return { kind: "known", hint: null };
}
