export type ToolPreset = "none" | "default" | "full" | "workbench" | "agent";

export interface ToolEntryLike {
  name: string;
  active: boolean;
}

export const SUBAGENT_TOOL_NAME = "subagent";

export const PRESET_NONE: string[] = [];
export const PRESET_DEFAULT: string[] = ["read", "bash", "edit", "write"];
export const PRESET_FULL: string[] = ["bash", "read", "edit", "write", "grep", "find", "ls"];
export const PRESET_WORKBENCH: string[] = [...PRESET_FULL, "kernel_plot_run", "kernel_plot_stop", "kernel_plot_artifacts"];
export const PRESET_AGENT: string[] = [...PRESET_FULL, SUBAGENT_TOOL_NAME];

function sortedKey(names: string[]): string {
  return [...names].sort().join(",");
}

export function getToolNamesForPreset(preset: ToolPreset): string[] {
  switch (preset) {
    case "none":
      return PRESET_NONE;
    case "default":
      return PRESET_DEFAULT;
    case "workbench":
      return PRESET_WORKBENCH;
    case "agent":
      return PRESET_AGENT;
    case "full":
    default:
      return PRESET_FULL;
  }
}

export function getPresetFromToolEntries(tools: ToolEntryLike[]): ToolPreset {
  const activeNames = tools.filter((tool) => tool.active).map((tool) => tool.name);
  const active = sortedKey(activeNames);
  if (active === "") return "none";
  if (active === sortedKey(PRESET_DEFAULT)) return "default";
  if (active === sortedKey(PRESET_FULL)) return "full";
  if (active === sortedKey(PRESET_WORKBENCH)) return "workbench";
  if (active === sortedKey(PRESET_AGENT)) return "agent";
  if (activeNames.includes(SUBAGENT_TOOL_NAME)) return "agent";
  return "default";
}
