import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface PidexSettings {
  generativeUI: boolean;
}

const DEFAULT_SETTINGS: PidexSettings = {
  generativeUI: true,
};

function getSettingsPath(): string {
  return join(getAgentDir(), "pidex-settings.json");
}

function normalizeSettings(raw: unknown): PidexSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const data = raw as Partial<Record<keyof PidexSettings, unknown>>;
  return {
    generativeUI: typeof data.generativeUI === "boolean"
      ? data.generativeUI
      : DEFAULT_SETTINGS.generativeUI,
  };
}

export function readPidexSettings(): PidexSettings {
  const path = getSettingsPath();
  if (!existsSync(path)) return { ...DEFAULT_SETTINGS };
  try {
    return normalizeSettings(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writePidexSettings(next: Partial<PidexSettings>): PidexSettings {
  const settings = normalizeSettings({ ...readPidexSettings(), ...next });
  const path = getSettingsPath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2), "utf8");
  return settings;
}
