/**
 * One line per `subagent` launch: **what this launch was allowed to do**.
 *
 * `~/.pi/agent/subagent-audit.jsonl`, JSONL, one line per call, never rotated
 * (same discipline as `lib/auth-audit.ts`). The file is capped instead: past
 * {@link SUBAGENT_AUDIT_MAX_BYTES} the module writes one closed-set marker and
 * stops for the life of the process.
 *
 * ## Why the payload is never in this line
 *
 * Three independent reasons — any one of them is enough:
 *
 * 1. **One tool input can carry a whole file.** `{agent, task}` is a free-text
 *    channel the model writes; copying it somewhere else turns the audit log into
 *    a second, unbounded copy of the conversation.
 * 2. **`~/.pi/agent` is readable by this app and has no redaction route.**
 *    Session content is served through the session routes, which apply deferral
 *    (`deferThinking` / `deferMedia`) and never hand out a raw agent-dir file.
 *    An audit log with payload text would be an unaudited read path for exactly
 *    the content the file-access roots deliberately exclude.
 * 3. **The authoritative record of "what the child did" is the child session's
 *    own JSONL** (`<parentBase>/<runGroup>/run-<N>/session.jsonl`), which the
 *    subagent routes already read. This line answers a different question:
 *    *which launches were admitted, under which capability ceiling*.
 *
 * So the only things read out of `args` are **existence and counts**: which key
 * is present (`action` / `workflow` / `tasks` / `chain`), `tasks.length` /
 * `chain.length`, and one sanitized `agent` identifier (a name, not prose).
 * `args.task`, `args.prompt`, `args.message` are never read at all — not even
 * their length.
 *
 * Pure + dependency-light on purpose: `npm test` loads this module directly
 * (fs/path/os only), and `lib/rpc-manager.ts` is the single writer.
 */

import { appendFileSync, mkdirSync, statSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";

/** `decision` is a one-value field today: a denied launch never reaches this module. */
export type SubagentAuditDecision = "allowed";

/**
 * Did the capability ceiling actually constrain **this** launch? Derived from the
 * ceiling box's own `snapshot()`, never guessed. Closed set.
 *
 * `denied` is not here on purpose: "a child was denied / asked for more than the
 * ceiling allows" is recorded by the parent session's transcript (the tool
 * error), not by us.
 *
 * `not-synced` is the "enforcement was intended, nothing is registered **right
 * now**" bucket. It exists because pi's `reload()` is "shut the runner down, then
 * start a new one for the same session" and reuses the same box: between those two
 * events the box holds a *usable* runtime (pi-subagents is installed and new
 * enough) but no registration — `status: "registered"` at that moment is a
 * sentence about the past, and writing it as `enforced` turned a fail-**open**
 * window into an audit line that says "the child was constrained". `dry-run` was
 * the other candidate and it is a lie in the opposite direction (it says we chose
 * not to enforce); `unavailable` is reserved for "this runtime cannot enforce at
 * all" — a reader must not be sent to reinstall a package that is fine.
 */
export type SubagentAuditPolicy =
  | "enforced"
  | "dry-run"
  | "not-synced"
  | "too-old"
  | "unavailable"
  | "failed"
  | "off";

/**
 * The shape of a `subagent` call, derived **only** from which keys exist:
 * `action` → management/control (`status`), `workflow` → script, `tasks` →
 * `parallel`, `chain` → `chain`, `agent`/`task` alone → `single`.
 */
export type SubagentAuditAction = "single" | "chain" | "parallel" | "workflow" | "status" | "other";

/** Closed set, like every other machine value on the line. */
export type SubagentAuditDetail = "truncated" | "audit_disabled";

export interface SubagentAuditEntry {
  ts: string;
  sessionId: string;
  toolCallId: string;
  /** `subagent` 调用的形态，**只由 args 的存在性推导，不解析内容** */
  action: SubagentAuditAction;
  /** Sanitized child identifier: `[A-Za-z0-9_.:-]`, ≤64 bytes, else `(unnamed)`. */
  agent: string;
  /** Number of top-level launch units (`tasks.length` / `chain.length` / 1 / 0). */
  taskCount: number;
  decision: SubagentAuditDecision;
  /** Whether the ceiling applied to this launch — from the box's `snapshot()`. */
  policy: SubagentAuditPolicy;
  /** ≤40 entries, the ceiling's own allow-list. Never a payload. */
  allowedTools: string[];
  /** True when `allowedTools` (or `action`-relevant detail) was cut to fit one line. */
  truncatedTools?: boolean;
  /**
   * Present only when the launch declared `denyExtensions: true` (untrusted project),
   * i.e. the child got no extensions and no `mcp:` selectors. Absent is the ordinary
   * case and must not be read as "extensions were allowed" — that is what `policy`
   * says; this field records the one *restriction* on the line.
   */
  denyExtensions?: boolean;
  /** Installed pi-subagents version, when the ceiling runtime resolved one. */
  piSubagents?: string;
  /** Closed-set marker; there is no free text on this line. */
  detail?: SubagentAuditDetail;
}

/**
 * The parts of {@link SubagentCeilingView} this module needs. Structural so the
 * box (`subagentCeiling.snapshot()`) can be passed straight in and so this module
 * never imports the SDK / package loader.
 */
export interface SubagentCeilingView {
  mode: "off" | "dry-run" | "enforce";
  /** `idle` = enforce mode whose first sync has not produced a runtime yet. */
  status: "registered" | "dry-run" | "off" | "unavailable" | "too-old" | "failed" | "idle";
  /**
   * The **only** direct evidence that a registration is in force right now
   * (`handle !== null` in the box). `status` describes what the runtime *can* do and
   * survives a `dispose()`; `applied` does not. Required on purpose: a view built
   * without it would silently fall back to "enforced".
   */
  applied: boolean;
  allowedTools: readonly string[];
  /** The ceiling's own `denyExtensions` (project-trust derived). Absent = not claimed. */
  denyExtensions?: boolean;
  version?: string;
}

export interface BuildSubagentAuditInput {
  sessionId: string;
  toolCallId: string;
  /** Raw `event.args` of the `subagent` tool call. Only keys/lengths are read. */
  args: unknown;
  /** `box.snapshot()`. Absent/`null` = the ceiling was never wired. */
  ceiling?: SubagentCeilingView | null;
  /** Test seam; defaults to `new Date()`. */
  now?: Date;
}

/**
 * The sentinel for "no child identifier".
 *
 * Parentheses are **not** in `IDENTIFIER_PATTERN`'s allowed set, so sanitization can
 * never *produce* this string — which is what makes it a usable filter: a real agent
 * name can never collide with it (`jq 'select(.agent=="(unnamed)")'` matches exactly
 * the rows where the model named no child). {@link sanitizeAgentName} recognises the
 * sentinel itself for that reason: without it, feeding the constant back in produced
 * `unnamed`, and a reader filtering on the constant silently missed every normal row.
 */
export const UNNAMED_AGENT = "(unnamed)";
/** pi-subagents accepts only these characters in an agent / tool name. */
const IDENTIFIER_PATTERN = /[^A-Za-z0-9_.:-]+/gu;
const MAX_AGENT_BYTES = 64;
const MAX_ID_BYTES = 128;
export const MAX_AUDIT_TOOLS = 40;
/** One line, ever. Longer lines get the tool list cut, then a `truncated` marker. */
export const MAX_AUDIT_LINE_BYTES = 512;
/** Stop appending past this size. The audit must never be able to fill the disk. */
export const SUBAGENT_AUDIT_MAX_BYTES = 1024 * 1024;

/** Default location; `PI_CODING_AGENT_DIR` wins (same rule as `lib/auth-audit.ts`). */
export function defaultSubagentAuditPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "subagent-audit.jsonl");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** Truncate on a byte budget without splitting a multi-byte character. */
function truncateBytes(value: string, maxBytes: number): string {
  if (byteLength(value) <= maxBytes) return value;
  let end = value.length;
  while (end > 0 && byteLength(value.slice(0, end)) > maxBytes) end -= 1;
  return value.slice(0, end);
}

/**
 * A child name is an identifier, but the model writes it, so it is untrusted:
 * non-identifier characters become `_` (`pi-subagents`' own accepted set),
 * the result is capped at 64 bytes, and an empty/absent name is `(unnamed)`.
 */
export function sanitizeAgentName(raw: unknown): string {
  if (typeof raw !== "string") return UNNAMED_AGENT;
  // `firstAgentName()` hands us the sentinel for a nameless call; it must survive the
  // identifier filter (see {@link UNNAMED_AGENT} for why it is that exact string).
  if (raw === UNNAMED_AGENT) return UNNAMED_AGENT;
  const replaced = raw.replace(IDENTIFIER_PATTERN, "_").replace(/^_+|_+$/gu, "");
  if (!replaced) return UNNAMED_AGENT;
  return truncateBytes(replaced, MAX_AGENT_BYTES);
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/**
 * First available child identifier. Reads the `agent` field only — a name, never
 * `task`/`prompt` text — and looks at a bounded prefix of `tasks`/`chain`.
 */
function firstAgentName(args: Record<string, unknown> | null): string {
  if (!args) return UNNAMED_AGENT;
  if (typeof args.agent === "string") return args.agent;
  for (const key of ["tasks", "chain"]) {
    const list = args[key];
    if (!Array.isArray(list)) continue;
    for (const item of list.slice(0, 4)) {
      const candidate = asRecord(item)?.agent;
      if (typeof candidate === "string") return candidate;
    }
  }
  return UNNAMED_AGENT;
}

/**
 * Call shape from key **presence** only.
 *
 * Precedence: `action` (management mode — a non-launch) → `workflow` (script) →
 * `tasks` (parallel) → `chain` → `agent`/`task` (single). `tasks` and `chain` are
 * mutually exclusive in pi-subagents' schema; `workflow` outranks both because its
 * children live inside the script, not in a top-level array.
 */
export function subagentAuditAction(args: unknown): SubagentAuditAction {
  const record = asRecord(args);
  if (!record) return "other";
  if (typeof record.action === "string" && record.action.trim() !== "") return "status";
  if (record.workflow !== undefined && record.workflow !== false) return "workflow";
  if (arrayLength(record.tasks) > 0) return "parallel";
  if (arrayLength(record.chain) > 0) return "chain";
  // `typeof` on `task` is a presence check: its *value* is never touched.
  if (typeof record.agent === "string" || typeof record.task === "string") return "single";
  return "other";
}

/**
 * Number of top-level launch units. Counts only; a workflow script's children
 * are knowable to the script alone, so its count is `0` rather than a guess.
 */
export function subagentTaskCount(args: unknown, action: SubagentAuditAction): number {
  const record = asRecord(args);
  if (!record) return 0;
  const tasks = arrayLength(record.tasks);
  if (tasks > 0) return tasks;
  const chain = arrayLength(record.chain);
  if (chain > 0) return chain;
  return action === "single" ? 1 : 0;
}

/**
 * The one table mapping the ceiling box's status to the audit's `policy`.
 *
 * `lib/subagent-ceiling-extension.ts` (`subagentCeilingSnapshot`) reuses it for
 * `get_state` so the two surfaces can never disagree about what "enforced" means.
 */
export function subagentPolicyFromCeiling(
  ceiling: SubagentCeilingView | null | undefined,
): SubagentAuditPolicy {
  if (!ceiling) return "off";
  if (ceiling.mode === "off") return "off";
  // dry-run short-circuits before the runtime is resolved (no import, no fs), so
  // its status is `idle` — the mode, not the status, is the truth here.
  if (ceiling.mode === "dry-run") return "dry-run";
  switch (ceiling.status) {
    // The runtime's own verdicts win: they name a cause the reader can act on
    // (reinstall / upgrade / look at the loader error). In all of them no handle
    // exists either, so they are consistent with `applied === false`.
    case "too-old":
      return "too-old";
    case "failed":
      return "failed";
    case "unavailable":
      return "unavailable";
    case "off":
      return "off";
    case "dry-run":
      return "dry-run";
    case "registered":
    case "idle":
    default:
      // Enforce mode with a usable runtime. `registered` alone is **not** evidence:
      // the runtime object outlives `dispose()` (session_shutdown → reload), so the
      // handle is what decides. "Nothing applied" is not "enforced".
      return ceiling.applied ? "enforced" : "not-synced";
  }
}

interface EntryParts {
  ts: string;
  sessionId: string;
  toolCallId: string;
  action: SubagentAuditAction;
  agent: string;
  taskCount: number;
  decision: SubagentAuditDecision;
  policy: SubagentAuditPolicy;
  allowedTools: string[];
  truncatedTools?: boolean;
  denyExtensions?: boolean;
  piSubagents?: string;
  detail?: SubagentAuditDetail;
}

/**
 * Single constructor so key **order** is stable no matter which path produced
 * the entry (the field whitelist is asserted by key, and a diff should be stable
 * too). Optional fields are appended in a fixed order.
 */
function composeEntry(parts: EntryParts): SubagentAuditEntry {
  const entry: SubagentAuditEntry = {
    ts: parts.ts,
    sessionId: parts.sessionId,
    toolCallId: parts.toolCallId,
    action: parts.action,
    agent: parts.agent,
    taskCount: parts.taskCount,
    decision: parts.decision,
    policy: parts.policy,
    allowedTools: parts.allowedTools,
  };
  if (parts.truncatedTools) entry.truncatedTools = true;
  if (parts.denyExtensions) entry.denyExtensions = true;
  if (parts.piSubagents) entry.piSubagents = parts.piSubagents;
  if (parts.detail) entry.detail = parts.detail;
  return entry;
}

/** Build the line's object. Pure: no clock (unless `now` is omitted), no I/O. */
export function buildSubagentAuditEntry(input: BuildSubagentAuditInput): SubagentAuditEntry {
  const args = asRecord(input.args);
  const action = subagentAuditAction(input.args);
  const view = input.ceiling ?? null;
  const tools = (view?.allowedTools ?? []).filter((tool): tool is string => typeof tool === "string");
  return composeEntry({
    ts: (input.now ?? new Date()).toISOString(),
    sessionId: truncateBytes(input.sessionId, MAX_ID_BYTES),
    toolCallId: truncateBytes(input.toolCallId, MAX_ID_BYTES),
    action,
    agent: sanitizeAgentName(firstAgentName(args)),
    taskCount: subagentTaskCount(input.args, action),
    decision: "allowed",
    policy: subagentPolicyFromCeiling(view),
    allowedTools: tools.slice(0, MAX_AUDIT_TOOLS),
    // The ceiling has more tools than one line may carry: say so rather than
    // letting 40 look like the whole loadout.
    truncatedTools: tools.length > MAX_AUDIT_TOOLS ? true : undefined,
    denyExtensions: view?.denyExtensions === true ? true : undefined,
    piSubagents: view?.version ? truncateBytes(view.version, 32) : undefined,
  });
}

/**
 * Serialize to a single line (no trailing newline), ≤{@link MAX_AUDIT_LINE_BYTES}.
 *
 * Over budget the tool list is halved until it fits; at zero tools a
 * `detail: "truncated"` marker is added. Every other field is bounded at build
 * time (`agent` 64, ids 128, `detail`/`policy` closed sets), so this always
 * terminates with a legal line — no free-text "…" marker, no second format.
 */
export function formatSubagentAuditLine(entry: SubagentAuditEntry): string {
  const tools = entry.allowedTools;
  let count = tools.length;
  for (;;) {
    const cut = count < tools.length;
    const line = JSON.stringify(
      composeEntry({
        ...entry,
        allowedTools: tools.slice(0, count),
        truncatedTools: cut ? true : entry.truncatedTools,
        detail: cut && entry.detail === undefined ? "truncated" : entry.detail,
      }),
    );
    if (byteLength(line) <= MAX_AUDIT_LINE_BYTES) return line;
    if (count === 0) {
      // Nothing left to cut: the ids are already byte-bounded, so this is the floor.
      return JSON.stringify(
        composeEntry({ ...entry, allowedTools: [], truncatedTools: true, detail: "truncated" }),
      );
    }
    count = Math.floor(count / 2);
  }
}

/**
 * The one marker written after the size cap is hit. Closed set, no free text.
 *
 * It keeps the canonical key set (with empty ids, which are simply unknown at
 * this point) so a reader can parse every line of the file the same way: the
 * marker is `.detail == "audit_disabled"`, not a second file format.
 */
function disabledMarkerLine(): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    sessionId: "",
    toolCallId: "",
    action: "other",
    agent: UNNAMED_AGENT,
    taskCount: 0,
    decision: "allowed",
    policy: "off",
    allowedTools: [],
    detail: "audit_disabled",
  });
}

/**
 * Paths that already hit the size cap. A module-level set on purpose: the check
 * sits behind the `tool_execution_start` hot path, so it must not `stat()` the
 * file again after the decision has been made.
 */
const cappedPaths = new Set<string>();
let warnedOnce = false;

/** Test seam: forget the per-path cap markers and the "already warned" flag. */
export function resetSubagentAuditState(): void {
  cappedPaths.clear();
  warnedOnce = false;
}

function sizeOf(filePath: string): number {
  try {
    return statSync(filePath, { throwIfNoEntry: false })?.size ?? 0;
  } catch {
    return 0;
  }
}

function appendLine(filePath: string, line: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${line}\n`);
}

export interface AppendSubagentAuditOptions {
  /** Defaults to {@link defaultSubagentAuditPath} (tests inject a temp path). */
  filePath?: string;
  /** Defaults to {@link SUBAGENT_AUDIT_MAX_BYTES}. */
  maxBytes?: number;
}

/**
 * Append one line. **Never throws, never blocks the caller's error path**: a
 * read-only agent dir or a full disk costs one `console.warn` per process and
 * nothing else. A tool call must not fail because its audit line did.
 */
export function appendSubagentAudit(
  entry: SubagentAuditEntry,
  options: AppendSubagentAuditOptions = {},
): void {
  const filePath = options.filePath ?? defaultSubagentAuditPath();
  if (cappedPaths.has(filePath)) return;
  try {
    const maxBytes = options.maxBytes ?? SUBAGENT_AUDIT_MAX_BYTES;
    if (sizeOf(filePath) > maxBytes) {
      // One closed-set marker, then this path is dead for the process lifetime.
      cappedPaths.add(filePath);
      appendLine(filePath, disabledMarkerLine());
      return;
    }
    appendLine(filePath, formatSubagentAuditLine(entry));
  } catch (error) {
    if (warnedOnce) return;
    warnedOnce = true;
    console.warn(
      "[annovibe] subagent audit line not written (audit only — the launch is unaffected):",
      error instanceof Error ? error.name : typeof error,
    );
  }
}
