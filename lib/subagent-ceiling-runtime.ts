/**
 * The only module in Annovibe that touches `pi-subagents/capability-ceiling`.
 *
 * Everything here is best-effort: an installed-package problem must never break a
 * chat turn. Every failure path returns a status instead of throwing, and the
 * warning is emitted **once per process per reason** (a session started per tab
 * must not print the same package error twenty times).
 *
 * Readiness is decided from `getPiSubagentsStatus()` (`lib/subagents.ts`), which
 * reads the agent dir's `settings.json` + installed `package.json` — no import
 * side effects. The module itself is then loaded lazily, through a real dynamic
 * `import()` of a file URL, because:
 *
 *   - the package is an installed *extension* (not a dependency of this repo), so
 *     it is not resolvable by a static import in a Next.js build;
 *   - `require()` cannot load it (ESM-only bundle).
 */

import { createRequire } from "module";
import { join } from "path";
import { pathToFileURL } from "url";

import { getPiSubagentsStatus, type PiSubagentsStatus } from "./subagents.ts";
import {
  ceilingModeFromEnv,
  SUBAGENT_CEILING_MODE_ENV,
  type SubagentCeiling,
  type SubagentCeilingMode,
} from "./subagent-ceiling-model.ts";

/**
 * `0.83.1` is the first release whose per-session-id lookup actually works
 * (before it, the ceiling registered by a host extension was not found by the
 * executor's `resolveCurrentSubagentCapabilityCeiling(ctx.sessionManager.getSessionId())`
 * path). Registering on an older build would look like it worked and enforce
 * nothing — the worse of the two failure modes, so we refuse instead.
 */
export const MIN_PI_SUBAGENTS_VERSION = "0.83.1";

/** Identifies Annovibe's registrations in pi-subagents' audit (`ceiling.sources`). */
export const SUBAGENT_CEILING_SOURCE = "annovibe";

export type SubagentCeilingStatus =
  | "registered"
  | "dry-run"
  | "off"
  | "unavailable"
  | "too-old"
  | "failed";

export interface SubagentCeilingHandle {
  dispose: () => void;
  /**
   * Present because pi-subagents' handle exposes it; using it keeps the
   * registration alive across a `set_tools` change instead of a
   * dispose-then-register window in which a child launch sees no ceiling.
   */
  update?: (ceiling: SubagentCeiling) => void;
}

export interface SubagentCeilingRuntime {
  status: SubagentCeilingStatus;
  mode: SubagentCeilingMode;
  version?: string;
  /** Machine-readable cause for `unavailable` / `too-old` / `failed`. */
  reason?: string;
  /** Undefined unless `status === "registered"`: the only path that may register. */
  register?: (ceiling: SubagentCeiling) => SubagentCeilingHandle;
}

/** Shape of the parts of the extension API we use (structural, so tests can fake it). */
export interface CeilingPackageApi {
  registerSubagentCapabilityCeiling: (options: {
    sessionId: string;
    source: string;
    ceiling: SubagentCeiling;
  }) => { update: (ceiling: SubagentCeiling) => void; dispose: () => void };
}

export interface CeilingRuntimeDeps {
  /** Defaults to `ceilingModeFromEnv(process.env[SUBAGENT_CEILING_MODE_ENV])`. */
  mode?: SubagentCeilingMode;
  /** The pi session id the ceiling is registered under (see `getSessionId()`). */
  sessionId?: string;
  /** Injection point for tests: package readiness probe. */
  status?: (agentDir?: string) => PiSubagentsStatus;
  /** Injection point for tests: module loader. Receives the package root. */
  loadModule?: (packagePath: string) => Promise<CeilingPackageApi>;
  /** Injection point for tests: warning sink. */
  warn?: (message: string) => void;
}

/** pi-subagents accepts only these characters in a ceiling entry. */
const CEILING_NAME_PATTERN = /^[A-Za-z0-9_.:-]+$/u;

const warnedOnce = new Set<string>();

/**
 * Runtime-built import: see `loadCeilingModule`. Bundlers rewrite
 * `import(variable)` into a module context, so the call has to be constructed at
 * runtime to actually reach the installed file.
 */
const importModule = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<unknown>;

function warnOnce(key: string, message: string, sink?: (message: string) => void): void {
  if (warnedOnce.has(key)) return;
  warnedOnce.add(key);
  (sink ?? ((text: string) => console.warn(text)))(message);
}

/** Test seam only: forget what has been warned (the Set is process-wide on purpose). */
export function resetSubagentCeilingWarnings(): void {
  warnedOnce.clear();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Import a file URL that lives outside the bundle. Two forms, because three loaders
 * disagree about what a dynamic import means:
 *
 * 1. `new Function("return import(specifier)")` — the form Next/webpack needs
 *    (a literal `import(variable)` becomes a module *context* that resolves to the
 *    bundle itself, the same trap `app/api/sessions/[id]/export/route.ts` works
 *    around). Works in plain Node ESM.
 * 2. A literal `import()` with `webpackIgnore` — the form a CJS transpiler needs.
 *    jiti (pi's extension loader, and therefore the P5 probe) compiles this file to
 *    CJS inside a `vm` context, where form 1 throws
 *    `A dynamic import callback was not specified.` — measured, not guessed.
 *    `webpackIgnore` keeps webpack from turning form 2 into a context module, so
 *    it costs nothing in the bundle that never reaches it.
 */
async function importExternalModule(specifier: string): Promise<unknown> {
  const failures: string[] = [];
  try {
    return await importModule(specifier);
  } catch (error) {
    failures.push(`new Function: ${messageOf(error)}`);
  }
  try {
    return await import(/* webpackIgnore: true */ specifier);
  } catch (error) {
    failures.push(`literal import: ${messageOf(error)}`);
  }
  throw new Error(failures.join("; "));
}

/** Parse `1.2.3` / `v1.2.3` / `1.2.3-beta.4`; null when unparseable. Prerelease is ignored. */
function parseVersion(raw: string | undefined): [number, number, number] | null {
  if (typeof raw !== "string") return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `actual` >= `minimum`. Unparseable input is never "at least". */
export function versionAtLeast(actual: string | undefined, minimum: string): boolean {
  const left = parseVersion(actual);
  const right = parseVersion(minimum);
  if (!left || !right) return false;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return true;
}

/**
 * Resolve the bundle entry: prefer the package's own `exports` map (it is the
 * supported surface), fall back to the published path. Both point at the same
 * file today; the fallback exists for a build that ships the bundle without an
 * exports map (or with a renamed subpath), where refusing to load would silently
 * disable enforcement.
 */
export function resolveCeilingModuleSpecifier(packagePath: string): string {
  try {
    const requireFromPackage = createRequire(join(packagePath, "package.json"));
    const resolved = requireFromPackage.resolve("pi-subagents/capability-ceiling");
    if (resolved) return resolved;
  } catch {
    // Fall through to the published bundle path.
  }
  return join(packagePath, "bundle", "capability-ceiling.js");
}

async function loadCeilingModule(packagePath: string): Promise<CeilingPackageApi> {
  const specifier = resolveCeilingModuleSpecifier(packagePath);
  // A file URL rather than a bare specifier: this module is bundled, and the
  // installed package must be loaded from disk at runtime (see
  // `importExternalModule` for why there are two import forms).
  const loaded = (await importExternalModule(pathToFileURL(specifier).href)) as Partial<CeilingPackageApi>;
  if (typeof loaded.registerSubagentCapabilityCeiling !== "function") {
    throw new Error(`missing registerSubagentCapabilityCeiling in ${specifier}`);
  }
  return loaded as CeilingPackageApi;
}

/**
 * Drop entries pi-subagents' validator would reject (control chars, over-long,
 * exotic characters). Dropping a name can only *narrow* the ceiling — the child
 * then does not get a tool the parent had — so it is fail-closed, unlike passing
 * the raw list and having `registerSubagentCapabilityCeiling()` throw (which would
 * leave the child with **no** ceiling at all).
 */
function sanitizeCeiling(ceiling: SubagentCeiling, warn?: (message: string) => void): SubagentCeiling {
  const allowedTools = ceiling.allowedTools.filter(
    (tool) => CEILING_NAME_PATTERN.test(tool) && Buffer.byteLength(tool, "utf8") <= 128,
  );
  if (allowedTools.length !== ceiling.allowedTools.length) {
    const dropped = ceiling.allowedTools.length - allowedTools.length;
    warnOnce(
      "dropped-tool-names",
      `[annovibe] subagent ceiling: dropped ${dropped} tool name(s) pi-subagents would reject; child loses access to them`,
      warn,
    );
  }
  return { allowedTools: [...allowedTools].sort(), denyExtensions: ceiling.denyExtensions === true };
}

function noopHandle(): SubagentCeilingHandle {
  return { dispose: () => {} };
}

/**
 * Decide whether enforcement is possible *and* wire the register call.
 *
 * Statuses:
 *   off / dry-run        — the mode short-circuits before any fs or import work.
 *   unavailable          — pi-subagents is not installed+configured.
 *   too-old              — installed, but below {@link MIN_PI_SUBAGENTS_VERSION}.
 *   failed               — module load (or an unusable session id) failed.
 *   registered           — `register()` is present and may be called.
 */
export async function resolveCeilingRuntime(
  agentDir?: string,
  deps: CeilingRuntimeDeps = {},
): Promise<SubagentCeilingRuntime> {
  const envMode = ceilingModeFromEnv(process.env[SUBAGENT_CEILING_MODE_ENV]);
  const mode = deps.mode ?? envMode.mode;
  if (deps.mode === undefined && envMode.warned) {
    warnOnce(
      `unknown-mode:${process.env[SUBAGENT_CEILING_MODE_ENV] ?? ""}`,
      `[annovibe] ${SUBAGENT_CEILING_MODE_ENV} has an unknown value; subagent ceiling stays off`,
      deps.warn,
    );
  }

  // Off / dry-run never touch the package: dry-run must be free of side effects
  // *including* loading a bundle that could register global state.
  if (mode === "off") return { status: "off", mode };
  if (mode === "dry-run") return { status: "dry-run", mode };

  const sessionId = deps.sessionId?.trim();
  if (!sessionId) {
    // pi-subagents resolves ceilings by session id only. Without one there is
    // nothing to register against, and registering under a guess would attach the
    // ceiling to the wrong session.
    return { status: "failed", mode, reason: "missing-session-id" };
  }

  const readStatus = deps.status ?? getPiSubagentsStatus;
  const packageStatus = readStatus(agentDir);
  if (!packageStatus.ready) {
    return {
      status: "unavailable",
      mode,
      version: packageStatus.version,
      reason: packageStatus.installed ? "not-configured" : "not-installed",
    };
  }
  if (!versionAtLeast(packageStatus.version, MIN_PI_SUBAGENTS_VERSION)) {
    return {
      status: "too-old",
      mode,
      version: packageStatus.version,
      reason: packageStatus.version ? `below-${MIN_PI_SUBAGENTS_VERSION}` : "unknown-version",
    };
  }

  const loader = deps.loadModule ?? loadCeilingModule;
  let api: CeilingPackageApi;
  try {
    api = await loader(packageStatus.packagePath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warnOnce(
      `load-failed:${reason}`,
      `[annovibe] subagent ceiling unavailable (pi-subagents capability-ceiling did not load): ${reason}`,
      deps.warn,
    );
    return { status: "failed", mode, version: packageStatus.version, reason };
  }

  return {
    status: "registered",
    mode,
    version: packageStatus.version,
    register: (ceiling: SubagentCeiling) => {
      try {
        const handle = api.registerSubagentCapabilityCeiling({
          sessionId,
          source: SUBAGENT_CEILING_SOURCE,
          ceiling: sanitizeCeiling(ceiling, deps.warn),
        });
        return {
          dispose: () => {
            try {
              handle.dispose();
            } catch {
              // Already disposed / registry gone: nothing left to clean up.
            }
          },
          update: (next: SubagentCeiling) => handle.update(sanitizeCeiling(next, deps.warn)),
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        warnOnce(
          `register-failed:${reason}`,
          `[annovibe] subagent ceiling registration failed; children are unconstrained: ${reason}`,
          deps.warn,
        );
        return noopHandle();
      }
    },
  };
}
