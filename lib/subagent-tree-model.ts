/**
 * 面板的**层级视图**（plan §4 S12）。
 *
 * 现状的缺陷：`mergeSnapshotRuns()` 用 `collectLeafNodes()` 把容器节点（`workflow` /
 * `step` / `host-step`）丢掉了，面板于是只画叶子 —— 一排平行的 agent，看不出谁属于哪个
 * workflow，也看不出"这个 workflow 里还有几条没展开"。
 *
 * 这个模块把 `runs`（已 merge 过的行，带 `nodeId` / `parentNodeId`）与 `snapshot`
 * （`SubagentSnapshot`，唯一知道容器层级的来源）折成**一个扁平的显示行数组**，
 * 面板只负责按顺序渲染。纯函数、无 React、无 IO，`npm test` 直接加载。
 *
 * 四条纪律，改这个文件前先读：
 *
 * 1. **没有快照就必须与今天一个字节都不差**：退化成"每个 run 一行、depth 0、
 *    kind `run`"，顺序 = 传入 `runs` 的顺序。面板的平铺 DOM（drill-down 的 smoke
 *    在钉它）依赖这条。
 * 2. **容器不是 agent**：`rollup` 只统计叶子，与 `summarizeSubagentSnapshot()` 用
 *    `collectLeafNodes()` 同一条口径 —— 否则面板的 rollup 与顶部 chip 的 "N running"
 *    会互相打架（审计 R6-F6 的教训：同一件事两份口径，总有一份是错的）。
 * 3. **任何输入都不能抛、也不能挂**：畸形快照退化成平铺；环状的 `children`
 *    （节点自己当自己的祖先）按"已到深度上限"处理，遍历靠 ancestry 集合止步。
 *    **每一条遍历都要有预算**，包括 rollup 的叶子计数（`LeafBudget`）：它的旧版本
 *    对每个容器从头递归一遍，深度 ≥ ~4k 时内部爆栈被 `catch` 吞掉 → 整棵树静默消失，
 *    262k 节点要 334 ms（审计 R8-F3）。预算耗尽时 rollup 只报直接子节点数，不报假的 `0 running`。
 * 4. **平铺路径上不"顺手"补 UI**：`None.` 之类的空态不属于这个模块该决定的事，但一旦面板把它
 *    加进平铺分支，"无快照逐字节等价" 这句就变成假的了（0.8.194 真发生过，0.8.197 改回来）。
 */

import {
  SUBAGENT_HIDDEN_LABEL_MAX_CHARS,
  SUBAGENT_TREE_MAX_DEPTH,
  SUBAGENT_TREE_MAX_ROWS,
} from "./render-limits.ts";
import type { SubagentRun } from "./subagent-run.ts";
import type { SubagentNodeState, SubagentSnapshot, SubagentSnapshotNode } from "./subagent-widget.ts";

export interface SubagentTreeRow {
  /** 稳定 key：容器用 nodeId，叶子用行 id（重复 id 会被去重后缀打散）。 */
  key: string;
  /** 0 = 顶层。 */
  depth: number;
  /** true = workflow/step/host-step，没有 agent 芯片，也没有任何控制按钮。 */
  isContainer: boolean;
  /** "run" = 只有磁盘/transcript、快照里没有的叶子；marker 行的 kind 无意义（见 `isSubagentHiddenRow`）。 */
  kind: SubagentSnapshotNode["kind"] | "run";
  /** 容器标签或 agent 名；marker 行是 `+N not shown` 文案。 */
  label: string;
  /** 容器行专用：子树里各状态**叶子**计数 + 直接子节点数。 */
  rollup?: { running: number; failed: number; queued: number; complete: number; children: number };
  /**
   * 这一层被丢弃的条数（快照自己的 `omittedDetail` / 我们自己的钳制）。
   *
   * 两种行会带它，两种都渲染成同一条 `+N not shown`：
   * - **marker 行**（`isSubagentHiddenRow()` 为真）：独占一行，插在该层最后一个兄弟
   *   **之后**（含该兄弟的整棵子树之后）；
   * - **未展开的容器行**（`maxDepth` 到顶）：它后面没有子行，所以注脚就跟着它。
   */
  hidden?: number;
  /** 叶子才有，容器与 marker 为 `undefined`。 */
  run?: SubagentRun;
}

export interface BuildSubagentRowsInput {
  /** 已 merge 过的行（`mergeSnapshotRuns()` 的输出，含 `nodeId` / `parentNodeId`）。 */
  runs: readonly SubagentRun[];
  /** 可选：没有快照时退化成"全平铺"。 */
  snapshot?: SubagentSnapshot | null;
  /** 允许展开的最大 depth（`depth >= maxDepth` 的容器收口）。默认取 render-limits。 */
  maxDepth?: number;
  /** 最多渲染的**内容**行数；诚实行（`+N not shown`）不计入。默认取 render-limits。 */
  maxRows?: number;
}

export interface BuildSubagentRowsResult {
  rows: SubagentTreeRow[];
  /** 没显示出来的节点总数（所有 `hidden` 之和，含"未知下限"的那 1）。 */
  hidden: number;
}

/**
 * 快照状态 → `SubagentRun.status`。
 *
 * 与 `lib/subagent-run.ts` 的 `SNAPSHOT_STATUS` **同口径**（那份没有导出）。这里只在
 * 快照叶子**没有对应 run** 时用来造一条展示行；正常路径（`mergeSnapshotRuns()` 已经
 * 为每个叶子建了行）根本走不到。`unknown` 保持 `null`：不知道的状态不编造。
 */
const NODE_STATUS: Record<SubagentNodeState, SubagentRun["status"] | null> = {
  running: "running",
  queued: "queued",
  paused: "paused",
  complete: "completed",
  partial: "completed",
  failed: "failed",
  stopped: "failed",
  rejected: "failed",
  unknown: null,
};

type RollupCounts = NonNullable<SubagentTreeRow["rollup"]>;

const ZERO_ROLLUP: RollupCounts = { running: 0, failed: 0, queued: 0, complete: 0, children: 0 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteDepth(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function finiteRows(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;
}

function nodeChildren(node: SubagentSnapshotNode): SubagentSnapshotNode[] {
  return Array.isArray(node.children) ? node.children.filter(isRecord) as SubagentSnapshotNode[] : [];
}

function nodeLabel(node: SubagentSnapshotNode): string {
  const label = typeof node.label === "string" ? node.label.trim() : "";
  return label;
}

/** agent 芯片上的名字：与 `mergeSnapshotRuns()` 的 `agent` 兜底同一条规则。 */
function nodeAgentName(node: SubagentSnapshotNode): string {
  const label = nodeLabel(node);
  if (typeof node.agent === "string" && node.agent.trim()) return node.agent.trim();
  if (label) return label;
  return node.kind === "unknown" ? "subagent" : node.kind;
}

/**
 * `+N not shown` 的文案。上限来自 `render-limits.ts` —— 面板不写字面量，文案也只
 * 在这里拼一次（smoke 与单测都断言这串字）。
 */
export function hiddenRowLabel(hidden: number): string {
  const count = Number.isFinite(hidden) ? Math.max(0, Math.floor(hidden)) : 0;
  return `+${count} not shown`.slice(0, SUBAGENT_HIDDEN_LABEL_MAX_CHARS);
}

/**
 * marker 行判据：既不是容器也不是 run 的"诚实行"。
 *
 * 单独一个函数，因为它是**唯一**能区分"一行有没有 agent"的不变式：面板见到它只打
 * 一行 `+N not shown`，绝不画芯片、状态点或控制按钮。
 */
export function isSubagentHiddenRow(row: SubagentTreeRow): boolean {
  return row.run === undefined && !row.isContainer && row.hidden !== undefined;
}

/** 状态 → 计数桶。与 `summarizeSubagentSnapshot()` 的 switch 逐项对齐（单测钉住）。 */
function bucketOf(state: SubagentNodeState): keyof Omit<RollupCounts, "children"> | null {
  switch (state) {
    case "running": return "running";
    // `stopped` / `rejected` 都是"跑完了但没有好结果"，与 chip 的 failed 桶一致。
    case "failed":
    case "stopped":
    case "rejected": return "failed";
    // `paused` 在控制面上是终态，但它需要人的注意力，chip 把它算进 queued 桶。
    case "queued":
    case "paused": return "queued";
    case "complete":
    case "partial": return "complete";
    default: return null;
  }
}

/* ------------------------------------------------------------------------- *
 * 平铺退化（无快照 / 畸形快照）
 * ------------------------------------------------------------------------- */

/**
 * 今天的列表：每个 run 一行，`depth: 0`，`kind: "run"`，顺序与传入一致。
 *
 * 面板这一路径的 DOM 被 `smoke:ui` 的 drill-down 断言与 `SubagentControlFixture`
 * 钉着 —— 不要在这里加任何"顺手"的排序或过滤。
 */
function flattenRuns(runs: readonly SubagentRun[]): SubagentTreeRow[] {
  const rows: SubagentTreeRow[] = [];
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    rows.push({
      key: `run:${run.id}`,
      depth: 0,
      isContainer: false,
      kind: "run",
      label: run.agent,
      run,
    });
  }
  return rows;
}

/* ------------------------------------------------------------------------- *
 * 快照树
 * ------------------------------------------------------------------------- */

interface Budget {
  rows: SubagentTreeRow[];
  maxRows: number;
  /** 被 `maxRows` 拒收的行数（诚实行单独追加，不占内容行）。 */
  dropped: number;
  /** 节点访问预算耗尽：剩下的子树**没有被枚举**，只能报一个下限。 */
  overflow: boolean;
  visits: number;
  maxVisits: number;
  /**
   * 叶子计数（rollup）的预算。**同一个上限**，但**另一个计数器**：一个容器
   * "里面有几条"没有算完，不能让渲染少画一行（那会把一个数字问题变成一次静默丢行）。
   */
  leaf: LeafBudget;
  /** React key 去重（畸形快照可以重复 id）。 */
  keys: Set<string>;
}

/**
 * rollup 的预算 + 备忘录。
 *
 * 为什么要它：`countLeaves()` 以前对**每个**容器都从头递归一遍整棵子树，既没有访问
 * 上限也没有深度上限 —— 一棵 262k 节点的灌水快照会占住主线程 334 ms，而深度 ≥ ~4k
 * 的链会内部 `RangeError` 被 `catch` 吞掉、整棵树静默退化成平铺（审计 R8-F3）。
 *
 * 现在：共享一个 `remaining` 计数，且每个节点只算一次（`memo`），所以总工作量是
 * O(节点数)、**有界**，递归深度也 ≤ `remaining`。解析器真正能产出的快照（20 run ×
 * 8 × 8 × 8 ≈ 11.7k 节点上限，实测样本 ≈ 180）远达不到这个预算。
 */
interface LeafBudget {
  remaining: number;
  /** 节点 → 子树叶子计数；`null` = 已判定为超预算（不再反复尝试）。 */
  memo: Map<SubagentSnapshotNode, RollupCounts | null>;
}

/**
 * rollup 递归的**深度**上限。与访问预算独立：`maxVisits` 是可以被调用方放大的
 * （`maxRows * 8`），而爆栈只跟递归深度有关。解析器最多只能产出 3 层
 * （`SUBAGENT_TREE_MAX_DEPTH` / 扩展的 caps），256 已是它的 85 倍；更深的输入只可能是
 * 畸形载荷，此时"数不清"（`null`）比"爆栈后被 catch 吞掉、整棵树消失"诚实。
 */
const LEAF_DEPTH_LIMIT = 256;

function uniqueKey(budget: Budget, base: string): string {
  if (!budget.keys.has(base)) {
    budget.keys.add(base);
    return base;
  }
  let index = 2;
  while (budget.keys.has(`${base}#${index}`)) index += 1;
  const key = `${base}#${index}`;
  budget.keys.add(key);
  return key;
}

function push(budget: Budget, row: SubagentTreeRow): void {
  if (budget.rows.length < budget.maxRows) {
    budget.rows.push({ ...row, key: uniqueKey(budget, row.key) });
  } else {
    budget.dropped += 1;
  }
}

/**
 * 子树叶子计数之和。容器**不是** agent，只有叶子进桶 —— 与 `collectLeafNodes()`
 * （顶部 chip 的同一份数字）一条口径。
 */
function addCounts(target: RollupCounts, source: RollupCounts): void {
  target.running += source.running;
  target.failed += source.failed;
  target.queued += source.queued;
  target.complete += source.complete;
}

/**
 * `node` 的**子树**叶子计数。`null` = 预算耗尽，这份数字不可知。
 *
 * 每个节点只算一次（`budget.memo`）：旧实现对**每个**容器从头递归一遍，是 O(n·depth)，
 * 灌水快照上 334 ms + 深度 ≥ ~4k 时内部爆栈（审计 R8-F3）。现在总工作量有界，
 * 递归深度也 ≤ 剩余的 `remaining`。
 *
 * 环：入口把 `node` 自己放进 `ancestry`，指回祖先的边被跳过（与渲染遍历同一条规则）。
 * DAG/环下备忘的计数只可能是**偏小**的下限；`hidden` 的统计不读 rollup，所以诚实性
 * 不依赖这里。
 */
function countSubtree(
  node: SubagentSnapshotNode,
  budget: LeafBudget,
  ancestry: Set<SubagentSnapshotNode>,
  depth = 0,
): RollupCounts | null {
  const cached = budget.memo.get(node);
  if (cached !== undefined) return cached;
  if (depth > LEAF_DEPTH_LIMIT) {
    budget.memo.set(node, null);
    return null;
  }
  const children = nodeChildren(node);
  const total: RollupCounts = { ...ZERO_ROLLUP, children: children.length };
  for (const child of children) {
    if (!child || typeof child !== "object") continue;
    if (ancestry.has(child)) continue;
    if (budget.remaining <= 0) {
      budget.memo.set(node, null);
      return null;
    }
    budget.remaining -= 1;
    let sub: RollupCounts | null;
    if (nodeChildren(child).length === 0) {
      sub = { ...ZERO_ROLLUP };
      const bucket = bucketOf(child.state);
      if (bucket) sub[bucket] = 1;
    } else {
      ancestry.add(child);
      sub = countSubtree(child, budget, ancestry, depth + 1);
      ancestry.delete(child);
    }
    if (!sub) {
      budget.memo.set(node, null);
      return null;
    }
    budget.memo.set(child, sub);
    addCounts(total, sub);
  }
  budget.memo.set(node, total);
  return total;
}

/**
 * 容器行的 rollup：整棵子树（不受 `maxDepth` / `maxRows` 影响 —— "里面有几条"要如实）。
 *
 * 预算耗尽时只保留 `children`（直接子节点数**永远精确**，它不靠递归），各状态桶
 * 一律不报 —— 宁可少一行 chip，也不印一个假的 `0 running`。
 */
function rollupOf(node: SubagentSnapshotNode, budget: LeafBudget): RollupCounts {
  const total = countSubtree(node, budget, new Set([node]));
  if (total) return total;
  return { ...ZERO_ROLLUP, children: nodeChildren(node).length };
}

function synthesizeRun(node: SubagentSnapshotNode): SubagentRun {
  const label = nodeLabel(node);
  return {
    id: node.id,
    agent: nodeAgentName(node),
    status: NODE_STATUS[node.state] ?? "queued",
    // 与 `mergeSnapshotRuns()` 一致：lane 标签是唯一能把同名并发 run 区分开的文本。
    ...(label ? { task: label } : {}),
    ...(typeof node.model === "string" && node.model ? { model: node.model } : {}),
    nodeId: node.id,
    ...(typeof node.startedAt === "number" ? { timestamp: node.startedAt } : {}),
  };
}

interface RunIndex {
  byNodeId: Map<string, SubagentRun>;
  byRunId: Map<string, SubagentRun>;
  byId: Map<string, SubagentRun>;
  used: Set<SubagentRun>;
}

function indexRuns(runs: readonly SubagentRun[]): RunIndex {
  const index: RunIndex = { byNodeId: new Map(), byRunId: new Map(), byId: new Map(), used: new Set() };
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    if (typeof run.nodeId === "string" && run.nodeId && !index.byNodeId.has(run.nodeId)) {
      index.byNodeId.set(run.nodeId, run);
    }
    if (typeof run.runId === "string" && run.runId && !index.byRunId.has(run.runId)) {
      index.byRunId.set(run.runId, run);
    }
    if (typeof run.id === "string" && run.id && !index.byId.has(run.id)) {
      index.byId.set(run.id, run);
    }
  }
  return index;
}

/**
 * 叶子与 run 的对应。顺序是**精确到模糊**：
 *
 * 1. `nodeId` —— `mergeSnapshotRuns()` 写的就是它，快照叶子与行一一对应；
 * 2. `runId` —— 快照节点 id 恰好等于落盘 run uuid 的情形（少见但真实存在）；
 * 3. 都没有就按快照叶子自己造一条展示行（调用方传的是未经 merge 的 runs 时）。
 *
 * 每匹配到一条 run 就把它标成已用：同一个 run 不能在树上出现两次。
 */
function matchRun(node: SubagentSnapshotNode, index: RunIndex): SubagentRun {
  const candidates = [
    index.byNodeId.get(node.id),
    index.byRunId.get(node.id),
    index.byId.get(node.id),
  ];
  for (const candidate of candidates) {
    if (!candidate || index.used.has(candidate)) continue;
    index.used.add(candidate);
    return candidate;
  }
  return synthesizeRun(node);
}

function buildTree(
  runs: readonly SubagentRun[],
  snapshot: SubagentSnapshot,
  maxDepth: number,
  maxRows: number,
): BuildSubagentRowsResult {
  const index = indexRuns(runs);
  const maxVisits = Math.max(256, maxRows * 8);
  const budget: Budget = {
    rows: [],
    maxRows,
    dropped: 0,
    overflow: false,
    visits: 0,
    // 节点（渲染遍历）预算：快照是被解析过的外部载荷，遍历必须是有限的。
    // 量级参照：扩展实际发出的快照是 2 层（20 个 run × 8 个子节点 ≈ 180 个节点），
    // 远达不到这个数。真碰上更大的（解析器封顶 20×(1+8+64+512) 时可能），我们
    // 早就已经越过了 `maxRows`、本就一行也不画了 —— 此时失去的只是「到底丢了几条」
    // 的**精确值**，诚实行退化成“至少还有一条”（下限而不是虚报）。
    maxVisits,
    // rollup 的预算用**同一个上限**，但是独立计数器（见 `LeafBudget`）。
    leaf: { remaining: maxVisits, memo: new Map() },
    keys: new Set(),
  };
  /** 我们已经报出去的隐藏条数（顶层 `omitted` + 尾部钳制 + 未知下限）。 */
  let hidden = 0;

  const visitLevel = (nodes: readonly SubagentSnapshotNode[], depth: number, ancestry: Set<SubagentSnapshotNode>): void => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      // 环：节点自己当自己的祖先。它已经在上面作为自己那一行画过了，这里再画一个
      // "同名子节点"只会让人以为树下多了一个东西 —— 直接跳过。
      if (ancestry.has(node)) continue;
      if (budget.visits >= budget.maxVisits) {
        budget.overflow = true;
        return;
      }
      budget.visits += 1;
      const children = nodeChildren(node);
      if (children.length === 0) {
        const run = matchRun(node, index);
        push(budget, {
          key: `node:${node.id}`,
          depth,
          isContainer: false,
          kind: node.kind,
          label: nodeAgentName(node),
          run,
        });
        continue;
      }

      const rollup = rollupOf(node, budget.leaf);
      // 深度到顶：不当容器展开，直接收口成一个带 `hidden` 的容器行。
      if (depth >= maxDepth) {
        push(budget, {
          key: `node:${node.id}`,
          depth,
          isContainer: true,
          kind: node.kind,
          label: nodeLabel(node) || (node.kind === "unknown" ? "workflow" : node.kind),
          rollup,
          // 直接子节点数：下限而不是虚报（孙层以下没人知道到底丢了几个，与
          // `lib/subagent-widget.ts` 的深度封顶是同一个口径）。
          hidden: children.length,
        });
        continue;
      }

      push(budget, {
        key: `node:${node.id}`,
        depth,
        isContainer: true,
        kind: node.kind,
        label: nodeLabel(node) || (node.kind === "unknown" ? "workflow" : node.kind),
        rollup,
      });
      ancestry.add(node);
      visitLevel(children, depth + 1, ancestry);
      ancestry.delete(node);
    }
  };

  visitLevel(Array.isArray(snapshot.runs) ? snapshot.runs.filter(isRecord) as SubagentSnapshotNode[] : [], 0, new Set());

  // 快照自己承认的丢弃（`omittedDetail` 优先，与 `summarizeSubagentSnapshot()` 同
  // 一条算式）。分不出是哪一层的 —— 扩展只给一个总数 —— 所以挂在整棵树的末尾
  // （depth 0）。诚实时宁可少说位置，也不能编一个层。
  const detail = isRecord(snapshot.omittedDetail) ? snapshot.omittedDetail : null;
  const declaredHidden = detail
    ? (typeof detail.runs === "number" ? detail.runs : 0) + (typeof detail.children === "number" ? detail.children : 0)
    : (typeof snapshot.omitted === "number" ? snapshot.omitted : 0);

  // 快照里没有、但 `runs` 里有的行（transcript 已落盘、快照已经忘掉的完成项）。
  // 一个都不能丢：今天的列表里它们本来就在。
  const leftovers = runs.filter((run) => run && typeof run === "object" && !index.used.has(run));
  for (const run of leftovers) {
    push(budget, {
      key: `run:${run.id}`,
      depth: 0,
      isContainer: false,
      kind: "run",
      label: run.agent,
      run,
    });
  }

  const trailer = Math.max(0, declaredHidden) + budget.dropped + (budget.overflow ? 1 : 0);
  if (trailer > 0) {
    // 诚实行**不经过** `push()`：它不受 `maxRows` 约束。被钳制掉的行如果连这一行
    // 都挤不进去，钳制就又变成静默丢失了。
    budget.rows.push({
      key: uniqueKey(budget, `hidden:${budget.rows.length}`),
      depth: 0,
      isContainer: false,
      kind: "unknown",
      label: hiddenRowLabel(trailer),
      hidden: trailer,
    });
    hidden += trailer;
  }
  // 未展开容器自带的 `hidden` 也是"没显示的东西"，一并计入总数。
  for (const row of budget.rows) {
    if (row.isContainer && row.hidden !== undefined) hidden += row.hidden;
  }

  return { rows: budget.rows, hidden };
}

/**
 * 面板的行。见文件头的三条纪律。
 *
 * `maxRows` 只约束**内容**行；`+N not shown` 是诚实行，永远渲染（否则钳制就成了
 * 静默丢失 —— 那正是这个项目在 chip 上修过的同一个缺陷）。
 */
export function buildSubagentRows(input: BuildSubagentRowsInput): BuildSubagentRowsResult {
  const runs = Array.isArray(input?.runs) ? input.runs : [];
  const maxDepth = finiteDepth(input?.maxDepth, SUBAGENT_TREE_MAX_DEPTH);
  const maxRows = finiteRows(input?.maxRows, SUBAGENT_TREE_MAX_ROWS);
  const snapshot = input?.snapshot;
  const flat = (): BuildSubagentRowsResult => ({ rows: flattenRuns(runs), hidden: 0 });
  if (!isRecord(snapshot) || !Array.isArray((snapshot as SubagentSnapshot).runs)) return flat();
  if ((snapshot as SubagentSnapshot).runs.length === 0) return flat();
  try {
    return buildTree(runs, snapshot as SubagentSnapshot, maxDepth, maxRows);
  } catch {
    // 畸形快照：退化成平铺（= 今天的列表），绝不把异常抛给面板。
    return flat();
  }
}
