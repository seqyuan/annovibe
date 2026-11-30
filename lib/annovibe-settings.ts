import { existsSync, mkdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writeFileAtomicResolvingLinksSync } from "./atomic-file.ts";
import { SUBAGENT_CEILING_MODES, type SubagentCeilingMode } from "./subagent-ceiling-model.ts";

export interface AnnoVibeSettings {
  /**
   * Generative UI (widget prompt + `show-widget` rendering) has no switch since
   * 0.8.204: it is always on. A legacy `generativeUI: false` left on disk is
   * simply dropped by `normalizeSettings()` — a retired field must not be able to
   * turn the capability back off, and re-adding the key silently would be a
   * hidden opt-out nobody can see in the UI.
   */
  plotIdleTimeoutMs: number;
  /** Periodic-fork guard: auto-fork when context grows too large. */
  forkEnabled: boolean;
  /** Show the click-only fork suggestion when context grows (no auto action). */
  forkSuggestEnabled: boolean;
  /** Banner threshold (input tokens) — show a fork suggestion banner. */
  forkSuggestTokens: number;
  /** Hard threshold (input tokens) — auto-fork once when crossed (session idle). */
  forkAutoTokens: number;
  /** Minimum displayed messages before the fork guard engages. */
  forkMinMessages: number;
  /**
   * Settings that predate this marker wrote `forkEnabled: true` by default
   * before the feature had any UI. Treat those legacy files as "off" once, so
   * upgrading does not keep auto-forking without an explicit opt-in.
   */
  forkSettingsVersion: number;
  /**
   * Subagent capability ceiling: `off` | `dry-run` | `enforce` (default `dry-run`).
   *
   * This is the **persisted** half of the switch; `ANNOVIBE_SUBAGENT_CEILING` still
   * wins over it (explicit, testable, ops-friendly) — the order is
   * env > this file > `dry-run` (`resolveSubagentCeilingMode()`). There is no UI
   * for it on purpose: `enforce` is a behaviour change for every child launch and
   * flipping it belongs to hand-editing this value, not to a mis-click.
   */
  subagentCeiling: SubagentCeilingMode;
}

export const DEFAULT_PLOT_IDLE_TIMEOUT_MS = 48 * 60 * 60 * 1000;

const DEFAULT_SETTINGS: AnnoVibeSettings = {
  plotIdleTimeoutMs: DEFAULT_PLOT_IDLE_TIMEOUT_MS,
  forkEnabled: false,
  forkSuggestEnabled: true,
  forkSuggestTokens: 180_000,
  forkAutoTokens: 400_000,
  forkMinMessages: 20,
  forkSettingsVersion: 1,
  subagentCeiling: "dry-run",
};

/** Bump when the fork settings need another one-time migration. */
const FORK_SETTINGS_VERSION = 1;

/** Once per process: a hand-edited bad value must not print on every read. */
let warnedInvalidCeilingMode = false;

function getSettingsPath(): string {
  return join(getAgentDir(), "annovibe-settings.json");
}

function getLegacySettingsPath(): string {
  return join(getAgentDir(), "pidex-settings.json");
}

function normalizeSettings(raw: unknown): AnnoVibeSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const data = raw as Partial<Record<keyof AnnoVibeSettings, unknown>>;
  const plotIdleTimeoutMs = typeof data.plotIdleTimeoutMs === "number" && Number.isFinite(data.plotIdleTimeoutMs) && data.plotIdleTimeoutMs >= 0
    ? Math.min(Math.round(data.plotIdleTimeoutMs), 30 * 24 * 60 * 60 * 1000)
    : DEFAULT_SETTINGS.plotIdleTimeoutMs;
  // Legacy files (no forkSettingsVersion) were written when auto-fork was an
  // invisible default; ignore their `forkEnabled: true` until the user opts in
  // through Settings → Sessions (which writes the version marker).
  const forkSettingsMigrated = data.forkSettingsVersion === FORK_SETTINGS_VERSION;
  return {
    plotIdleTimeoutMs,
    forkEnabled: forkSettingsMigrated && typeof data.forkEnabled === "boolean"
      ? data.forkEnabled
      : false,
    forkSuggestEnabled: typeof data.forkSuggestEnabled === "boolean"
      ? data.forkSuggestEnabled
      : true,
    forkSuggestTokens: typeof data.forkSuggestTokens === "number" && Number.isFinite(data.forkSuggestTokens) && data.forkSuggestTokens >= 10_000
      ? Math.min(Math.round(data.forkSuggestTokens), 900_000)
      : DEFAULT_SETTINGS.forkSuggestTokens,
    forkAutoTokens: typeof data.forkAutoTokens === "number" && Number.isFinite(data.forkAutoTokens) && data.forkAutoTokens >= 20_000
      ? Math.min(Math.round(data.forkAutoTokens), 2_000_000)
      : DEFAULT_SETTINGS.forkAutoTokens,
    forkMinMessages: typeof data.forkMinMessages === "number" && Number.isFinite(data.forkMinMessages) && data.forkMinMessages >= 5
      ? Math.min(Math.round(data.forkMinMessages), 500)
      : DEFAULT_SETTINGS.forkMinMessages,
    forkSettingsVersion: FORK_SETTINGS_VERSION,
    subagentCeiling: normalizeCeilingMode(data.subagentCeiling),
  };
}

/**
 * Closed-set check, default `dry-run`, and **never throws**: this file is hand-editable,
 * and a typo must not turn into either "enforce" (the one failure that changes what
 * every child may do) or a crashed settings read.
 *
 * The warning is printed once per process — `normalizeSettings()` runs on every read,
 * and a console line per request would be the only thing anyone ever sees.
 */
function normalizeCeilingMode(raw: unknown): SubagentCeilingMode {
  if (raw === undefined) return DEFAULT_SETTINGS.subagentCeiling;
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if ((SUBAGENT_CEILING_MODES as readonly string[]).includes(value)) {
    return value as SubagentCeilingMode;
  }
  if (!warnedInvalidCeilingMode) {
    warnedInvalidCeilingMode = true;
    console.warn(
      `[annovibe] annovibe-settings.json: subagentCeiling must be one of ${SUBAGENT_CEILING_MODES.join(" / ")}; using "${DEFAULT_SETTINGS.subagentCeiling}"`,
    );
  }
  return DEFAULT_SETTINGS.subagentCeiling;
}

export function readAnnoVibeSettings(): AnnoVibeSettings {
  const path = getSettingsPath();
  const target = existsSync(path) ? path : getLegacySettingsPath();
  if (!existsSync(target)) return { ...DEFAULT_SETTINGS };
  try {
    return normalizeSettings(JSON.parse(readFileSync(target, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeAnnoVibeSettings(next: Partial<AnnoVibeSettings>): AnnoVibeSettings {
  const settings = normalizeSettings({ ...readAnnoVibeSettings(), ...next });
  const path = getSettingsPath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // 原子替换：设置文件是“读旧值 → 合并 → 写全量”，截断式写入在中途死掉会把所有设置
  // （包括 fork 开关与 subagent ceiling 模式）一起丢掉。写穿符号链接的理由见 atomic-file.ts。
  writeFileAtomicResolvingLinksSync(path, JSON.stringify(settings, null, 2));
  return settings;
}
