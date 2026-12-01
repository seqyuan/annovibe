/**
 * 上下文用量分桶（纯函数，可单测）。
 *
 * 背景：pi 的 `get_state` 只给出 `contextUsage: { percent, contextWindow, tokens }`，
 * **没有**精确的 token 分桶。但 Annovibe 自己就在拼装系统提示，所以每一部分的
 * **字符数**在组合时就是精确已知的（`lib/prompt-sections.ts`）。
 *
 * 两条路径：
 * - 有 `sections` → **5 段**（人格与记忆 / 工具与项目指令 / 技能 / 运行时指令 / 消息与其他），
 *   前四段的字符数精确，token 列仍是 chars/4 粗估；
 * - 无 `sections` → 原来的 **2 段**（系统提示粗估 + 对话），老服务端的退路。
 *
 * 无论哪条，**token 一律是粗估**（4 字符 ≈ 1 token，中文偏低估），`estimated: true`
 * 让 UI 明说。真正的精确值只有 `tokens`（pi 的 usage 统计）与分段的 `chars`。
 */

import type { PromptSectionChars } from "./prompt-sections";

export interface ContextBreakdownInput {
  /** 上下文窗口（tokens）。<= 0 时 percent 记为 0。 */
  contextWindow: number;
  /** 当前已用 tokens，来自 pi 的 usage 统计（唯一精确值）。 */
  tokens: number;
  /** 可选：当前系统提示原文，只用于字符数粗估（无 sections 时的退路）。 */
  systemPrompt?: string | null;
  /**
   * 可选：组合时记下的**精确字符数**分段（`lib/prompt-sections.ts`）。
   * 有它就走 5 段，没有就退回原来的 2 段粗估 —— 老服务端不发这个字段，
   * 那不是「空提示」的测量结果，不能当 0 用。
   */
  sections?: PromptSectionChars | null;
}

export interface ContextBreakdownSegment {
  key: string;
  label: string;
  tokens: number;
  estimated: boolean;
  /** 精确字符数（仅分段实测路径有）；token 列仍是 chars/4 粗估。 */
  chars?: number;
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

/** 5 段的标签与顺序，唯一来源。 */
const SECTION_LABELS: Array<{ key: keyof PromptSectionChars; label: string }> = [
  { key: "persona", label: "人格与记忆" },
  { key: "tools", label: "工具与项目指令" },
  { key: "skills", label: "技能" },
  { key: "runtime", label: "运行时指令" },
];

function toNonNegativeInt(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

export function buildContextBreakdown(input: ContextBreakdownInput): ContextBreakdown {
  const window = toNonNegativeInt(input.contextWindow);
  const used = toNonNegativeInt(input.tokens);
  const remaining = Math.max(0, window - used);
  const percent = window > 0 ? Math.min(1, Math.max(0, used / window)) : 0;

  // 分段实测路径：四个系统段的字符数在组合时精确已知。全为 0 意为「没有系统提示」
  // （不是「没测量」—— 后者由 sections 为 null 表达），此时退回单段 used。
  const sections = input.sections ?? null;
  const sectionChars = sections
    ? sections.persona + sections.tools + sections.skills + sections.runtime
    : 0;

  if (sections && sectionChars > 0) {
    const systemSegments: ContextBreakdownSegment[] = SECTION_LABELS
      .filter(({ key }) => sections[key] > 0)
      .map(({ key, label }) => ({
        key,
        label,
        tokens: Math.ceil(sections[key] / CHARS_PER_TOKEN),
        estimated: true,
        chars: sections[key],
      }));
    const systemEstimate = systemSegments.reduce((sum, s) => sum + s.tokens, 0);
    // 最后一段是减法，不是测量：除了消息，它还含工具 schema / 图片等未归因部分，
    // 所以叫「消息与其他」而不是「对话」。粗估超过 used 时钳到 0（同 2 段路径的约定）。
    const restEstimate = Math.max(0, used - systemEstimate);
    return {
      used,
      window,
      remaining,
      percent,
      systemPromptEstimate: systemEstimate,
      conversationEstimate: restEstimate,
      segments: [
        ...systemSegments,
        { key: "conversation", label: "消息与其他", tokens: restEstimate, estimated: true },
      ],
    };
  }

  // 退路：没有任何提示原文（null / undefined / 空白）时不做分桶，只报一个精确的 used 段。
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
