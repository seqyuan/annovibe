/**
 * 独立手动压缩期间的「客户端持有」决策与队列（纯模块，npm test 可覆盖）。
 *
 * 背景见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P1：独立手动压缩
 * （`busyOperations.has("compact") && activePromptRunId === null`）期间发消息，
 * 稳态会被 running-feed 翻成 `agentRunning=true` 而走 steer，静默排进一个当下不会跑
 * 的队列；初始竞态窗口里则走 prompt 撞 409 被误报成「另一个 tab」。两者都不对。
 *
 * 这里只负责**决策**与**队列语义**；真正的 fetch / flush 由 `useAgentSession` 接线。
 * 持有只活在客户端，不引入服务端 parked-prompt 队列（那要重新解释 admission 围栏）。
 */

import type { ComposerSkill } from "./composer-skills.ts";

export interface CompactionHoldState {
  /** 本 tab 发起的 compact POST 尚在飞（handleCompact 同步置位）。 */
  manualCompactInFlight: boolean;
  /** 服务端 get_state / reconcile 报来的独立手动压缩标志。 */
  standaloneCompaction: boolean;
}

/**
 * 是否应当持有本次提交。**不读 `agentRunning`**：它在手动压缩时会被 feed 翻成 true，
 * 正是静默 steer 的成因。run 内自动压缩两个标志都为 false ⇒ 不持有，照旧 steer。
 */
export function shouldHoldCompactionSend(state: CompactionHoldState): boolean {
  return state.manualCompactInFlight || state.standaloneCompaction;
}

export interface HeldSubmission {
  id: string;
  text: string;
  /** 附件按约定不落盘（见 draft-store）；这里只在内存里随持有保存，刷新即丢。 */
  images?: unknown[];
  documents?: unknown[];
  skill?: ComposerSkill;
}

/** 追加一条持有提交。**绝不覆盖**：压缩几十秒内发第二条必须排队，否则静默丢消息。 */
export function enqueueHeldSubmission(
  queue: readonly HeldSubmission[],
  submission: HeldSubmission,
): HeldSubmission[] {
  return [...queue, submission];
}

/**
 * 取出全部持有提交并清空队列。幂等：空队列再 drain 仍是空，所以多个 flush 触发点
 * （POST 落定 / reconcile running=false）重复调用不会重复投递。
 */
export function drainHeldSubmissions(queue: readonly HeldSubmission[]): {
  flush: HeldSubmission[];
  next: HeldSubmission[];
} {
  if (queue.length === 0) return { flush: [], next: [] };
  return { flush: [...queue], next: [] };
}

/** 刷新 / 切 session 后把持有文本恢复成草稿（不自动发送）。附件不恢复。 */
export function heldSubmissionsDraftText(queue: readonly HeldSubmission[]): string {
  return queue
    .map((submission) => submission.text)
    .filter((text) => text.trim().length > 0)
    .join("\n\n");
}