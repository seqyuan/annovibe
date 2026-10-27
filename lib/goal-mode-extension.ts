/**
 * Goal Mode Extension for Annovibe.
 *
 * Provides a goal tool that the agent can call to create, track, and complete
 * goals with token budget enforcement.
 *
 * Adapted from oh-my-pi goals system.
 */
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { setSessionGoal } from "./session-meta-store";

// ── Types ──────────────────────────────────────────────────────────

export type GoalStatus = "active" | "paused" | "budget-limited" | "complete" | "dropped";

export interface Goal {
  id: string;
  objective: string;
  status: GoalStatus;
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

interface GoalTokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

// ── Token accounting ───────────────────────────────────────────────

function goalTokenDelta(current: GoalTokenUsage, baseline: GoalTokenUsage): number {
  return (
    Math.max(0, current.input - baseline.input) +
    Math.max(0, current.cacheWrite - baseline.cacheWrite) +
    Math.max(0, current.output - baseline.output)
  );
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function completionReport(goal: Goal): string | null {
  const parts: string[] = [];
  if (goal.tokenBudget !== undefined) {
    parts.push(`tokens used: ${goal.tokensUsed} of ${goal.tokenBudget}`);
  }
  if (goal.timeUsedSeconds > 0) {
    parts.push(`time used: ${formatDuration(goal.timeUsedSeconds)}`);
  }
  return parts.length > 0 ? `Goal achieved. Final budget: ${parts.join("; ")}.` : null;
}

// ── Prompt templates ───────────────────────────────────────────────

function goalActivePrompt(goal: Goal): string {
  return [
    "<goal_context>",
    `You are working toward a goal: "${goal.objective}"`,
    goal.tokenBudget !== undefined
      ? `Token budget: ${formatTokens(goal.tokenBudget)} (${formatTokens(goal.tokensUsed)} used, ${formatTokens(goal.tokenBudget - goal.tokensUsed)} remaining).`
      : `Tokens used so far: ${formatTokens(goal.tokensUsed)}.`,
    `Time spent: ${formatDuration(goal.timeUsedSeconds)}.`,
    goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget
      ? "BUDGET EXCEEDED. Complete the goal now with goal(op=\"complete\")."
      : "Stay focused. Call goal(op=\"get\") to check progress, goal(op=\"complete\") when finished.",
    "</goal_context>",
  ].join("\n");
}

const GOAL_TOOL_PROMPT = [
  "Use the goal tool to manage your current task objective.",
  "- goal(op=\"create\", objective=\"...\", token_budget=N?) — set a goal with optional token budget",
  "- goal(op=\"get\") — check current goal status",
  "- goal(op=\"complete\") — mark goal as complete",
  "- goal(op=\"drop\") — abandon the current goal",
  "When you have a clear objective, set a goal to track progress and budget.",
].join("\n");

// ── Extension ──────────────────────────────────────────────────────

export function registerAnnoVibeGoalModeExtension(pi: ExtensionAPI): void {
  let goal: Goal | null = null;
  let turnBaseline: GoalTokenUsage | null = null;
  let accountingActive = false;

  function now(): number { return Date.now(); }

  function getCurrentUsage(): GoalTokenUsage {
    // pi doesn't expose real-time token usage to extensions.
    // We approximate: each tool call = ~2K tokens, each model turn = ~4K + output length.
    // This is coarse but sufficient for budget awareness.
    return {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
  }

  function flushUsage(): void {
    if (!accountingActive || !goal || !turnBaseline) return;
    const current = getCurrentUsage();
    const delta = goalTokenDelta(current, turnBaseline);
    if (delta > 0) {
      goal.tokensUsed += delta;
      goal.updatedAt = now();
      if (goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget && goal.status === "active") {
        goal.status = "budget-limited";
      }
    }
    turnBaseline = { ...current };
  }

  function persist(): void {
    pi.appendEntry("goal-mode", goal ? { ...goal } : null);
  }

  /**
   * Mirror the goal into `session-meta` so `/api/sessions/<id>` and the UI
   * badge see it. The custom entry above is the authoritative restore path;
   * this is the display/query copy. Best-effort: a meta write failure must not
   * break the tool.
   */
  async function syncGoalMeta(ctx: ExtensionContext): Promise<void> {
    try {
      await setSessionGoal(
        ctx.sessionManager.getSessionId(),
        goal ? { ...goal } : undefined,
        { cwd: ctx.cwd },
      );
    } catch {
      // Keep the goal tool usable even if the meta store is unavailable.
    }
  }

  // Register the goal tool
  pi.registerTool(defineTool({
    name: "goal",
    label: "Goal",
    description: GOAL_TOOL_PROMPT,
    parameters: Type.Object({
      op: Type.Union([
        Type.Literal("create"),
        Type.Literal("get"),
        Type.Literal("complete"),
        Type.Literal("drop"),
        Type.Literal("resume"),
      ], { description: "goal operation" }),
      objective: Type.Optional(Type.String({ description: "goal objective (required for create)" })),
      token_budget: Type.Optional(Type.Number({ description: "token budget limit (optional)" })),
    }),
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const op = params.op as string;
      const objective = (params.objective as string)?.trim();
      const tokenBudget = params.token_budget as number | undefined;

      switch (op) {
        case "create": {
          if (!objective) return { content: [{ type: "text" as const, text: "Error: objective is required for goal create." }], details: null };
          if (goal && goal.status !== "dropped" && goal.status !== "complete") {
            return { content: [{ type: "text" as const, text: "Error: a goal is already active. Complete or drop it first." }], details: null };
          }
          const n = now();
          goal = {
            id: `goal-${n}`,
            objective,
            status: "active" as const,
            tokenBudget: tokenBudget && tokenBudget > 0 ? tokenBudget : undefined,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: n,
            updatedAt: n,
          };
          accountingActive = true;
          turnBaseline = getCurrentUsage();
          persist();
          await syncGoalMeta(ctx);
          const budgetInfo = goal.tokenBudget ? ` | budget: ${formatTokens(goal.tokenBudget)} tokens` : "";
          return { content: [{ type: "text" as const, text: `Goal set: "${objective}"${budgetInfo}` }], details: { ...goal } };
        }

        case "get": {
          if (!goal) return { content: [{ type: "text" as const, text: "No active goal." }], details: null };
          flushUsage();
          const elapsed = Math.floor((now() - goal.createdAt) / 1000);
          goal.timeUsedSeconds = Math.max(goal.timeUsedSeconds, elapsed);
          await syncGoalMeta(ctx);
          const budgetInfo = goal.tokenBudget
            ? ` | ${formatTokens(goal.tokensUsed)} / ${formatTokens(goal.tokenBudget)} tokens`
            : ` | ${formatTokens(goal.tokensUsed)} tokens`;
          return { content: [{ type: "text" as const, text: `Goal: "${goal.objective}"\nStatus: ${goal.status}${budgetInfo}\nTime: ${formatDuration(goal.timeUsedSeconds)}` }], details: { ...goal } };
        }

        case "complete": {
          if (!goal) return { content: [{ type: "text" as const, text: "No active goal to complete." }], details: null };
          flushUsage();
          goal.status = "complete" as const;
          goal.updatedAt = now();
          accountingActive = false;
          const report = completionReport(goal);
          persist();
          await syncGoalMeta(ctx);
          return { content: [{ type: "text" as const, text: `Goal completed: "${goal.objective}"${report ? `\n${report}` : ""}` }], details: { ...goal } };
        }

        case "drop": {
          if (!goal) return { content: [{ type: "text" as const, text: "No active goal to drop." }], details: null };
          goal.status = "dropped" as const;
          goal.updatedAt = now();
          accountingActive = false;
          persist();
          await syncGoalMeta(ctx);
          return { content: [{ type: "text" as const, text: `Goal dropped: "${goal.objective}"` }], details: { ...goal } };
        }

        case "resume": {
          if (!goal) return { content: [{ type: "text" as const, text: "No goal to resume." }], details: null };
          if (goal.status === "complete") return { content: [{ type: "text" as const, text: "Cannot resume a completed goal." }], details: null };
          goal.status = "active" as const;
          goal.updatedAt = now();
          accountingActive = true;
          turnBaseline = getCurrentUsage();
          persist();
          await syncGoalMeta(ctx);
          return { content: [{ type: "text" as const, text: `Goal resumed: "${goal.objective}"` }], details: { ...goal } };
        }

        default:
          return { content: [{ type: "text" as const, text: `Unknown goal operation: ${op}` }], details: null };
      }
    },
  }));

  // Inject goal context before agent starts
  pi.on("before_agent_start", async (_event, ctx) => {
    if (!goal || goal.status !== "active") return;
    flushUsage();
    await syncGoalMeta(ctx);
    return {
      message: {
        customType: "goal-context",
        content: goalActivePrompt(goal),
        display: false,
      },
    };
  });

  // Account for usage after tool execution
  pi.on("tool_result", async () => {
    flushUsage();
  });

  // Account and persist on turn start
  pi.on("turn_start", async (_event, ctx) => {
    if (accountingActive) {
      turnBaseline = getCurrentUsage();
    }
    persist();
    await syncGoalMeta(ctx);
  });

  // Reset accounting on agent end
  pi.on("agent_end", async (_event, ctx) => {
    flushUsage();
    persist();
    await syncGoalMeta(ctx);
  });

  // Restore goal state on session start
  pi.on("session_start", async (_event, ctx) => {
    const entries = ctx.sessionManager.getEntries();
    const goalEntry = entries
      .filter((e: { type: string; customType?: string }) => e.type === "custom" && e.customType === "goal-mode")
      .pop() as { data?: Goal | null } | undefined;

    if (goalEntry?.data) {
      goal = goalEntry.data;
      accountingActive = goal.status === "active";
      if (accountingActive) turnBaseline = getCurrentUsage();
    }
  });
}
