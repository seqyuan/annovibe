/**
 * Inline extension: declare the parent's tool loadout as pi-subagents' capability
 * ceiling for this session.
 *
 * Zero prompt footprint on purpose — it registers no tool, appends no prompt text
 * and writes no settings. All it does is keep one registration in
 * pi-subagents' in-process registry in sync with `getActiveToolNames()`:
 *
 *   session_start      → capture `ctx.sessionManager.getSessionId()` (the key the
 *                        executor looks the ceiling up by), then sync.
 *   before_agent_start → sync again (idempotent; this is what makes a `set_tools`
 *                        change reach the *next* child launch even if the RPC
 *                        handler's own sync lost a race).
 *   session_shutdown   → release the registration.
 *
 * ## `dispose()` is not death
 *
 * pi's `session.reload()` is literally "emit `session_shutdown`, build a new runner
 * for the **same** session, emit `session_start`", and it reuses the extension
 * factories — hence this same box. So `dispose()` may only release the handle; a
 * later `sync()` has to be able to register again. Pinning the box dead here would
 * leave the reloaded session with **no** ceiling for the rest of its life while
 * the runtime object still reported `status: "registered"` — a fail-open window
 * whose audit line said `policy: "enforced"` (audit R8-F1).
 *
 * What `dispose()` does have to stop is an **in-flight** `sync()`: one that is
 * awaiting the module loader when the shutdown arrives must not register a handle
 * for a runner that is already gone. That is what `epoch` is for — not a terminal
 * flag (see `sync()`).
 *
 * Why the session id is captured in two events: `session_start` is the documented
 * place to read it, but a session that is created *inside* a run (fork, resume,
 * reload) can have its extension runtime started before the manager carries an id.
 * Whichever event produces a non-empty id first caches it; `sync()` silently skips
 * (and does not record a ceiling) while it is unknown, so the retry genuinely
 * re-registers instead of no-opping on a stale `applied` value.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  buildSubagentCeiling,
  ceilingChanged,
  resolveSubagentCeilingMode,
  sanitizeCeilingReasonCode,
  SUBAGENT_CEILING_MODE_ENV,
  type SubagentCeiling,
  type SubagentCeilingMode,
} from "./subagent-ceiling-model.ts";
import { readAnnoVibeSettings } from "./annovibe-settings.ts";
import {
  resolveCeilingRuntime,
  type CeilingRuntimeDeps,
  type SubagentCeilingHandle,
  type SubagentCeilingRuntime,
  type SubagentCeilingStatus,
} from "./subagent-ceiling-runtime.ts";
import { subagentPolicyFromCeiling, type SubagentAuditPolicy } from "./subagent-audit.ts";

export interface SubagentCeilingBoxOptions {
  /** Live loadout of the session (pi's `getActiveToolNames()`), read at every sync. */
  getActiveToolNames: () => readonly string[];
  /** Agent dir holding pi-subagents; defaults to `getPiSubagentsStatus()`'s own default. */
  agentDir?: string;
  /**
   * Project-trust reader, called **once** when the box is created.
   *
   * Injected rather than imported so this module keeps zero SDK/fs footprint (it is
   * loaded directly by `npm test`): `lib/rpc-manager.ts` passes
   * `() => getProjectTrustStatus(cwd, agentDir).trusted` (`lib/project-trust.ts`).
   *
   * Absent, or throwing, means **untrusted** — see {@link projectTrustForCeiling}.
   */
  resolveProjectTrusted?: () => boolean;
  /** Seams for the probe / tests (mode override, fake package status, fake loader). */
  deps?: Omit<CeilingRuntimeDeps, "sessionId">;
}

export interface SubagentCeilingSnapshot {
  mode: SubagentCeilingMode;
  /** `idle` = not synced yet (off, or no session id seen). */
  status: SubagentCeilingStatus | "idle";
  version?: string;
  reason?: string;
  allowedTools: string[];
  /** The value the ceiling carries for `enforce`: `true` = no extensions / `mcp:`. */
  denyExtensions: boolean;
  /** True once a ceiling is actually registered with pi-subagents. */
  applied: boolean;
}

/** The project-trust decision a box is built on. Derived once, never per turn. */
export interface ProjectTrustForCeiling {
  trusted: boolean;
  denyExtensions: boolean;
  /** Closed-set code, only present when the decision could not be read at all. */
  reason?: "trust-unreadable";
}

/**
 * Turn "can this project's extensions run?" into the ceiling's `denyExtensions`.
 *
 * Fail-closed in both failure shapes, and neither is silent:
 *
 * - **no reader wired** → untrusted (`denyExtensions: true`). A box built without a
 *   trust source has no business letting a child inherit project-local extensions;
 *   the production wiring (`lib/rpc-manager.ts`) always passes one, and
 *   `lib/subagent-wiring-guards.test.mjs` pins that.
 * - **reader throws** → untrusted **and** `reason: "trust-unreadable"`, so
 *   `get_state.subagentCeiling` / the panel line can say *why* extensions are off
 *   instead of looking like a deliberate setting.
 *
 * A non-boolean answer is not trusted either (`=== true` — only a positive answer
 * opens the door).
 */
export function projectTrustForCeiling(read: (() => boolean) | undefined): ProjectTrustForCeiling {
  if (!read) return { trusted: false, denyExtensions: true };
  try {
    const trusted = read() === true;
    return { trusted, denyExtensions: !trusted };
  } catch {
    return { trusted: false, denyExtensions: true, reason: "trust-unreadable" };
  }
}

export interface SubagentCeilingBox {
  /** Cache the pi session id (`ctx.sessionManager.getSessionId()`). Idempotent. */
  attachSessionId: (sessionId: string | undefined) => void;
  /** Recompute and (in enforce mode) update the registration. Never throws. */
  sync: () => Promise<void>;
  /** Release the registration and stop syncing. Idempotent. */
  dispose: () => void;
  snapshot: () => SubagentCeilingSnapshot;
}

export function createSubagentCeilingBox(options: SubagentCeilingBoxOptions): SubagentCeilingBox {
  // Mode resolution: **env > `annovibe-settings.json` > `dry-run`**
  // (`resolveSubagentCeilingMode`). `deps.mode` is the test seam and wins over both.
  //
  // The settings read happens *here* (and not in the runtime module) so the runtime
  // and its tests stay hermetic; the box is created once per session start, so this
  // is one small JSON read per wrapper, not per turn.
  const resolvedMode = options.deps?.mode === undefined
    ? resolveSubagentCeilingMode({
      env: process.env[SUBAGENT_CEILING_MODE_ENV],
      settings: readAnnoVibeSettings().subagentCeiling,
    })
    : { mode: options.deps.mode, source: "env" as const, warned: false };
  const mode: SubagentCeilingMode = resolvedMode.mode;
  if (resolvedMode.warned) {
    // A misspelled switch must not silently tighten children, and it must not
    // silently look honoured either: say it once, then stay where the resolver put
    // us (env typo → off, bad settings value → dry-run). The message names the
    // *source* that failed — “ANNOVIBE_SUBAGENT_CEILING is unknown” sends the reader
    // to an env var they never set when the file was the problem.
    console.warn(
      resolvedMode.source === "env"
        ? `[annovibe] ${SUBAGENT_CEILING_MODE_ENV} has an unknown value; subagent ceiling stays ${mode}`
        : `[annovibe] annovibe-settings.json subagentCeiling has an unknown value; subagent ceiling stays ${mode}`,
    );
  }

  let sessionId: string | null = null;
  /**
   * Read **once**, at creation: the box is rebuilt per wrapper start, and a trust
   * change already destroys idle wrappers (`rpc-manager`), so re-reading per turn
   * would only add an fs hit to every `before_agent_start`.
   */
  const trust = projectTrustForCeiling(options.resolveProjectTrusted);
  let applied: SubagentCeiling | null = null;
  let handle: SubagentCeilingHandle | null = null;
  let runtime: SubagentCeilingRuntime | null = null;
  let runtimePromise: Promise<SubagentCeilingRuntime> | null = null;
  /**
   * Bumped by `dispose()`. A `sync()` that is awaiting the module loader when the
   * shutdown arrives captures it and bails on the other side — the only thing
   * `dispose()` has to be terminal about (a freshly started `sync()` must still be
   * able to register; see the module comment).
   */
  let epoch = 0;
  let lastLine = "";

  /** One line per state change — never per turn, and never the raw payload. */
  const logOnce = (line: string): void => {
    if (line === lastLine) return;
    lastLine = line;
    console.info(line);
  };

  const resolveRuntime = (): Promise<SubagentCeilingRuntime> => {
    runtimePromise ??= resolveCeilingRuntime(options.agentDir, {
      ...options.deps,
      mode,
      sessionId: sessionId ?? undefined,
    }).then((resolved) => {
      runtime = resolved;
      return resolved;
    });
    return runtimePromise;
  };

  const sync = async (): Promise<void> => {
    if (mode === "off") return;
    const startedEpoch = epoch;
    try {
      const next = buildSubagentCeiling(options.getActiveToolNames(), { projectTrusted: trust.trusted });
      if (!ceilingChanged(applied, next)) return;

      if (mode === "dry-run") {
        applied = next;
        logOnce(
          `[annovibe] subagent ceiling dry-run: mode=dry-run count=${next.allowedTools.length} denyExtensions=${next.denyExtensions} allowedTools=${next.allowedTools.join(",") || "(none)"}`,
        );
        return;
      }

      // Enforce: nothing to register against until the session id is known. Leave
      // `applied` untouched so the next event retries.
      if (!sessionId) return;

      const resolved = await resolveRuntime();
      // A `dispose()` (session shutdown, or a wrapper teardown) happened while the
      // loader was in flight: registering now would attach a ceiling to a runner
      // that no longer exists. The next `session_start` starts a fresh sync.
      if (epoch !== startedEpoch) return;
      if (!resolved.register) {
        applied = next;
        logOnce(
          `[annovibe] subagent ceiling enforce skipped: status=${resolved.status}${resolved.reason ? ` reason=${resolved.reason}` : ""}`,
        );
        return;
      }

      if (handle) {
        if (handle.update) {
          handle.update(next);
        } else {
          // No in-place update available: swap, then re-register.
          handle.dispose();
          handle = resolved.register(next);
        }
      } else {
        handle = resolved.register(next);
        logOnce(
          `[annovibe] subagent ceiling registered: version=${resolved.version ?? "?"} count=${next.allowedTools.length}`,
        );
      }
      applied = next;
    } catch (error) {
      // A ceiling bug must never break a turn. The registration (if any) stays as
      // it was; the next sync retries.
      console.warn(
        "[annovibe] subagent ceiling sync failed:",
        error instanceof Error ? error.name : typeof error,
      );
    }
  };

  return {
    attachSessionId(candidate: string | undefined) {
      const trimmed = candidate?.trim();
      if (!trimmed || sessionId) return;
      sessionId = trimmed;
    },
    sync,
    dispose() {
      epoch += 1;
      try {
        handle?.dispose();
      } catch {
        // Registry already gone (process teardown): nothing to release.
      }
      handle = null;
      // Also drop the memo so the next `sync()` re-registers instead of concluding
      // "nothing changed": nothing is registered any more, so the render of
      // `ceilingChanged()` against a stale `applied` would be a lie.
      applied = null;
    },
    snapshot() {
      return {
        mode,
        status: runtime?.status ?? (mode === "off" ? "off" : "idle"),
        version: runtime?.version,
        // A trust-read failure is a fact about this box, not about the runtime: it has
        // to survive the runtime failing to resolve (otherwise the only reader that
        // explains *why* extensions are denied goes blank).
        reason: runtime?.reason ?? trust.reason,
        allowedTools: applied?.allowedTools ?? [],
        // Before the first sync (and in `off` mode) this is what the ceiling *would*
        // declare — the answer comes from trust, not from `applied`.
        denyExtensions: applied?.denyExtensions ?? trust.denyExtensions,
        applied: handle !== null,
      };
    },
  };
}

/** The `get_state` shape: count-only, path-free, no free text. */
export interface SubagentCeilingState {
  mode: SubagentCeilingMode;
  status: SubagentCeilingStatus | "not-synced";
  /** **A count, not the list** — `get_state` is a status line, not an inventory. */
  allowedTools: number;
  /**
   * Whether the ceiling still lets a child `read`.
   *
   * `read` is not an ordinary tool: pi-subagents throws at launch for an agent that
   * loads skills lazily when the ceiling excludes it (`… excludes required tool
   * 'read' for lazy skill loading.`). A count of zero is *not* the same signal — an
   * empty allow-list fails only for skill-bearing agents — so the UI needs this
   * one bit to warn before the launch fails instead of after.
   */
  allowsRead: boolean;
  /** `true` = extensions and `mcp:` selectors are declared closed for children (untrusted project). */
  denyExtensions: boolean;
  /** Closed-set short code (never a message): see {@link sanitizeCeilingReason}. */
  reason?: string;
  /** True while a registration is actually in pi-subagents' registry, right now. */
  applied: boolean;
}

/**
 * The runtime's `reason` is sometimes an error message — and a module-load error
 * message contains an absolute path (`Cannot find module '/Users/…/.pi/agent/…'`).
 * Only closed-set codes may leave the process through `get_state`.
 *
 * Delegates to `sanitizeCeilingReasonCode()` (`lib/subagent-ceiling-model.ts`) so
 * the closed set has one owner; kept exported because this is the name the audit /
 * `get_state` path (and its tests) already use.
 */
export function sanitizeCeilingReason(reason: string | undefined): string | undefined {
  return sanitizeCeilingReasonCode(reason);
}

/**
 * Count-only view of the box for `get_state` (task B of the ceiling audit work).
 *
 * `null` = never wired; the field is present either way so a client can tell
 * "this build has no ceiling" from "the field is missing".
 *
 * Boundary discipline: this reads the box's **in-memory** snapshot (built by
 * `session_start` / `before_agent_start`) and returns it. It never calls
 * `sync()`, never resolves the runtime, never imports the package and never
 * touches the fs — `get_state` is polled by every open tab.
 *
 * `status` reuses {@link subagentPolicyFromCeiling} (the same table the audit
 * line uses), so "enforced" can never mean two different things in the two
 * places a user might look.
 */
export function subagentCeilingSnapshot(box: SubagentCeilingBox | null): SubagentCeilingState | null {
  if (!box) return null;
  let view: SubagentCeilingSnapshot;
  try {
    view = box.snapshot();
  } catch {
    // A status reader must never be the thing that breaks a polled endpoint.
    // `denyExtensions: false` here is "we claim nothing", not "extensions are open".
    return {
      mode: "off",
      status: "failed",
      allowedTools: 0,
      allowsRead: false,
      denyExtensions: false,
      reason: "unknown",
      applied: false,
    };
  }
  const policy: SubagentAuditPolicy = subagentPolicyFromCeiling(view);
  return {
    mode: view.mode,
    // `status: "registered"` used to be derived from the runtime alone, which keeps
    // saying "registered" after `dispose()`. The handle (`applied`) is the evidence,
    // so enforce-without-a-handle reads `not-synced` — never `registered`.
    status: policy === "enforced" ? "registered" : policy,
    allowedTools: view.allowedTools.length,
    allowsRead: view.allowedTools.includes("read"),
    denyExtensions: view.denyExtensions === true,
    applied: view.applied,
    ...(view.reason ? { reason: sanitizeCeilingReason(view.reason) } : {}),
  };
}

/**
 * Register the inline extension. The factory is passed in `extensionFactories`
 * (`rpc-manager.startRpcSession`), so it runs for every session start in-process.
 */
export function registerSubagentCeilingExtension(box: SubagentCeilingBox) {
  return (pi: ExtensionAPI): void => {
    pi.on("session_start", async (_event, ctx) => {
      box.attachSessionId(ctx.sessionManager.getSessionId());
      // This is also the **re-arm** after a `session_shutdown` that came from
      // `session.reload()`: `dispose()` released the handle, so this sync registers
      // again (see the module comment — do not make this a no-op).
      await box.sync();
    });

    pi.on("before_agent_start", async (_event, ctx) => {
      // Second chance at the id (see the module comment): `attachSessionId` is a
      // no-op once one is cached, so this is free on every later turn.
      box.attachSessionId(ctx.sessionManager.getSessionId());
      await box.sync();
    });

    pi.on("session_shutdown", () => {
      box.dispose();
    });
  };
}
