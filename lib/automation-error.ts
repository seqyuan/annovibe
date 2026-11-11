/**
 * 定时任务的失败词表 —— **纯模块，零 import，零 IO**。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §7（失败分类，封闭集）。
 *
 * 一张表同时回答三个问题，所以它只能有一份：
 *
 * 1. **哪些失败值得再试**（`countsAsFailure`）—— 决定 `consecutiveFailures` 是否 `+1`，
 *    也就是决定一个任务会不会因为"浏览器正开着这个会话"被连续记 10 次然后自动禁用。
 *    `session_busy` / `session_missing` / `downgraded` 都不是任务本身的毛病：
 *    - `session_busy`：用户正在用，下一槽再来就是；
 *    - `session_missing`：重建会静默丢历史（§5.4），重试 10 次也不会把文件变回来；
 *    - `downgraded`：这是**一次成功的运行**（只读），只是留痕。
 * 2. **给用户看的中文文案**（`automationErrorText`）—— 路由只回 code，UI 本地化，
 *    与 `lib/model-selection-error.ts` 同一个口径：错误码是机器词汇，文案是人的词汇，
 *    两者都不许出现在对方的位置上。
 * 3. **任意输入 → 闭集成员**（`asAutomationErrorCode`）—— 磁盘上的 `lastErrorCode`
 *    是前向兼容字段（旧版本写的、人手改的都可能不是已知值），读进来必须落到 `internal`
 *    而不是把未知字符串一路带到 UI 或审计行里。
 *
 * `null` 的含义是「这一次没有错误码」（成功，或调用方说不出原因）。它**不是**一次失败：
 * `countsAsFailure(null) === false`。而「有状态但没给码」的结算由 `lib/automation-decisions.ts`
 * 归一成 `internal`（§7 表尾：其余 → 计入）。这两句话不矛盾，是同一个规则的两面：
 * 无码 ≠ 失败；有失败而说不出码 ⇒ 就是 `internal`。
 */

/** §7 的封闭集。新增值要同时改这张表、文案表和 `lib/automation-error.test.mjs`。 */
export type AutomationErrorCode =
  | "timeout"
  | "provider_error"
  | "prompt_rejected"
  | "session_busy"
  | "session_missing"
  | "cwd_missing"
  | "downgraded"
  | "interrupted"
  | "internal";

/**
 * 闭集的**唯一顺序来源**（稳定顺序 = §7 表的顺序）。
 *
 * 导出是为了让测试与未来的 UI 都能遍历它，而不是各自抄一份数组 —— 抄一份就等于
 * 造了第二个封闭集，加一个码时必然漏掉一处。
 */
export const AUTOMATION_ERROR_CODES: readonly AutomationErrorCode[] = [
  "timeout",
  "provider_error",
  "prompt_rejected",
  "session_busy",
  "session_missing",
  "cwd_missing",
  "downgraded",
  "interrupted",
  "internal",
];

const CODE_SET: ReadonlySet<string> = new Set<string>(AUTOMATION_ERROR_CODES);

/**
 * 文案表（§7 最后一列）。
 *
 * 刻意**不含**会话 id / 路径 / 模型名：这些文案会出现在状态条与任务列表里，
 * 而任务可能来自另一个项目；把路径拼进一句通用文案里就是把 `/api/automations`
 * 的最小化承诺（§14：不返回任务 cwd）绕开。
 */
const TEXT: Readonly<Record<AutomationErrorCode, string>> = {
  timeout: "运行超时",
  provider_error: "模型调用失败",
  prompt_rejected: "提示词被拒绝",
  session_busy: "会话占用中，已跳过",
  session_missing: "任务会话已丢失",
  cwd_missing: "项目目录不可用",
  downgraded: "已降级为只读工具",
  interrupted: "上次运行被中断",
  internal: "内部错误",
};

/** 「不值得再试」的三个码 —— 只有这三个是 `false`（§7），其余（含 `internal`）都是 `true`。 */
const NON_FAILURE_CODES: ReadonlySet<string> = new Set<AutomationErrorCode>([
  "session_busy",
  "session_missing",
  "downgraded",
]);

/** 未知码落点（也是 §7 的兜底行）。 */
export const FALLBACK_ERROR_CODE: AutomationErrorCode = "internal";

/**
 * 任意输入 → 闭集成员。未知字符串、`null`、`undefined`、数字、对象一律 `internal`。
 *
 * 注意它**不是**「这次有没有错」的判据（那是 `countsAsFailure`）：`asAutomationErrorCode(null)`
 * 是为了给「必须有一个码」的位置（审计行、`lastErrorCode`）一个非空值。
 */
export function asAutomationErrorCode(value: unknown): AutomationErrorCode {
  return typeof value === "string" && CODE_SET.has(value)
    ? (value as AutomationErrorCode)
    : FALLBACK_ERROR_CODE;
}

/**
 * 只有"值得再试一次"的失败才推进退避（§7）。
 *
 * - `null` / `undefined` → `false`：没有错误码就不是一次失败（成功就是无码）。
 * - 未知字符串 → `true`：它等价于 `internal`（§7 表尾「其余 → 计入」）。这里刻意
 *   **fail-safe**：一个说不出原因的失败应当最终把任务停掉，而不是无限重试。
 */
export function countsAsFailure(code: AutomationErrorCode | null | undefined): boolean {
  if (code === null || code === undefined) return false;
  return !NON_FAILURE_CODES.has(code);
}

/** 闭集 → 中文文案；未知 / `null` → `internal` 的文案。 */
export function automationErrorText(code: AutomationErrorCode | null | undefined): string {
  return TEXT[asAutomationErrorCode(code)];
}
