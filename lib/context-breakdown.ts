/**
 * 上下文用量分桶（纯函数，可单测）。
 *
 * 背景：pi 的 `get_state` 只给出 `contextUsage: { percent, contextWindow, tokens }`，
 * **没有**「系统提示 / 工具 / 对话」的精确 token 分桶。因此这里的分桶一律是
 * **字符数粗估**（4 字符 ≈ 1 token），只用于给出量级；标注 `estimated: true` 让 UI
 * 明确告诉用户「这不是精确数字」。真正的精确值只有 `tokens`（来自 pi 的 usage 统计）。
 */

export interface ContextBreakdownInput {
  /** 上下文窗口（tokens）。<= 0 时 percent 记为 0。 */
  contextWindow: number;
  /** 当前已用 tokens，来自 pi 的 usage 统计（唯一精确值）。 */
  tokens: number;
  /** 可选：当前系统提示原文，只用于字符数粗估。 */
  systemPrompt?: string | null;
}

export interface ContextBreakdownSegment {
  key: string;
  label: string;
  tokens: number;
  estimated: boolean;
}

export interface ContextBreakdown {
  used: number;
  window: number;
  remaining: number;
  /** used / window，已钳到 0..1。 */
  percent: number;
  /** 系统提示 token 粗估（字符数 / 4）；无 systemPrompt 时为 null。 */
  systemPromptEstimate: number | null;
  /** 对话 token 粗估（used - systemPromptEstimate，不小于 0）；无 systemPrompt 时为 null。 */
  conversationEstimate: number | null;
  segments: ContextBreakdownSegment[];
}

/** 4 字符 ≈ 1 token 的粗估系数（英文大致成立，中文偏低估，只用于量级）。 */
const CHARS_PER_TOKEN = 4;

function toNonNegativeInt(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

export function buildContextBreakdown(input: ContextBreakdownInput): ContextBreakdown {
  const window = toNonNegativeInt(input.contextWindow);
  const used = toNonNegativeInt(input.tokens);
  const remaining = Math.max(0, window - used);
  const percent = window > 0 ? Math.min(1, Math.max(0, used / window)) : 0;

  // 没有任何提示原文（null / undefined / 空白）时不做分桶，只报一个精确的 used 段。
  const prompt = typeof input.systemPrompt === "string" ? input.systemPrompt : "";
  const hasPrompt = prompt.trim().length > 0;

  const systemPromptEstimate = hasPrompt ? Math.ceil(prompt.length / CHARS_PER_TOKEN) : null;
  const conversationEstimate = systemPromptEstimate === null
    ? null
    : Math.max(0, used - systemPromptEstimate);

  const segments: ContextBreakdownSegment[] = systemPromptEstimate !== null && conversationEstimate !== null
    ? [
        { key: "system", label: "系统提示", tokens: systemPromptEstimate, estimated: true },
        { key: "conversation", label: "对话", tokens: conversationEstimate, estimated: true },
      ]
    : [{ key: "used", label: "已用", tokens: used, estimated: false }];

  return {
    used,
    window,
    remaining,
    percent,
    systemPromptEstimate,
    conversationEstimate,
    segments,
  };
}
