/**
 * run 状态的**唯一一张表**。两个消费方：服务端投影（`lib/subagent-control-projection.ts`
 * 的 `ASYNC_STATES`，闭合枚举校验）与客户端控制面（`lib/subagent-control.ts` 的
 * `SUBAGENT_TERMINAL_STATES`，决定 `stopping` / `interrupting` 什么时候能清）。
 *
 * 为什么必须是一张表：这两份枚举曾经各写各的，上游 `ASYNC_STATES` 有 `rejected`
 * 与 `partial`，终态表却没有 —— 被上游拒绝的 run 于是显示成 `stopping` 并一直灰着
 * （按钮按不动、也不能解释）直到 60 s 的惰性降级。**任何"再补一个状态名"的改动
 * 都只改这张表**，不要在消费方另起一个数组。
 *
 * `terminal` 的判据是**「这个 run 还会不会再变」**，不是「成不成功」：
 * - `complete` / `failed` / `stopped`：跑完了，成功、失败、被停。
 * - `partial`：上游的「结束但有缺」（有输出但部分结果缺失）—— 已经结束，没有
 *   输入通道，也不再有终态会来。漏掉它，行会停在 `stopping`。
 * - `rejected`：上游在启动前就拒了这个 run（并发上限 / 参数不合法）—— 它从来没
 *   跑过，但**它也不会再变成别的状态**。漏掉它，行同样停在 `stopping`。
 * - `completed`：本地/历史拼写（会话文件与旧快照里的写法），与 `complete` 同义。
 * - `gone`：本地观测（`lib/subagent-control.ts` 的 30 s 宽限），意思是「我不知道
 *   它怎么了，但它已经不在快照里了」。它是终态：再等下去也等不到观测。
 *
 * 非终态（还在变）：`queued`（排队）/ `running`（在跑）/ `paused`（暂停但可恢复）。
 *
 * `upstream: true` 表示这是 pi-subagents `ASYNC_STATES` 里的写法（服务端投影拿它
 * 校验枚举）；`completed` / `gone` 是本仓库自造的显示状态，不该出现在上游回包里，
 * 所以投影不接受它们。
 *
 * 除 `import type` 外零导入，`npm test` 直接加载。
 */

export interface SubagentRunStateDefinition {
  state: string;
  /** 终态：不会再变（成功、失败、被停、被拒、结束但有缺、已消失）。 */
  terminal: boolean;
  /** 上游 `ASYNC_STATES` 的写法（服务端投影的闭合枚举只认这些）。 */
  upstream: boolean;
}

export const SUBAGENT_RUN_STATE_TABLE: readonly SubagentRunStateDefinition[] = Object.freeze([
  { state: "queued", terminal: false, upstream: true },
  { state: "running", terminal: false, upstream: true },
  { state: "complete", terminal: true, upstream: true },
  { state: "failed", terminal: true, upstream: true },
  { state: "partial", terminal: true, upstream: true },
  { state: "paused", terminal: false, upstream: true },
  { state: "stopped", terminal: true, upstream: true },
  { state: "rejected", terminal: true, upstream: true },
  // 本地/历史拼写与本地观测，见文件头。
  { state: "completed", terminal: true, upstream: false },
  { state: "gone", terminal: true, upstream: false },
] as const satisfies readonly SubagentRunStateDefinition[]);

/** 上游回包里可能出现的状态（投影的闭合枚举，顺序沿用原表）。 */
export const SUBAGENT_UPSTREAM_RUN_STATES: readonly string[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE.filter((entry) => entry.upstream).map((entry) => entry.state),
);

/** 终态集合（客户端控制面用：只有它们能清 `stopping` / `interrupting`）。 */
export const SUBAGENT_TERMINAL_RUN_STATES: readonly string[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE.filter((entry) => entry.terminal).map((entry) => entry.state),
);

/** 非终态集合，仅用于断言与测试（「这个状态还允许按键吗」）。 */
export const SUBAGENT_LIVE_RUN_STATES: readonly string[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE.filter((entry) => !entry.terminal).map((entry) => entry.state),
);
