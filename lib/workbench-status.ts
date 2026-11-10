/**
 * 工作台状态条的**纯函数**：一份输入 → 一行折叠摘要 + 三行展开明细。
 *
 * 契约见 `docs/plans/2026-11-10-workbench-status-design-v2.md` §2（v1 已作废）。
 * 这个模块**零导入**（连 `import type` 都没有）、不碰 fs / 网络 / React，
 * 所以 `npm test` 直接加载它，UI 只负责摆位置。
 *
 * 三条自律，都是"别把没观察到的事写成事实"（0.8.203 的 `enforced` 反例）：
 *
 * 1. `automation === null` **不产出** automation 行 —— 那是"没有任何任务"，
 *    不是"0 个任务"。
 * 2. `warn` 只表示**需要人动手**：项目未信任、上次运行失败、过期未触发、
 *    IM 网关异常。`unknown` / 未配置 / 未启用 / 信息为空一律 `muted`
 *    （"我拿不到数据"永远不是故障）。
 * 3. `trusted` / `not-required`、`imGateway === "stopped" | "running"`、以及全绿的
 *    环境**不产出任何短语** —— 没用过 IM 的人不该看到一行 IM。
 *
 * `value` 一律是**已格式化**的字符串（UI 不再拼串）；时间用 `Intl.DateTimeFormat`
 * 的本地 `HH:MM`。`now` 只用于违反直觉的两种情况：过期文案（判定 `nextRunAt`
 * 是否真的已经过去）与"空闲/未选择"无关的文案都不读时钟。
 */

export type WorkbenchTone = "ok" | "warn" | "muted";

/** 任务侧：来自 `GET /api/workbench/status`。`null` = 没有任何任务（不是"0 个任务"）。 */
export interface WorkbenchAutomationInput {
  total: number;
  active: number;
  nextRunAt: string | null;
  lastStatus: "ok" | "failed" | "timeout" | "interrupted" | "running" | null;
  lastErrorCode: string | null;
  /** `nextRunAt < now − 2 × 期望间隔`（服务端算，客户端不重算） */
  overdue: boolean;
  lockHolder: "self" | "other" | "none";
}

/** 环境侧：来自同一个端点。 */
export interface WorkbenchEnvironmentInput {
  /**
   * `not-required` = 项目没有任何需要信任的资源（`getProjectTrustStatus().requiresTrust === false`）；
   * `unknown` = 没给 cwd 或读信任文件抛错 → muted，**不是** warn。
   * 只有 `untrusted` 需要人动手。
   */
  projectTrust: "trusted" | "untrusted" | "not-required" | "unknown";
  imGateway: "running" | "stopped" | "stale";
}

/** 运行侧：全部来自侧栏已有数据（零新请求）。 */
export interface WorkbenchRuntimeInput {
  selectedSessionId: string | null;
  /** `runningSessionIds.size` */
  runningSessionCount: number;
}

export interface WorkbenchInput {
  automation: WorkbenchAutomationInput | null;
  runtime: WorkbenchRuntimeInput;
  environment: WorkbenchEnvironmentInput;
  /** `AppShell` 的 `versionStatus` 已持有 */
  updateAvailable: boolean;
  /** 注入时钟（ms）。只用于 overdue / 过期文案。 */
  now: number;
}

export interface WorkbenchLine {
  id: "automation" | "runtime" | "environment";
  label: string;
  /** 已格式化，UI 不再拼字符串 */
  value: string;
  tone: WorkbenchTone;
  detail?: string;
  /** 有值才渲染 →（D 阶段前一律缺省） */
  href?: string;
}

/** `GET /api/workbench/status` 的响应体。服务端与客户端共用这一个形状。 */
export interface WorkbenchStatusResponse {
  automation: WorkbenchAutomationInput | null;
  environment: WorkbenchEnvironmentInput;
  generatedAt: string;
}

/** 折叠行短语之间的分隔符（UI 用它把分隔符画成 `var(--text-dim)`）。 */
export const WORKBENCH_PHRASE_SEPARATOR = " · ";

const FAILED_STATUSES = new Set<WorkbenchAutomationInput["lastStatus"]>(["failed", "timeout", "interrupted"]);

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** ISO 串 → 本地 `HH:MM`（两位补零）。坏值返回 `null`，绝不让 `NaN:NaN` 上屏。 */
function formatClock(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return CLOCK_FORMAT.format(new Date(ms));
}

interface Phrase {
  text: string;
  tone: WorkbenchTone;
}

function lastRunFailed(automation: WorkbenchAutomationInput): boolean {
  return FAILED_STATUSES.has(automation.lastStatus);
}

/** "上次 09:00 未触发" —— 时间来自 `nextRunAt`，不是写死的 09:00。 */
function overdueText(automation: WorkbenchAutomationInput, now: number): string {
  const clock = formatClock(automation.nextRunAt);
  const missedAt = automation.nextRunAt ? Date.parse(automation.nextRunAt) : Number.NaN;
  if (!clock) return "上次运行未触发";
  if (Number.isNaN(missedAt) || missedAt <= now) return `上次 ${clock} 未触发`;
  // 服务端说 overdue，但本机时钟还没走到那个点：不编造"上次"。
  return `计划 ${clock} 未触发`;
}

/** 规则 2–5：automation 的短语（顺序就是优先级）。 */
function automationPhrases(automation: WorkbenchAutomationInput, now: number): Phrase[] {
  const phrases: Phrase[] = [];
  const failed = lastRunFailed(automation);
  if (failed) phrases.push({ text: "上次运行失败", tone: "warn" });
  if (automation.overdue) phrases.push({ text: overdueText(automation, now), tone: "warn" });
  if (automation.lockHolder === "other") {
    // 用户在界面上无事可做 ⇒ muted（不是 warn）。
    phrases.push({ text: "另一实例在运行任务", tone: "muted" });
  }
  // 规则 5：无异常时才有"下一个 …"。
  if (phrases.length === 0 && automation.nextRunAt !== null) {
    const clock = formatClock(automation.nextRunAt);
    if (clock) phrases.push({ text: `下一个 ${clock}`, tone: "ok" });
  }
  return phrases;
}

/** 规则 6：运行侧。 */
function runtimePhrases(runtime: WorkbenchRuntimeInput): Phrase[] {
  if (runtime.runningSessionCount > 0) {
    return [{ text: `${runtime.runningSessionCount} 个会话在运行`, tone: "ok" }];
  }
  if (runtime.selectedSessionId !== null) {
    // "空闲" 不是废话：它是折叠行的展开入口（规则 6 注）。
    return [{ text: "空闲", tone: "muted" }];
  }
  return [];
}

/**
 * 规则 7 / 12 / 13：环境侧。
 *
 * 产出短语的只有四件事：项目未信任（warn）、信任状态未知（muted）、
 * IM 网关异常（warn）、有可用更新（muted）。
 * `trusted` / `not-required` / `stopped` / `running` 说都不说。
 */
function environmentPhrases(input: WorkbenchInput): Phrase[] {
  const phrases: Phrase[] = [];
  const trust = input.environment.projectTrust;
  if (trust === "untrusted") phrases.push({ text: "项目未信任", tone: "warn" });
  else if (trust === "unknown") phrases.push({ text: "信任状态未知", tone: "muted" });

  if (input.environment.imGateway === "stale") {
    // 状态文件说在跑、进程已经死了 ⇒ 需要人动手。
    phrases.push({ text: "IM 网关异常", tone: "warn" });
  }

  if (input.updateAvailable) {
    // 有更新不是故障（规则 13）。
    phrases.push({ text: "有可用更新", tone: "muted" });
  }
  return phrases;
}

function combinedTone(phrases: readonly Phrase[]): WorkbenchTone {
  if (phrases.some((phrase) => phrase.tone === "warn")) return "warn";
  if (phrases.some((phrase) => phrase.tone === "ok")) return "ok";
  return "muted";
}

/**
 * 折叠行：`null` ⇒ 整条不渲染（规则 1）。
 *
 * 短语顺序恒为 automation → runtime → environment，最多 3 个（规则 8）；
 * 超出部分截断，DOM 侧再用 `text-overflow` 兜底。
 */
export function summarizeCollapsed(input: WorkbenchInput): { text: string; tone: WorkbenchTone } | null {
  const phrases: Phrase[] = [
    ...(input.automation ? automationPhrases(input.automation, input.now) : []),
    ...runtimePhrases(input.runtime),
    ...environmentPhrases(input),
  ];
  if (phrases.length === 0) return null;

  const kept = phrases.slice(0, 3);
  return {
    text: kept.map((phrase) => phrase.text).join(WORKBENCH_PHRASE_SEPARATOR),
    tone: combinedTone(kept),
  };
}

/**
 * 展开区：顺序恒为 automation → runtime → environment，空数据行不出现（规则 9）。
 */
export function summarizeExpanded(input: WorkbenchInput): WorkbenchLine[] {
  const lines: WorkbenchLine[] = [];

  // 规则 14：没有任务就没有 automation 行（`null` 与"0 个任务"是两件事）。
  const automation = input.automation;
  if (automation && automation.total > 0) {
    const details: string[] = [];
    const failed = lastRunFailed(automation);
    if (failed) {
      details.push(
        automation.lastErrorCode
          ? `上次运行失败（${automation.lastErrorCode}）`
          : "上次运行失败",
      );
    }
    if (automation.overdue) details.push(overdueText(automation, input.now));
    if (automation.lockHolder === "other") details.push("另一实例在运行任务");
    if (details.length === 0 && automation.nextRunAt !== null) {
      const clock = formatClock(automation.nextRunAt);
      if (clock) details.push(`下一个 ${clock}`);
    }

    const tone: WorkbenchTone = failed || automation.overdue
      ? "warn"
      : automation.lockHolder === "other"
        ? "muted"
        : "ok";

    lines.push({
      id: "automation",
      label: "自动化",
      value: `${automation.active} 个启用 / ${automation.total} 个任务`,
      tone,
      ...(details.length ? { detail: details.join(WORKBENCH_PHRASE_SEPARATOR) } : {}),
      // `href: "/automations"` 要等 D 阶段有了那个页面才点亮（规则 14）。
    });
  }

  // 规则 10：未选择会话不是"空闲"，是"没有对象"。
  const runtime: WorkbenchRuntimeInput = input.runtime;
  const runtimeLine: WorkbenchLine = runtime.runningSessionCount > 0
    ? { id: "runtime", label: "运行", value: `${runtime.runningSessionCount} 个会话在运行`, tone: "ok" }
    : runtime.selectedSessionId === null
      ? { id: "runtime", label: "运行", value: "未选择会话", tone: "muted" }
      : { id: "runtime", label: "运行", value: "空闲", tone: "muted" };
  lines.push(runtimeLine);

  // 规则 11：全绿不产出 environment 行。
  const envPhrases = environmentPhrases(input);
  if (envPhrases.length > 0) {
    lines.push({
      id: "environment",
      label: "环境",
      value: envPhrases.map((phrase) => phrase.text).join(WORKBENCH_PHRASE_SEPARATOR),
      tone: combinedTone(envPhrases),
    });
  }

  return lines;
}
