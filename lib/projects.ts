import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { dirname, basename, join } from "path";
import { getAgentDir, listAllSessions } from "./session-reader";
import type { ProjectInfo, SessionInfo } from "./types";

interface ProjectRecord {
  cwd: string;
  name?: string;
  hidden?: boolean;
  addedAt?: string;
  lastAccessed?: string;
}

interface ProjectRegistry {
  version: 1;
  projects: Record<string, ProjectRecord>;
}

function getProjectsPath(): string {
  return join(getAgentDir(), "annovibe-projects.json");
}

function normalizeCwd(cwd: string): string {
  return cwd.trim().replace(/[\\/]+$/, "") || cwd.trim();
}

function fallbackProjectName(cwd: string): string {
  const normalized = normalizeCwd(cwd);
  return basename(normalized) || normalized || "No Project";
}

function readRegistry(): ProjectRegistry {
  const path = getProjectsPath();
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<ProjectRegistry>;
    const projects: Record<string, ProjectRecord> = {};
    const rawProjects = raw.projects && typeof raw.projects === "object" ? raw.projects : {};
    for (const [key, value] of Object.entries(rawProjects)) {
      if (!value || typeof value !== "object") continue;
      const record = value as Partial<ProjectRecord>;
      const cwd = normalizeCwd(typeof record.cwd === "string" ? record.cwd : key);
      if (!cwd) continue;
      projects[cwd] = {
        cwd,
        ...(typeof record.name === "string" ? { name: record.name } : {}),
        ...(typeof record.hidden === "boolean" ? { hidden: record.hidden } : {}),
        ...(typeof record.addedAt === "string" ? { addedAt: record.addedAt } : {}),
        ...(typeof record.lastAccessed === "string" ? { lastAccessed: record.lastAccessed } : {}),
      };
    }
    return { version: 1, projects };
  } catch {
    return { version: 1, projects: {} };
  }
}

function writeRegistry(registry: ProjectRegistry): void {
  const path = getProjectsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(registry, null, 2), "utf8");
}

function projectExists(cwd: string): boolean {
  try {
    return statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

function summarizeSessions(sessions: SessionInfo[]): Map<string, { count: number; last: string | null; created: string | null }> {
  const summaries = new Map<string, { count: number; last: string | null; created: string | null }>();
  for (const session of sessions) {
    const cwd = normalizeCwd(session.cwd || "");
    if (!cwd) continue;
    const summary = summaries.get(cwd) ?? { count: 0, last: null, created: null };
    summary.count += 1;
    if (!summary.last || session.modified > summary.last) summary.last = session.modified;
    if (!summary.created || session.created < summary.created) summary.created = session.created;
    summaries.set(cwd, summary);
  }
  return summaries;
}

export async function listProjects(options: { includeHidden?: boolean } = {}): Promise<ProjectInfo[]> {
  const [sessions, registry] = await Promise.all([listAllSessions(), Promise.resolve(readRegistry())]);
  const sessionSummaries = summarizeSessions(sessions);
  const cwds = new Set<string>([...sessionSummaries.keys(), ...Object.keys(registry.projects)]);
  const projects: ProjectInfo[] = [];

  for (const cwd of cwds) {
    const record = registry.projects[cwd];
    if (record?.hidden && !options.includeHidden) continue;
    const summary = sessionSummaries.get(cwd);
    const source = summary && record ? "both" : summary ? "session" : "manual";
    const lastAccessed = record?.lastAccessed && (!summary?.last || record.lastAccessed > summary.last)
      ? record.lastAccessed
      : summary?.last ?? record?.lastAccessed ?? null;

    projects.push({
      cwd,
      name: record?.name,
      displayName: record?.name?.trim() || fallbackProjectName(cwd),
      chatCount: summary?.count ?? 0,
      lastAccessed,
      created: summary?.created ?? record?.addedAt ?? null,
      hidden: record?.hidden,
      exists: existsSync(cwd) ? projectExists(cwd) : false,
      source,
    });
  }

  projects.sort((a, b) => {
    const aTime = a.lastAccessed ?? a.created ?? "";
    const bTime = b.lastAccessed ?? b.created ?? "";
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return a.displayName.localeCompare(b.displayName);
  });

  return projects;
}

export function upsertProject(cwdInput: string, fields: { name?: string | null; hidden?: boolean } = {}): ProjectInfo {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  const now = new Date().toISOString();
  const prev = registry.projects[cwd];
  const next: ProjectRecord = {
    cwd,
    addedAt: prev?.addedAt ?? now,
    lastAccessed: now,
    ...(prev?.name ? { name: prev.name } : {}),
    hidden: fields.hidden ?? false,
  };
  if (fields.name !== undefined) {
    const name = fields.name?.trim() ?? "";
    if (name) next.name = name;
  }
  registry.projects[cwd] = next;
  writeRegistry(registry);
  return {
    cwd,
    name: next.name,
    displayName: next.name?.trim() || fallbackProjectName(cwd),
    chatCount: 0,
    lastAccessed: next.lastAccessed ?? null,
    created: next.addedAt ?? null,
    hidden: next.hidden,
    exists: projectExists(cwd),
    source: "manual",
  };
}

export function renameProject(cwdInput: string, nameInput: string): void {
  const cwd = normalizeCwd(cwdInput);
  const name = nameInput.trim();
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  const prev = registry.projects[cwd];
  registry.projects[cwd] = {
    cwd,
    addedAt: prev?.addedAt ?? new Date().toISOString(),
    lastAccessed: new Date().toISOString(),
    ...(name ? { name } : {}),
    hidden: prev?.hidden ?? false,
  };
  writeRegistry(registry);
}

export function removeProject(cwdInput: string): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  const prev = registry.projects[cwd];
  registry.projects[cwd] = {
    cwd,
    addedAt: prev?.addedAt ?? new Date().toISOString(),
    lastAccessed: new Date().toISOString(),
    ...(prev?.name ? { name: prev.name } : {}),
    hidden: true,
  };
  writeRegistry(registry);
}

export function touchProject(cwdInput: string): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) return;
  const registry = readRegistry();
  const prev = registry.projects[cwd];
  registry.projects[cwd] = {
    cwd,
    addedAt: prev?.addedAt ?? new Date().toISOString(),
    lastAccessed: new Date().toISOString(),
    ...(prev?.name ? { name: prev.name } : {}),
    hidden: false,
  };
  writeRegistry(registry);
}
