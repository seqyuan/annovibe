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
  ceilingModeFromEnv,
  SUBAGENT_CEILING_MODE_ENV,
  type SubagentCeiling,
  type SubagentCeilingMode,
} from "./subagent-ceiling-model.ts";
import {
  resolveCeilingRuntime,
  type CeilingRuntimeDeps,
  type SubagentCeilingHandle,
  type SubagentCeilingRuntime,
  type SubagentCeilingStatus,
} from "./subagent-ceiling-runtime.ts";

export interface SubagentCeilingBoxOptions {
  /** Live loadout of the session (pi's `getActiveToolNames()`), read at every sync. */
  getActiveToolNames: () => readonly string[];
  /** Agent dir holding pi-subagents; defaults to `getPiSubagentsStatus()`'s own default. */
  agentDir?: string;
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
  /** True once a ceiling is actually registered with pi-subagents. */
  applied: boolean;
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
  const envMode = ceilingModeFromEnv(process.env[SUBAGENT_CEILING_MODE_ENV]);
  const mode: SubagentCeilingMode = options.deps?.mode ?? envMode.mode;
  if (envMode.warned && options.deps?.mode === undefined) {
    // A misspelled switch must not silently tighten children, and it must not
    // silently look honoured either: say it once, then stay off.
    console.warn(`[annovibe] ${SUBAGENT_CEILING_MODE_ENV} has an unknown value; subagent ceiling stays off`);
  }

  let sessionId: string | null = null;
  let applied: SubagentCeiling | null = null;
  let handle: SubagentCeilingHandle | null = null;
  let runtime: SubagentCeilingRuntime | null = null;
  let runtimePromise: Promise<SubagentCeilingRuntime> | null = null;
  let disposed = false;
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
    if (disposed || mode === "off") return;
    try {
      const next = buildSubagentCeiling(options.getActiveToolNames());
      if (!ceilingChanged(applied, next)) return;

      if (mode === "dry-run") {
        applied = next;
        logOnce(
          `[annovibe] subagent ceiling dry-run: mode=dry-run count=${next.allowedTools.length} allowedTools=${next.allowedTools.join(",") || "(none)"}`,
        );
        return;
      }

      // Enforce: nothing to register against until the session id is known. Leave
      // `applied` untouched so the next event retries.
      if (!sessionId) return;

      const resolved = await resolveRuntime();
      if (disposed) return;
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
      if (disposed) return;
      disposed = true;
      try {
        handle?.dispose();
      } catch {
        // Registry already gone (process teardown): nothing to release.
      }
      handle = null;
      applied = null;
    },
    snapshot() {
      return {
        mode,
        status: runtime?.status ?? (mode === "off" ? "off" : "idle"),
        version: runtime?.version,
        reason: runtime?.reason,
        allowedTools: applied?.allowedTools ?? [],
        applied: handle !== null,
      };
    },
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
