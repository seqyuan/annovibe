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
 *
 * The mode is resolved **env > `annovibe-settings.json` > `dry-run`** by
 * `resolveSubagentCeilingMode()` below. Everything else in this module is pure and
 * import-free (no fs, no SDK, no module loading), which is why the wire projection
 * (`parseSubagentCeilingSnapshot`) lives here too: both the server box and the
 * client parser need the same closed sets.
 */

export type SubagentCeilingMode = "off" | "dry-run" | "enforce";

/** The closed set of modes, in one place: settings normalisation, env parsing and the
 * wire projection all read it from here (no second copy to drift). */
export const SUBAGENT_CEILING_MODES: readonly SubagentCeilingMode[] = ["off", "dry-run", "enforce"];

/**
 * The closed set of *statuses* a ceiling reader may see.
 *
 * Derived from `subagentPolicyFromCeiling()` (`lib/subagent-audit.ts`) at the call
 * site — `registered` is the one value that function never returns, because it
 * reports the handle (`applied`) rather than the runtime object's own opinion.
 * Anything outside this list is dropped, never forwarded: `status` is a machine
 * value, not a message.
 */
export const SUBAGENT_CEILING_STATUSES = [
  "off",
  "dry-run",
  "registered",
  "not-synced",
  "too-old",
  "unavailable",
  "failed",
] as const;

export type SubagentCeilingStatusValue = (typeof SUBAGENT_CEILING_STATUSES)[number];

/**
 * Closed-set reason codes. A *message* may never leave the process here: the
 * module-load failure path carries `Cannot find module '/Users/…/…'`.
 */
export const SUBAGENT_CEILING_REASON_CODES = [
  "missing-session-id",
  "not-installed",
  "not-configured",
  "unknown-version",
  "below-min-version",
  /**
   * The project-trust decision could not be read (the store threw / the reader did).
   * Fail-closed: such a project is treated as **untrusted**, so `denyExtensions`
   * goes `true` and children inherit no extensions / no `mcp:` selectors.
   */
  "trust-unreadable",
  "unknown",
] as const;

/**
 * The **wire** shape of a ceiling snapshot (`get_state.subagentCeiling` and
 * `subagent_capabilities.ceiling`): closed sets, a **count** instead of the tool
 * list, no paths, no free text.
 */
export interface SubagentCeilingSnapshotWire {
  mode: SubagentCeilingMode;
  status: SubagentCeilingStatusValue;
  /** A count, never the list — a status line is not an inventory. */
  allowedTools: number;
  /**
   * The ceiling's registered `denyExtensions` value: `true` = children get no
   * extensions and no `mcp:` selectors (the project is not trusted).
   *
   * Derived from project trust at box creation (`lib/project-trust.ts`), so a
   * reader can tell "extensions stay available to children" from "they do not"
   * without reading `get_state`'s JSON. It says nothing about *enforcement* — that
   * is `mode` + `status` (and `applied` on the server side); in `dry-run` nothing is
   * registered, so this value describes what *would* be declared.
   */
  denyExtensions: boolean;
  /**
   * Whether the ceiling still lets a child `read`. `undefined` on a server that
   * predates the field — callers must treat "unknown" as "do not claim anything"
   * rather than as `false` (a false claim here says "children will fail to launch").
   */
  allowsRead?: boolean;
  /** Closed-set short code (see {@link SUBAGENT_CEILING_REASON_CODES}). */
  reason?: string;
}

export interface SubagentCeiling {
  /**
   * Every tool name the parent currently has active. pi-subagents intersects this
   * with the agent's declared `tools`, so the child can only ever get a subset.
   *
   * Measured against `pi-subagents@0.84.0`: it also filters the **`mcp:` selectors**
   * (`effectiveMcpSelections` / `effectiveMcpTools`) by this same set, so
   * "`mcp:` is only reachable through `denyExtensions`" was **not** true — see
   * `lib/subagent-ceiling-contract.test.mjs`.
   */
  allowedTools: string[];
  /**
   * `true` strips every extension **and** every `mcp:` selector from child
   * launches. Fed by project trust: `lib/project-trust.ts` says whether the cwd has
   * trust-requiring resources the user accepted, and a project that is *not*
   * trusted must not have its extensions executed by a child either.
   */
  denyExtensions: boolean;
}

/**
 * Inputs that are **not** derived from the parent's tool loadout.
 *
 * `projectTrusted` is an explicit input on purpose: this module stays pure (no fs,
 * no SDK, no `ProjectTrustStore` import), so the caller — `createSubagentCeilingBox()`
 * — reads trust once and hands the boolean down. `trust-unreadable` never reaches
 * here: the caller degrades that to `false` (untrusted) and records the reason.
 */
export interface BuildSubagentCeilingOptions {
  /** `true` only when the project trust store positively says the cwd is trusted. */
  projectTrusted?: boolean;
}

/**
 * The one switch, read by `createSubagentCeilingBox()` (via
 * {@link resolveSubagentCeilingMode}) and by the runtime's env-only fallback.
 * Nothing else reads it.
 */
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
/**
 * Tools pi-subagents gives a **child** for its own plumbing, not capabilities the
 * parent chose to enable.
 *
 * `contact_supervisor` / `intercom` / `bg_wait` / `structured_output` are the child's
 * upward channels (the package registers them at runtime through the native supervisor
 * channel), and `watchdog_diff` is what a watchdog child reads the repo with. A ceiling
 * built from the parent's *active* tools would strip all five — the parent has no reason
 * to hold a child's upward channel — and the measured consequence on this machine was 5
 * of 31 real child sessions losing a tool they had actually used
 * (`docs/plans/2026-11-09-enforce-impact-assessment.md`).
 *
 * Being in `allowedTools` **permits**; it does not provision. A name the agent did not
 * declare, or that no extension registers, changes nothing.
 */
/** The delegation tool: its presence is what makes a child possible at all. */
const DELEGATION_TOOL_NAME = "subagent";

export const SUBAGENT_CHILD_COORDINATION_TOOLS: readonly string[] = Object.freeze([
  "contact_supervisor",
  "intercom",
  "bg_wait",
  "structured_output",
  "watchdog_diff",
]);

export function buildSubagentCeiling(
  activeToolNames: readonly string[],
  options: BuildSubagentCeilingOptions,
): SubagentCeiling {
  return {
    // Parent's loadout, plus the child's own coordination tools **when this parent can
    // delegate at all**. The ceiling is a permission list, so permitting plumbing the
    // parent never needed is correct — but "the parent has no tools" must still mean
    // "the child gets nothing" (`[]` is a claim, not an absence). A parent without
    // `subagent` cannot launch a child, so that case keeps the empty list unchanged.
    allowedTools: [
      ...new Set([
        ...activeToolNames,
        ...(activeToolNames.includes(DELEGATION_TOOL_NAME) ? SUBAGENT_CHILD_COORDINATION_TOOLS : []),
      ]),
    ].sort(),
    // Only a **positive** trust answer opens extensions. `undefined` (no answer),
    // `{}` and a reader that returned something else all mean "not trusted" —
    // `denyExtensions` is the restrictive direction, so unknown is never `false`.
    // The optional chain is for a JS caller that omitted the argument entirely: a
    // missing input is also “no answer”, not a crash.
    denyExtensions: options?.projectTrusted === true ? false : true,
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

/** Where the resolved mode came from — a closed set, used by tests and logs. */
export type SubagentCeilingModeSource = "env" | "settings" | "default";

export interface ResolveSubagentCeilingModeInput {
  /** Raw `ANNOVIBE_SUBAGENT_CEILING` value (already read from `process.env` by the caller). */
  env?: string | undefined;
  /**
   * `annovibe-settings.json`'s `subagentCeiling`. Typed `unknown` on purpose: this
   * function must survive a hand-edited file, and validating it here (not just in
   * `normalizeSettings()`) is what keeps a malformed value from ever reaching the
   * box as a mode.
   */
  settings?: unknown;
}

export interface ResolvedSubagentCeilingMode {
  mode: SubagentCeilingMode;
  source: SubagentCeilingModeSource;
  /** True when the caller should say something once (a value it could not honour). */
  warned: boolean;
}

/** Env aliases, matched case-insensitively after trimming. `true`/`1` are the
 * shell conventions operators actually type. */
const ENV_MODE_VALUES: Readonly<Record<string, SubagentCeilingMode>> = {
  off: "off",
  "0": "off",
  false: "off",
  "dry-run": "dry-run",
  enforce: "enforce",
  "1": "enforce",
  true: "enforce",
};

/**
 * Resolve the mode switch: **env > `annovibe-settings.json` > `dry-run`**.
 *
 * The order is deliberate. The env var is the operator's explicit switch (and the
 * only thing a test can set without touching the user's settings file), so it
 * wins; settings carry the decision across restarts; `dry-run` is the default that
 * changes no behaviour.
 *
 * Failure directions:
 *
 * - **unknown env value → `off` + warn**, never `enforce`: a typo (`enforced`,
 *   `ture`, `on`) must not silently start tightening every child, and it must not
 *   silently look honoured either.
 * - **invalid settings value → `dry-run` + warn**: the file is hand-editable, and
 *   `dry-run` is the same answer the store's `normalizeSettings()` gives. In the
 *   real call path this branch is unreachable (the store normalises first); it
 *   exists so a direct caller cannot pass junk through. A blank string / `null`
 *   counts as "the field was cleared", not as a value to complain about.
 *
 * `"dry-run"` is accepted as an env value as well. It used to fall into the
 * unknown branch — i.e. the *documented default* spelled out loud logged “unknown
 * value” and turned the ceiling **off**, which is the opposite of what it says.
 */
export function resolveSubagentCeilingMode(
  input: ResolveSubagentCeilingModeInput = {},
): ResolvedSubagentCeilingMode {
  const env = (input.env ?? "").trim().toLowerCase();
  if (env.length > 0) {
    const mode = ENV_MODE_VALUES[env];
    if (mode) return { mode, source: "env", warned: false };
    return { mode: "off", source: "env", warned: true };
  }

  // A blank string is "the field was cleared", i.e. absent — same as deleting the key.
  // Anything else that is not one of the three modes is a value a human typed and
  // got wrong, so it is reported rather than silently ignored.
  const rawSettings = input.settings;
  const settings = typeof rawSettings === "string" ? rawSettings.trim().toLowerCase() : "";
  if (settings.length > 0) {
    if ((SUBAGENT_CEILING_MODES as readonly string[]).includes(settings)) {
      return { mode: settings as SubagentCeilingMode, source: "settings", warned: false };
    }
    return { mode: "dry-run", source: "settings", warned: true };
  }
  // Present but not a string at all (a number / object in a hand-edited file).
  if (rawSettings !== undefined && rawSettings !== null && typeof rawSettings !== "string") {
    return { mode: "dry-run", source: "settings", warned: true };
  }

  return { mode: "dry-run", source: "default", warned: false };
}

/**
 * Env-only view of {@link resolveSubagentCeilingMode}.
 *
 * Kept because `lib/subagent-ceiling-runtime.ts` resolves the mode on its own when
 * a caller did not pass one — and it must stay **hermetic**: reading
 * `annovibe-settings.json` there would make the runtime's tests depend on the
 * developer's machine (a real file saying `off` would silently change them). The
 * box resolves env **and** settings and hands the answer down via `deps.mode`.
 */
export function ceilingModeFromEnv(raw: string | undefined): { mode: SubagentCeilingMode; warned: boolean } {
  const resolved = resolveSubagentCeilingMode({ env: raw });
  return { mode: resolved.mode, warned: resolved.warned };
}

/**
 * `sanitizeCeilingReason()` without the extension wrapper: closed-set codes only,
 * and the runtime's one templated reason (`below-0.83.1`) folded into
 * `below-min-version`. Unknown input → `unknown`, never the original string.
 */
export function sanitizeCeilingReasonCode(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  if ((SUBAGENT_CEILING_REASON_CODES as readonly string[]).includes(reason)) {
    return reason;
  }
  if (/^below-\d+\.\d+\.\d+$/u.test(reason)) return "below-min-version";
  return "unknown";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Project **anything** into the wire shape, or `null`.
 *
 * Same discipline as `lib/subagent-control-projection.ts`: whitelist the fields,
 * coerce the count, drop everything else — a new field added upstream must not
 * reach the browser by default. Used on both sides of the wire (the server box
 * projects its snapshot, the client projects the reply), so the closed sets can
 * only ever be written once.
 *
 * Never throws: this runs on network input and on a status reader.
 */
export function parseSubagentCeilingSnapshot(raw: unknown): SubagentCeilingSnapshotWire | null {
  const record = asRecord(raw);
  if (!record) return null;
  const mode = record.mode;
  if (typeof mode !== "string" || !(SUBAGENT_CEILING_MODES as readonly string[]).includes(mode)) {
    return null;
  }
  const status = record.status;
  if (typeof status !== "string" || !(SUBAGENT_CEILING_STATUSES as readonly string[]).includes(status)) {
    return null;
  }
  const rawCount = record.allowedTools;
  // Counts are counts: a negative / non-finite / fractional value is not an error
  // worth failing the whole snapshot over, it is a 0 (same rule as `pickCount()`).
  const count = typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawCount))
    : 0;
  const reason = typeof record.reason === "string" ? sanitizeCeilingReasonCode(record.reason) : undefined;
  return {
    mode: mode as SubagentCeilingMode,
    status: status as SubagentCeilingStatusValue,
    allowedTools: count,
    // Only a literal `true` claims "extensions are denied". An older server that does
    // not send the field must not be read as claiming it; the hint's whole job is to
    // avoid sentences we cannot back.
    denyExtensions: record.denyExtensions === true,
    // Tri-state on purpose: an older server omits it, and `false` would be a claim
    // ("read is excluded") we cannot back.
    ...(typeof record.allowsRead === "boolean" ? { allowsRead: record.allowsRead } : {}),
    ...(reason ? { reason } : {}),
  };
}
