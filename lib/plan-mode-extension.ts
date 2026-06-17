/**
 * Plan Mode Extension for Annovibe.
 *
 * Provides a Claude Code-style "plan mode" for safe exploration.
 * When enabled, the agent can only use read-only tools and cannot modify files.
 *
 * Adapted from oh-my-pi plan-mode extension.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Read-only tools for plan mode (Annnovibe's pi tool set)
const PLAN_MODE_TOOLS = ["read", "bash", "grep", "find", "ls"];

// Default tools (pi's built-in set)
const NORMAL_MODE_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

// Patterns for destructive bash commands blocked in plan mode
const DESTRUCTIVE_PATTERNS = [
  /\brm\b/i, /\brmdir\b/i, /\bmv\b/i, /\bcp\b/i, /\bmkdir\b/i, /\btouch\b/i,
  /\bchmod\b/i, /\bchown\b/i, /\bchgrp\b/i, /\bln\b/i, /\btee\b/i, /\btruncate\b/i,
  /\bdd\b/i, /\bshred\b/i,
  /[^<]>(?!>)/, />>/,
  /\bnpm\s+(install|uninstall|update|ci|link|publish)/i,
  /\byarn\s+(add|remove|install|publish)/i,
  /\bpnpm\s+(add|remove|install|publish)/i,
  /\bpip\s+(install|uninstall)/i,
  /\bapt(?:-get)?\s+(install|remove|purge|update|upgrade)/i,
  /\bbrew\s+(install|uninstall|upgrade)/i,
  /\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout\s+-b|branch\s+-[dD]|stash|cherry-pick|revert|tag|init|clone)/i,
  /\bsudo\b/i, /\bsu\b/i, /\bkill\b/i, /\bpkill\b/i, /\bkillall\b/i,
  /\breboot\b/i, /\bshutdown\b/i,
  /\bsystemctl\s+(start|stop|restart|enable|disable)/i,
  /\bservice\s+\S+\s+(start|stop|restart)/i,
  /\b(vim?|nano|emacs|code|subl)\b/i,
];

// Always-safe commands
const SAFE_COMMANDS = [
  /^\s*cat\b/, /^\s*head\b/, /^\s*tail\b/, /^\s*less\b/, /^\s*more\b/,
  /^\s*grep\b/, /^\s*find\b/, /^\s*ls\b/, /^\s*pwd\b/, /^\s*echo\b/,
  /^\s*printf\b/, /^\s*wc\b/, /^\s*sort\b/, /^\s*uniq\b/, /^\s*diff\b/,
  /^\s*file\b/, /^\s*stat\b/, /^\s*du\b/, /^\s*df\b/, /^\s*tree\b/,
  /^\s*which\b/, /^\s*whereis\b/, /^\s*type\b/, /^\s*env\b/, /^\s*printenv\b/,
  /^\s*uname\b/, /^\s*whoami\b/, /^\s*id\b/, /^\s*date\b/, /^\s*cal\b/,
  /^\s*uptime\b/, /^\s*ps\b/, /^\s*top\b/, /^\s*htop\b/, /^\s*free\b/,
  /^\s*git\s+(status|log|diff|show|branch|remote|config\s+--get)/i,
  /^\s*git\s+ls-/i, /^\s*npm\s+(list|ls|view|info|search|outdated|audit)/i,
  /^\s*yarn\s+(list|info|why|audit)/i, /^\s*node\s+--version/i,
  /^\s*python\s+--version/i, /^\s*curl\s/i, /^\s*wget\s+-O\s*-/i,
  /^\s*jq\b/, /^\s*sed\s+-n/i, /^\s*awk\b/, /^\s*rg\b/, /^\s*fd\b/,
  /^\s*bat\b/, /^\s*exa\b/, /^\s*R\s+-e/i, /^\s*Rscript\s+-e/i,
];

function isSafeCommand(command: string): boolean {
  if (SAFE_COMMANDS.some((p) => p.test(command))) {
    if (!DESTRUCTIVE_PATTERNS.some((p) => p.test(command))) return true;
  }
  if (DESTRUCTIVE_PATTERNS.some((p) => p.test(command))) return false;
  return true;
}

interface TodoItem {
  step: number;
  text: string;
  completed: boolean;
}

function cleanStepText(text: string): string {
  let cleaned = text
    .replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^(Use|Run|Execute|Create|Write|Read|Check|Verify|Update|Modify|Add|Remove|Delete|Install)\s+(the\s+)?/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length > 0) cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  if (cleaned.length > 50) cleaned = `${cleaned.slice(0, 49)}…`;
  return cleaned;
}

function extractTodoItems(message: string): TodoItem[] {
  const items: TodoItem[] = [];
  const numberedPattern = /^\s*(\d+)[.)]\s+\*{0,2}([^*\n]+)/gm;
  for (const match of message.matchAll(numberedPattern)) {
    let text = match[2].trim().replace(/\*{1,2}$/, "").trim();
    if (text.length > 5 && !text.startsWith("`") && !text.startsWith("/") && !text.startsWith("-")) {
      const cleaned = cleanStepText(text);
      if (cleaned.length > 3) items.push({ step: items.length + 1, text: cleaned, completed: false });
    }
  }
  return items;
}

function renderTodoList(todos: TodoItem[]): string {
  return todos.map((t) => `${t.completed ? "~~" : ""}${t.step}. ${t.text}${t.completed ? "~~" : ""}`).join("\n");
}

export function registerAnnoVibePlanModeExtension(pi: ExtensionAPI): void {
  let planModeEnabled = false;
  let toolsCalledThisTurn = false;
  let executionMode = false;
  let todoItems: TodoItem[] = [];

  async function togglePlanMode(ctx: ExtensionContext) {
    planModeEnabled = !planModeEnabled;
    executionMode = false;
    todoItems = [];

    if (planModeEnabled) {
      await pi.setActiveTools(PLAN_MODE_TOOLS);
      ctx.ui.notify(`Plan mode enabled. Tools: ${PLAN_MODE_TOOLS.join(", ")}`);
    } else {
      await pi.setActiveTools(NORMAL_MODE_TOOLS);
      ctx.ui.notify("Plan mode disabled. Full access restored.");
    }
  }

  // Register /plan command
  pi.registerCommand("plan", {
    description: "Toggle plan mode (read-only exploration)",
    handler: async (_args, ctx) => {
      await togglePlanMode(ctx);
    },
  });

  // Register --plan CLI flag
  pi.registerFlag("plan", {
    description: "Start in plan mode (read-only exploration)",
    type: "boolean",
    default: false,
  });

  // Block destructive bash in plan mode
  pi.on("tool_call", async (event) => {
    if (!planModeEnabled) return;
    if (event.toolName !== "bash") return;

    const command = event.input.command as string;
    if (!isSafeCommand(command)) {
      return {
        block: true,
        reason: `Plan mode: destructive command blocked. Use /plan to disable plan mode first.\nCommand: ${command}`,
      };
    }
  });

  // Track step completion based on tool results
  pi.on("tool_result", async (_event, ctx) => {
    toolsCalledThisTurn = true;
    if (!executionMode || todoItems.length === 0) return;

    const nextStep = todoItems.find((t) => !t.completed);
    if (nextStep) {
      nextStep.completed = true;
    }
  });

  // Filter out stale plan context when not in plan mode
  pi.on("context", async (event) => {
    if (planModeEnabled) return;
    const filtered = event.messages.filter((m) => {
      if (m.role === "user" && Array.isArray(m.content)) {
        const hasOldContext = m.content.some(
          (c: { type: string; text?: string }) =>
            c.type === "text" && c.text?.includes("[PLAN MODE ACTIVE]"),
        );
        if (hasOldContext) return false;
      }
      return true;
    });
    return { messages: filtered };
  });

  // Inject plan mode context
  pi.on("before_agent_start", async () => {
    if (!planModeEnabled && !executionMode) return;

    if (planModeEnabled) {
      return {
        message: {
          customType: "plan-mode-context",
          content: `[PLAN MODE ACTIVE]
You are in plan mode — a read-only exploration mode for safe code analysis.

Restrictions:
- You can only use: read, bash, grep, find, ls
- You CANNOT use: edit, write (file modifications are disabled)
- Bash is restricted to READ-ONLY commands
- Focus on analysis, planning, and understanding the codebase

Create a detailed numbered plan:
1. First step description
2. Second step description
...

Do NOT make changes — just describe what you would do.`,
          display: false,
        },
      };
    }

    if (executionMode && todoItems.length > 0) {
      const remaining = todoItems.filter((t) => !t.completed);
      return {
        message: {
          customType: "plan-execution-context",
          content: `[EXECUTING PLAN — Full tool access enabled]\n\nRemaining steps:\n${remaining.map((t) => `${t.step}. ${t.text}`).join("\n")}\n\nExecute each step in order.`,
          display: false,
        },
      };
    }
  });

  // After agent finishes
  pi.on("agent_end", async (event, ctx) => {
    // In execution mode, check if all steps complete
    if (executionMode && todoItems.length > 0) {
      const allComplete = todoItems.every((t) => t.completed);
      if (allComplete) {
        ctx.sendMessage(
          {
            customType: "plan-complete",
            content: `**Plan Complete!** ✓\n\n${renderTodoList(todoItems)}`,
            display: true,
          },
          { triggerTurn: false },
        );
        executionMode = false;
        todoItems = [];
        await pi.setActiveTools(NORMAL_MODE_TOOLS);
      }
      return;
    }

    if (!planModeEnabled) return;

    // Extract todos from last assistant message
    const messages = (event as { messages?: Array<{ role: string; content?: Array<{ type: string; text?: string }> }> }).messages;
    if (messages) {
      const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
      if (lastAssistant?.content && Array.isArray(lastAssistant.content)) {
        const textContent = lastAssistant.content
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        if (textContent) {
          const extracted = extractTodoItems(textContent);
          if (extracted.length > 0) todoItems = extracted;
        }
      }
    }

    const hasTodos = todoItems.length > 0;

    // Show todo list in chat
    if (hasTodos) {
      ctx.sendMessage(
        {
          customType: "plan-todo-list",
          content: `**Plan Steps (${todoItems.length}):**\n\n${todoItems.map((t) => `☐ ${t.text}`).join("\n")}`,
          display: true,
        },
        { triggerTurn: false },
      );
    }

    // Ask what to do next
    if (!ctx.hasUI) return;
    const choice = await ctx.ui.select("Plan mode — what next?", [
      hasTodos ? "Execute the plan" : "Start executing",
      "Stay in plan mode",
      "Refine the plan",
    ]);

    if (choice?.startsWith("Execute") || choice?.startsWith("Start")) {
      planModeEnabled = false;
      executionMode = hasTodos;
      await pi.setActiveTools(NORMAL_MODE_TOOLS);

      const execMsg = hasTodos
        ? `Execute the plan. Start with: ${todoItems[0].text}`
        : "Execute the plan you just created.";
      ctx.sendMessage(
        { customType: "plan-mode-execute", content: execMsg, display: true },
        { triggerTurn: true },
      );
    } else if (choice === "Refine the plan") {
      const refinement = await ctx.ui.input("What should be refined?");
      if (refinement && ctx.ui.setEditorText) {
        ctx.ui.setEditorText(refinement);
      }
    }
  });

  // Initialize on session start — restore persisted plan state
  pi.on("session_start", async (_event, ctx) => {
    if (pi.getFlag?.("plan") === true) {
      planModeEnabled = true;
    }

    const entries = ctx.sessionManager.getEntries();
    const planEntry = entries
      .filter((e: { type: string; customType?: string }) => e.type === "custom" && e.customType === "plan-mode")
      .pop() as { data?: { enabled: boolean; todos?: TodoItem[]; executing?: boolean } } | undefined;

    if (planEntry?.data) {
      if (planEntry.data.enabled !== undefined) planModeEnabled = planEntry.data.enabled;
      if (planEntry.data.todos) todoItems = planEntry.data.todos;
      if (planEntry.data.executing) executionMode = planEntry.data.executing;
    }

    if (planModeEnabled) {
      await pi.setActiveTools(PLAN_MODE_TOOLS);
    }
  });

  // Persist plan state at turn start, reset tool tracking
  pi.on("turn_start", async () => {
    toolsCalledThisTurn = false;
    pi.appendEntry("plan-mode", {
      enabled: planModeEnabled,
      todos: todoItems,
      executing: executionMode,
    });
  });

  // Handle non-tool turn completion
  pi.on("turn_end", async (_event, ctx) => {
    if (!executionMode || todoItems.length === 0) return;
    if (!toolsCalledThisTurn) {
      const nextStep = todoItems.find((t) => !t.completed);
      if (nextStep) nextStep.completed = true;
    }
  });
}
