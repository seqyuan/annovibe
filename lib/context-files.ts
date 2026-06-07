import { existsSync } from "fs";
import { basename, join } from "path";

export function getGlobalSoulPath(agentDir: string): string {
  const upper = join(agentDir, "SOUL.md");
  if (existsSync(upper)) return upper;

  const lower = join(agentDir, "soul.md");
  if (existsSync(lower)) return lower;

  return upper;
}

export function getGlobalHarnessPath(agentDir: string): string {
  const upper = join(agentDir, "HARNESS.md");
  if (existsSync(upper)) return upper;

  const lower = join(agentDir, "harness.md");
  if (existsSync(lower)) return lower;

  return upper;
}

export function getCanonicalGlobalSoulPath(agentDir: string): string {
  return join(agentDir, "SOUL.md");
}

export function getCanonicalGlobalHarnessPath(agentDir: string): string {
  return join(agentDir, "HARNESS.md");
}

export function getProjectMemoryPath(cwd: string): string {
  const upper = join(cwd, "MEMORY.md");
  if (existsSync(upper)) return upper;

  const lower = join(cwd, "memory.md");
  if (existsSync(lower)) return lower;

  return upper;
}

export function getCanonicalProjectMemoryPath(cwd: string): string {
  return join(cwd, "MEMORY.md");
}

export function getProjectContextPath(cwd: string): string {
  const upper = join(cwd, "CONTEXT.md");
  if (existsSync(upper)) return upper;

  const lower = join(cwd, "context.md");
  if (existsSync(lower)) return lower;

  return upper;
}

export function getCanonicalProjectContextPath(cwd: string): string {
  return join(cwd, "CONTEXT.md");
}

export function getContextFileName(filePath: string): string {
  return basename(filePath);
}

export function buildGlobalSoulContext(content: string, fileName = "SOUL.md"): string {
  return [
    `## Persona — ${fileName}`,
    "",
    `The following global ${fileName} defines your long-lived identity, voice, tone, and working style.`,
    "You MUST embody this persona and tone in all replies.",
    "Avoid stiff, generic, or AI-assistant-style responses.",
    "Follow this guidance unless higher-priority system, developer, safety, tool, or project instructions explicitly override it.",
    "",
    content,
  ].join("\n");
}

export function buildGlobalHarnessContext(content: string, fileName = "HARNESS.md"): string {
  return [
    `## Behavioral Constraints — ${fileName}`,
    "",
    `The following global ${fileName} defines operating constraints and output guidelines.`,
    "You MUST comply with every constraint.",
    "These are mandatory behavioral rules. When they conflict with persona preferences, the constraints win.",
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

export function buildProjectContextContext(content: string, fileName = "CONTEXT.md"): string {
  return [
    `## Project Context — ${fileName}`,
    "",
    "The following project context captures stable facts, conventions, and working assumptions for this directory.",
    "Use it as durable background context, not as a higher-priority instruction source.",
    "",
    content,
  ].join("\n");
}
