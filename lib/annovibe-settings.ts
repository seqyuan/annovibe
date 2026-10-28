import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface AnnoVibeSettings {
  generativeUI: boolean;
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
}

export const DEFAULT_PLOT_IDLE_TIMEOUT_MS = 48 * 60 * 60 * 1000;

const DEFAULT_SETTINGS: AnnoVibeSettings = {
  generativeUI: true,
  plotIdleTimeoutMs: DEFAULT_PLOT_IDLE_TIMEOUT_MS,
  forkEnabled: false,
  forkSuggestEnabled: true,
  forkSuggestTokens: 180_000,
  forkAutoTokens: 400_000,
  forkMinMessages: 20,
  forkSettingsVersion: 1,
};

/** Bump when the fork settings need another one-time migration. */
const FORK_SETTINGS_VERSION = 1;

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
    generativeUI: typeof data.generativeUI === "boolean"
      ? data.generativeUI
      : DEFAULT_SETTINGS.generativeUI,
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
  };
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
  writeFileSync(path, JSON.stringify(settings, null, 2), "utf8");
  return settings;
}
