/**
 * 手动压缩落定后的结果文案（P2b 成本 + P2c「不收缩」只报告）。
 *
 * P2c：默认路径 `appendCompaction` 先落盘再算 `estimatedTokensAfter`，事后拒绝是把一次
 * 已成功的压缩谎报为失败；且 before（usage 锚定）与 after（chars/4 高估）量纲不一致，
 * 「after ≥ before」可在真实收缩时成立。所以不收缩**只追加一句估算口径提示**，不是错误。
 */

export interface CompactionOutcomeInput {
  tokensBefore?: number | null;
  tokensAfter?: number | null;
  reducedBy?: number | null;
  /** 摘要调用的 usage.cost.total（美元）；null = SDK 未报。 */
  cost?: number | null;
}

export const COMPACTION_NO_SHRINK_NOTE =
  "本次压缩未明显缩小上下文（估算），可能是保留尾部较大或摘要偏长";

function formatCost(cost: number): string {
  return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

/** 没有任何 token 反馈时返回 null（与旧行为一致：不显示信息行）。 */
export function describeCompactionOutcome(input: CompactionOutcomeInput): string | null {
  const { tokensBefore, tokensAfter, reducedBy, cost } = input;
  const hasTokens = reducedBy != null || tokensBefore != null || tokensAfter != null;
  if (!hasTokens && cost == null) return null;

  const parts: string[] = [];
  if (reducedBy != null) {
    parts.push(`Compacted ~${tokensBefore ?? "?"} → ~${tokensAfter ?? "?"} tokens (−${reducedBy})`);
  } else if (tokensBefore != null || tokensAfter != null) {
    parts.push(`Compacted ~${tokensBefore ?? "?"} → ~${tokensAfter ?? "?"} tokens`);
  }

  const noShrink = reducedBy === 0
    || (tokensBefore != null && tokensAfter != null && tokensAfter >= tokensBefore);
  if (noShrink) parts.push(COMPACTION_NO_SHRINK_NOTE);

  if (cost != null) parts.push(`摘要成本 ${formatCost(cost)}`);

  return parts.join(" · ");
}