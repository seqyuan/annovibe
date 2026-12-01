/**
 * Which commands require an idle session — pure, no SDK imports.
 *
 * Replaces seven copies of `if (this.isBusy()) throw new SessionBusyError(...)`
 * in `lib/rpc-manager.ts`. The wrapper still throws `SessionBusyError` itself
 * (its `code: "SESSION_BUSY"` / message are part of the HTTP contract: the
 * route maps it to 409), this module only answers "does this command need an
 * idle session?".
 *
 * Two commands are deliberately **outside** the table:
 * - `prompt` reserves the run through `activePromptRunId` *before* any async
 *   work, and must also reject when another tab already holds the run even if
 *   `isBusy()` has not caught up yet.
 * - `bash` additionally checks `inner.isBashRunning`, because a shell run does
 *   not always mark the agent as busy.
 */

export const IDLE_GATED_COMMANDS = [
  "set_model",
  "fork",
  "navigate_tree",
  "set_thinking_level",
  "compact",
  "set_tools",
  "append_message",
  "set_context_budget",
] as const;

export type GatedCommand = (typeof IDLE_GATED_COMMANDS)[number];

const IDLE_GATED = new Set<string>(IDLE_GATED_COMMANDS);

/** True only for the commands that must run on an idle session. */
export function commandRequiresIdle(command: string): boolean {
  return IDLE_GATED.has(command);
}
