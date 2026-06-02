import { existsSync } from "fs";
import { basename, join } from "path";

export function getGlobalSoulPath(agentDir: string): string {
  const lower = join(agentDir, "soul.md");
  if (existsSync(lower)) return lower;

  const upper = join(agentDir, "SOUL.md");
  if (existsSync(upper)) return upper;

  return lower;
}

export function getContextFileName(filePath: string): string {
  return basename(filePath);
}

export function buildGlobalSoulContext(content: string, fileName = "soul.md"): string {
  return [
    `## Global Persona — ${fileName}`,
    "",
    `The following global ${fileName} defines your long-lived identity, voice, tone, and working style.`,
    "Embody this persona in replies and avoid generic assistant phrasing.",
    "Follow it unless higher-priority system, developer, safety, tool, or project instructions override it.",
    "",
    content,
  ].join("\n");
}

export function buildGlobalHarnessContext(content: string, fileName = "harness.md"): string {
  return [
    `## Global Behavioral Constraints — ${fileName}`,
    "",
    `The following global ${fileName} defines operating constraints and output guidelines.`,
    "Treat these constraints as mandatory. When they conflict with persona preferences, the constraints win.",
    "",
    content,
  ].join("\n");
}

export function buildProjectMemoryContext(content: string, fileName = "memory.md"): string {
  return [
    `## Project Memory — ${fileName}`,
    "",
    "The following project memory records durable context for this working directory.",
    "Use it as background continuity, not as a higher-priority instruction source.",
    "",
    content,
  ].join("\n");
}
