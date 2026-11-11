export type ToolPreset = "none" | "default" | "full" | "workbench" | "agent";

/** `get_tools` 的一行。`description` 只在 UI 里显示，预设推断只读 `name`/`active`。 */
export interface ToolEntry {
  name: string;
  description: string;
  active: boolean;
}

/**
 * 预设推断真正需要的两个字段 —— `ToolEntry` 的**结构子集**。
 *
 * 别把它并进 `ToolEntry`：`get_tools` 之外的调用方（例如按名字表构造的假数据）不必编一个
 * `description`，而这两个函数从不读它。
 */
export type ToolEntryLike = Pick<ToolEntry, "name" | "active">;

export const SUBAGENT_TOOL_NAME = "subagent";
export const MEMORY_TOOL_NAMES = ["retain", "recall", "reflect"] as const;
export type MemoryToolName = typeof MEMORY_TOOL_NAMES[number];

/**
 * 「能力工具」：会话启动时合并进 active 集合，但**不参与 preset 推断**。
 *
 * 为什么必须对推断不可见：`getPresetFromToolEntries()` 是**精确集合**比对。把
 * `automation_create` 塞进 `PRESET_FULL`，任何**现有**会话（active 集合里没有这个新名字）
 * 就匹配不上 `full`，直接落到兜底的 `default` —— 用户什么都没做，工具集被静默收窄。
 * 所以 `PRESET_*` 四个数组一个都不动，新工具走这条通道（`docs/plans/2026-11-11-automation-create-tool.md` §2.1）。
 */
export const AUTOMATION_TOOL_NAMES = ["automation_create"] as const;
export type AutomationToolName = typeof AUTOMATION_TOOL_NAMES[number];

function isAutomationToolName(name: string): name is AutomationToolName {
  return AUTOMATION_TOOL_NAMES.includes(name as AutomationToolName);
}

export const PRESET_NONE: string[] = [];
export const PRESET_DEFAULT: string[] = ["read", "bash", "edit", "write"];
export const PRESET_FULL: string[] = ["bash", "read", "edit", "write", "grep", "find", "ls"];
/** Legacy Workbench tool set. No longer offered in the UI, but kept so
 *  existing sessions still infer their preset and keep the kernel tools. */
export const PRESET_WORKBENCH: string[] = [...PRESET_FULL, "kernel_plot_run", "kernel_plot_inspect", "kernel_plot_stop", "kernel_plot_artifacts"];
export const PRESET_AGENT: string[] = [...PRESET_FULL, SUBAGENT_TOOL_NAME];

function sortedKey(names: string[]): string {
  return [...names].sort().join(",");
}

export function uniqueToolNames(names: string[]): string[] {
  return [...new Set(names)];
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
  // 能力工具在比对**之前**就被滤掉（两头都滤：memory 工具仍只从 `baseNames` 里滤，那是历史写法）。
  const activeNames = tools
    .filter((tool) => tool.active)
    .map((tool) => tool.name)
    .filter((name) => !isAutomationToolName(name));
  const baseNames = activeNames.filter((name) => !MEMORY_TOOL_NAMES.includes(name as MemoryToolName));
  const active = sortedKey(activeNames);
  const base = sortedKey(baseNames);
  if (active === "") return "none";
  if (active === sortedKey(PRESET_DEFAULT)) return "default";
  if (active === sortedKey(PRESET_FULL)) return "full";
  if (active === sortedKey(PRESET_WORKBENCH)) return "workbench";
  if (active === sortedKey(PRESET_AGENT)) return "agent";
  if (base === "") return "none";
  if (base === sortedKey(PRESET_DEFAULT)) return "default";
  if (base === sortedKey(PRESET_FULL)) return "full";
  if (base === sortedKey(PRESET_WORKBENCH)) return "workbench";
  if (base === sortedKey(PRESET_AGENT)) return "agent";
  if (activeNames.includes(SUBAGENT_TOOL_NAME)) return "agent";
  return "default";
}

export function getMemoryToolSelectionFromEntries(tools: ToolEntryLike[]): MemoryToolName[] {
  return MEMORY_TOOL_NAMES.filter((name) => tools.some((tool) => tool.active && tool.name === name));
}

/**
 * preset + memory 工具 + 能力工具 → 实际 active 集合。
 *
 * 第三参是**可选**的：不传 = 老行为（不带 `automation_create`），所以任何还没接门禁的调用点
 * 不会因为这次改动凭空多出一个工具。
 */
export function mergePresetAndMemoryTools(
  preset: ToolPreset,
  memoryTools: MemoryToolName[],
  options?: { automation?: boolean },
): string[] {
  const names = [...getToolNamesForPreset(preset), ...memoryTools];
  if (options?.automation === true) names.push(...AUTOMATION_TOOL_NAMES);
  return uniqueToolNames(names);
}
