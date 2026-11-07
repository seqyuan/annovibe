/**
 * run 状态的**唯一一张表**。消费方：服务端投影（`lib/subagent-control-projection.ts`
 * 的 `ASYNC_STATES` / `STOP_STATES`，闭合枚举校验）、客户端控制面
 * （`lib/subagent-control.ts` 的 `SUBAGENT_TERMINAL_STATES` 与 `deriveRowActions()`
 * 的 live 集合）、快照解析（`lib/subagent-widget.ts` 的 `NODE_STATES`）。
 *
 * 为什么必须是一张表：这些枚举曾经各写各的（实测手写过 4 份），上游 `ASYNC_STATES`
 * 有 `rejected` 与 `partial`，终态表却没有 —— 被上游拒绝的 run 于是显示成 `stopping`
 * 并一直灰着（按钮按不动、也不能解释）直到 60 s 的惰性降级。**任何"再补一个状态名"
 * 的改动都只改这张表**，不要在消费方另起一个数组。
 *
 * `terminal` 的判据是**「这个 run 还会不会再变」**，不是「成不成功」：
 * - `complete` / `failed` / `stopped`：跑完了，成功、失败、被停。
 * - `partial`：上游的「结束但有缺」（有输出但部分结果缺失）—— 已经结束，没有
 *   输入通道，也不再有终态会来。漏掉它，行会停在 `stopping`。
 * - `rejected`：上游在启动前就拒了这个 run（并发上限 / 参数不合法）—— 它从来没
 *   跑过，但**它也不会再变成别的状态**。漏掉它，行同样停在 `stopping`。
 * - `paused`：**终态**，与上游一致。见下面的「paused 是终态」一节。
 * - `completed`：本地/历史拼写（会话文件与旧快照里的写法），与 `complete` 同义。
 * - `gone`：本地观测（`lib/subagent-control.ts` 的 30 s 宽限），意思是「我不知道
 *   它怎么了，但它已经不在快照里了」。它是终态：再等下去也等不到观测。
 *
 * 非终态（还在变）：`queued`（排队）/ `running`（在跑）。
 *
 * ## paused 是终态（0.8.192 裁决，审计 R6-F1）
 *
 * 上游 `pi-subagents` 的 `terminalState()` 把 `paused` 列为终态并为它写 `endedAt`：
 *
 * ```js
 * function terminalState(state) {
 *   return state === "complete" || state === "failed" || state === "partial"
 *       || state === "paused" || state === "stopped" || state === "rejected";
 * }
 * ```
 *
 * 本仓库此前标 `terminal: false`（"暂停但可恢复"），**同时**在 `deriveRowActions()`
 * 里允许对 paused 的 run 根节点发 `stop`。那正是 60 s 灰按钮循环的成因：stop 被受理
 * → 行 `stopping` → 权威快照每一次都回 `paused`（不是终态，清不掉 pending）→ 60 s
 * 降级成「已请求，仍在运行」→ 按钮又出现 → 可以再点一次，永远循环。
 *
 * 裁决：**让 `paused` 与上游一致（终态）**，并**同时**删掉 `deriveRowActions()` 里
 * 「paused 根节点可以 stop」那一条。没有选「保留非终态、只删 stop 条件」因为：
 * ①那样 client 与 upstream 对同一个词仍然给出相反答案，任何读代码的人都要再猜一次；
 * ②它只挡住"再点一次"，挡不住「stop 一个 running 的 run、上游把它变成 paused」这条路
 * —— 回执状态就是 `paused`（`STOP_STATES` 里本来就有它），pending 依然清不掉，
 * 那一次仍然要灰满 60 s，只是不能重犯。终态判据一处对齐，两条路径一起好。
 *
 * 显示层的例外：paused 的行仍然列在面板的 `Active` 段（它需要人的注意力），
 * 但控制面上它已经"结束"了 —— 没有按钮、没有 pending。
 *
 * `upstream: true` 表示这是 pi-subagents `ASYNC_STATES` 里的写法（快照解析与
 * 回执投影拿它校验枚举）；`completed` / `gone` 是本仓库自造的显示状态，不该出现在
 * 上游回包里，所以投影不接受它们。
 *
 * 除 `import type` 外零导入，`npm test` 直接加载。
 */

export interface SubagentRunStateDefinition {
  state: string;
  /** 终态：不会再变（成功、失败、被停、被拒、结束但有缺、已暂停、已消失）。 */
  terminal: boolean;
  /** 上游 `ASYNC_STATES` 的写法（快照 / 回执投影的闭合枚举只认这些）。 */
  upstream: boolean;
}

/**
 * `as const satisfies`：逐项的字面量类型要保留下来，`SubagentRunState` 才能是
 * 联合类型而不是 `string` —— 消费方（`lib/subagent-widget.ts` 的
 * `SubagentNodeState`、`lib/types.ts` 的 `SubagentStopReceipt.state`）靠它兜住
 * "手写第四份枚举"的机会。
 */
export const SUBAGENT_RUN_STATE_TABLE = Object.freeze([
  { state: "queued", terminal: false, upstream: true },
  { state: "running", terminal: false, upstream: true },
  { state: "complete", terminal: true, upstream: true },
  { state: "failed", terminal: true, upstream: true },
  { state: "partial", terminal: true, upstream: true },
  { state: "paused", terminal: true, upstream: true },
  { state: "stopped", terminal: true, upstream: true },
  { state: "rejected", terminal: true, upstream: true },
  // 本地/历史拼写与本地观测，见文件头。
  { state: "completed", terminal: true, upstream: false },
  { state: "gone", terminal: true, upstream: false },
] as const satisfies readonly SubagentRunStateDefinition[]);

type StateTableEntry = (typeof SUBAGENT_RUN_STATE_TABLE)[number];

/** 表里全部状态名的字面量联合（本仓库认的写法）。 */
export type SubagentRunState = StateTableEntry["state"];

/** 只有上游认的那些（`upstream: true`）—— 联合类型，不是 `string`。 */
export type SubagentUpstreamRunState = StateTableEntry extends infer Entry
  ? Entry extends { upstream: true; state: infer State }
    ? State
    : never
  : never;

/** 上游回包里可能出现的状态（投影 / 快照的闭合枚举，顺序沿用原表）。 */
export const SUBAGENT_UPSTREAM_RUN_STATES: readonly SubagentUpstreamRunState[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE
    .filter((entry) => entry.upstream)
    .map((entry) => entry.state as SubagentUpstreamRunState),
);

/** 终态集合（客户端控制面用：只有它们能清 `stopping` / `interrupting`）。 */
export const SUBAGENT_TERMINAL_RUN_STATES: readonly SubagentRunState[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE.filter((entry) => entry.terminal).map((entry) => entry.state),
);

/** 非终态集合（`deriveRowActions()` 的 live 集合从这里派生，测试也用它）。 */
export const SUBAGENT_LIVE_RUN_STATES: readonly SubagentRunState[] = Object.freeze(
  SUBAGENT_RUN_STATE_TABLE.filter((entry) => !entry.terminal).map((entry) => entry.state),
);
