/**
 * Thread goal and plan types / slash-command parsing.
 * Adapted from annodex/lib/thread-goal.ts
 */

export type ThreadGoalStatus =
  | "active"
  | "paused"
  | "blocked"
  | "usageLimited"
  | "budgetLimited"
  | "complete";

export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export type ParsedGoalCommand =
  | { kind: "set"; objective: string; prompt?: string }
  | { kind: "clear" }
  | { kind: "invalid"; reason: string };

export function parseGoalSlashCommand(message: string): ParsedGoalCommand | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("/goal")) return null;
  const rest = trimmed.slice(5).trim();
  if (!rest) {
    return { kind: "invalid", reason: "请描述目标，例如：/goal 实现用户登录功能" };
  }
  if (/^clear$/i.test(rest)) return { kind: "clear" };
  const nlIdx = rest.indexOf("\n");
  if (nlIdx > 0) {
    const objective = rest.slice(0, nlIdx).trim();
    const prompt = rest.slice(nlIdx + 1).trim();
    if (!objective) return { kind: "invalid", reason: "请描述目标" };
    return { kind: "set", objective, prompt: prompt || undefined };
  }
  return { kind: "set", objective: rest };
}

export function isGoalSlashCommand(message: string): boolean {
  return message.trim().startsWith("/goal");
}

const STATUS_LABELS: Record<ThreadGoalStatus, string> = {
  active: "进行中",
  paused: "已暂停",
  blocked: "已阻塞",
  usageLimited: "用量受限",
  budgetLimited: "预算受限",
  complete: "已完成",
};

export function threadGoalStatusLabel(status: ThreadGoalStatus): string {
  return STATUS_LABELS[status] ?? status;
}
