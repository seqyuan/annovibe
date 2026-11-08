/**
 * The pure half of the subagent capability ceiling.
 *
 * "Whatever the parent turned off, a child must not be able to turn back on."
 * The mechanism lives in pi-subagents (`registerSubagentCapabilityCeiling`); this
 * module only decides *what* to declare, so it stays free of fs/network/module
 * loading and can be unit tested against event sequences.
 *
 * Three modes, one wiring path:
 *
 * - `off`      — do nothing at all (not even a log line).
 * - `dry-run`  — compute the ceiling, log one line, **never** register. Default,
 *                so shipping this changes no behaviour.
 * - `enforce`  — actually register it for the parent session id.
 *
 * `dry-run` being the default is deliberate: the ceiling is an allow-list, and an
 * allow-list bug (a tool the parent really needs, an agent name, an MCP selector)
 * fails closed in the child. Do not flip the default without the probe evidence
 * in `docs/` / the P2-2 report.
 */

export type SubagentCeilingMode = "off" | "dry-run" | "enforce";

export interface SubagentCeiling {
  /**
   * Every tool name the parent currently has active. pi-subagents intersects this
   * with the agent's declared `tools`, so the child can only ever get a subset.
   */
  allowedTools: string[];
  /**
   * Not wired yet: `true` would strip every extension (and every `mcp:` selector,
   * which `allowedTools` deliberately does not cover) from child launches.
   * Flipping it needs the project-trust decision plumbed through first — a child
   * silently losing its extensions is a bigger behavioural change than losing a
   * tool, so it stays `false` until that wiring exists.
   */
  denyExtensions: boolean;
}

/** Env var read by `ceilingModeFromEnv`; the runtime does not read it itself. */
export const SUBAGENT_CEILING_MODE_ENV = "ANNOVIBE_SUBAGENT_CEILING";

/**
 * Normalize the parent's live tool loadout into a ceiling: dedupe + sort.
 *
 * The empty array is meaningful, not "unset": a parent with every tool disabled
 * must produce `allowedTools: []`. Returning `undefined` (or omitting the field)
 * would mean "no restriction" and hand the child the full default loadout — the
 * exact bug this feature exists to prevent.
 *
 * What `[]` actually does downstream (measured against `pi-subagents@0.84.0`'s
 * `resolvePiLaunchToolPlan()`, audit R8-F4) is **not** "the child silently gets no
 * tools":
 *
 * - agent with no skills            → launches fine with `tools: []`;
 * - agent that needs lazy skills    → the launch **throws**
 *   `Capability ceiling … excludes required tool 'read' for lazy skill loading.`
 *
 * So the worst case is a failed launch whose message never mentions the parent's
 * tool menu. That is fail-closed and therefore correct, but do not describe it as
 * "the child gets nothing" — the reachable shape is really "the parent kept
 * `subagent` but turned `read` off" (`allowedTools: []` needs *every* tool off, and
 * then the `subagent` call itself cannot be made). Listed in `docs/tech-debt.md`
 * §23 item 5.
 */
export function buildSubagentCeiling(activeToolNames: readonly string[]): SubagentCeiling {
  return {
    allowedTools: [...new Set(activeToolNames)].sort(),
    denyExtensions: false,
  };
}

/**
 * True when re-registering is worth the round trip.
 *
 * Compares as *sets*: `allowedTools` is sorted by `buildSubagentCeiling`, but a
 * caller may hand us a hand-built ceiling, and "same tools in a different order"
 * is not a change — reporting it as one would re-register (and, in enforce mode,
 * emit an audit line) on every single turn.
 */
export function ceilingChanged(previous: SubagentCeiling | null, next: SubagentCeiling): boolean {
  if (!previous) return true;
  if (previous.denyExtensions !== next.denyExtensions) return true;
  const previousTools = new Set(previous.allowedTools);
  const nextTools = new Set(next.allowedTools);
  if (previousTools.size !== nextTools.size) return true;
  for (const tool of nextTools) {
    if (!previousTools.has(tool)) return true;
  }
  return false;
}

/**
 * Parse the mode switch.
 *
 * Unset → `dry-run` (the "compute and record but change nothing" default).
 * Known aliases are matched case-insensitively after trimming.
 *
 * An **unknown** value is `off`, not `enforce`: a typo (`enforced`, `dryrun`,
 * `ture`) must not silently start tightening every child. `warned` tells the
 * caller to say so once — silently ignoring a value the operator clearly meant to
 * set would be worse than not honouring it.
 */
export function ceilingModeFromEnv(raw: string | undefined): { mode: SubagentCeilingMode; warned: boolean } {
  const value = raw?.trim().toLowerCase() ?? "";
  if (value.length === 0) return { mode: "dry-run", warned: false };
  if (value === "off" || value === "0" || value === "false") return { mode: "off", warned: false };
  if (value === "enforce" || value === "1" || value === "true") return { mode: "enforce", warned: false };
  return { mode: "off", warned: true };
}
