import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { dirname, basename, join } from "path";
import { getAgentDir, listAllSessions } from "./session-reader";
import type { ProjectInfo, SessionInfo } from "./types";

interface ProjectRecord {
  cwd: string;
  name?: string;
  hidden?: boolean;
  pinned?: boolean;
  sortOrder?: number;
  addedAt?: string;
  lastAccessed?: string;
}

interface ProjectRegistry {
  version: 2;
  manualOrder?: boolean;
  projects: Record<string, ProjectRecord>;
}

const projectNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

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
        ...(typeof record.pinned === "boolean" ? { pinned: record.pinned } : {}),
        ...(typeof record.sortOrder === "number" && Number.isFinite(record.sortOrder) ? { sortOrder: record.sortOrder } : {}),
        ...(typeof record.addedAt === "string" ? { addedAt: record.addedAt } : {}),
        ...(typeof record.lastAccessed === "string" ? { lastAccessed: record.lastAccessed } : {}),
      };
    }
    return { version: 2, manualOrder: raw.manualOrder === true, projects };
  } catch {
    return { version: 2, manualOrder: false, projects: {} };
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

function compareProjectDisplay(a: { displayName: string; cwd: string }, b: { displayName: string; cwd: string }): number {
  const nameCompare = projectNameCollator.compare(a.displayName, b.displayName);
  if (nameCompare !== 0) return nameCompare;
  return a.cwd.localeCompare(b.cwd);
}

function compareProjectRecords(
  a: ProjectRecord,
  b: ProjectRecord,
  manualOrder: boolean,
): number {
  const aPinned = a.pinned === true;
  const bPinned = b.pinned === true;
  if (aPinned !== bPinned) return aPinned ? -1 : 1;

  if (manualOrder) {
    const aOrder = typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder) ? a.sortOrder : null;
    const bOrder = typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder) ? b.sortOrder : null;
    if (aOrder !== null && bOrder !== null && aOrder !== bOrder) return aOrder - bOrder;
    if (aOrder !== null) return -1;
    if (bOrder !== null) return 1;
  }

  return compareProjectDisplay(
    { displayName: a.name?.trim() || fallbackProjectName(a.cwd), cwd: a.cwd },
    { displayName: b.name?.trim() || fallbackProjectName(b.cwd), cwd: b.cwd },
  );
}

function nextSortOrder(registry: ProjectRegistry): number {
  let maxOrder = -1;
  for (const record of Object.values(registry.projects)) {
    if (typeof record.sortOrder === "number" && Number.isFinite(record.sortOrder)) {
      maxOrder = Math.max(maxOrder, record.sortOrder);
    }
  }
  return maxOrder + 1;
}

function ensureProjectRecord(registry: ProjectRegistry, cwdInput: string): ProjectRecord {
  const cwd = normalizeCwd(cwdInput);
  const now = new Date().toISOString();
  const prev = registry.projects[cwd];
  const next: ProjectRecord = {
    cwd,
    addedAt: prev?.addedAt ?? now,
    lastAccessed: prev?.lastAccessed ?? now,
    ...(prev?.name ? { name: prev.name } : {}),
    ...(typeof prev?.hidden === "boolean" ? { hidden: prev.hidden } : {}),
    ...(typeof prev?.pinned === "boolean" ? { pinned: prev.pinned } : {}),
    ...(typeof prev?.sortOrder === "number" && Number.isFinite(prev.sortOrder) ? { sortOrder: prev.sortOrder } : {}),
  };
  registry.projects[cwd] = next;
  return next;
}

function reindexVisibleProjects(registry: ProjectRegistry, orderedCwds: string[]): void {
  registry.manualOrder = true;
  const seen = new Set<string>();
  let index = 0;

  for (const rawCwd of orderedCwds) {
    const cwd = normalizeCwd(rawCwd);
    if (!cwd || seen.has(cwd)) continue;
    const record = ensureProjectRecord(registry, cwd);
    record.hidden = false;
    record.sortOrder = index++;
    seen.add(cwd);
  }

  const rest = Object.values(registry.projects)
    .filter((record) => !record.hidden && !seen.has(record.cwd))
    .sort((a, b) => compareProjectRecords(a, b, true));

  for (const record of rest) {
    record.sortOrder = index++;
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

export async function listProjects(options: { includeHidden?: boolean; includeSessions?: boolean } = {}): Promise<ProjectInfo[]> {
  const includeSessions = options.includeSessions !== false;
  const [sessions, registry] = await Promise.all([
    includeSessions ? listAllSessions() : Promise.resolve([] as SessionInfo[]),
    Promise.resolve(readRegistry()),
  ]);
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
      pinned: record?.pinned ?? false,
      sortOrder: typeof record?.sortOrder === "number" && Number.isFinite(record.sortOrder) ? record.sortOrder : null,
      exists: existsSync(cwd) ? projectExists(cwd) : false,
      source,
    });
  }

  projects.sort((a, b) => {
    const aPinned = a.pinned === true;
    const bPinned = b.pinned === true;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;

    if (registry.manualOrder) {
      const aOrder = typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder) ? a.sortOrder : null;
      const bOrder = typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder) ? b.sortOrder : null;
      if (aOrder !== null && bOrder !== null && aOrder !== bOrder) return aOrder - bOrder;
      if (aOrder !== null) return -1;
      if (bOrder !== null) return 1;
    }

    return compareProjectDisplay(a, b);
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
    ...(prev?.pinned === true ? { pinned: true } : {}),
    ...(typeof prev?.sortOrder === "number" && Number.isFinite(prev.sortOrder) ? { sortOrder: prev.sortOrder } : {}),
    hidden: fields.hidden ?? false,
  };
  if (registry.manualOrder && next.sortOrder === undefined && !next.hidden) {
    next.sortOrder = nextSortOrder(registry);
  }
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
    pinned: next.pinned ?? false,
    sortOrder: typeof next.sortOrder === "number" && Number.isFinite(next.sortOrder) ? next.sortOrder : null,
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
    ...(prev?.pinned === true ? { pinned: true } : {}),
    ...(typeof prev?.sortOrder === "number" && Number.isFinite(prev.sortOrder) ? { sortOrder: prev.sortOrder } : {}),
    hidden: prev?.hidden ?? false,
  };
  writeRegistry(registry);
}

export function removeProject(cwdInput: string): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  delete registry.projects[cwd];
  writeRegistry(registry);
}

export function setProjectHidden(cwdInput: string, hidden: boolean): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  const record = ensureProjectRecord(registry, cwd);
  record.lastAccessed = new Date().toISOString();
  record.hidden = hidden;

  if (registry.manualOrder) {
    const ordered = Object.values(registry.projects)
      .filter((project) => !project.hidden && project.cwd !== cwd)
      .sort((a, b) => compareProjectRecords(a, b, true))
      .map((project) => project.cwd);

    if (!hidden) {
      ordered.push(cwd);
    }

    reindexVisibleProjects(registry, ordered);
  }

  writeRegistry(registry);
}

export function touchProject(cwdInput: string): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) return;
  const registry = readRegistry();
  const prev = registry.projects[cwd];
  const next: ProjectRecord = {
    cwd,
    addedAt: prev?.addedAt ?? new Date().toISOString(),
    lastAccessed: new Date().toISOString(),
    ...(prev?.name ? { name: prev.name } : {}),
    ...(prev?.pinned === true ? { pinned: true } : {}),
    ...(typeof prev?.sortOrder === "number" && Number.isFinite(prev.sortOrder) ? { sortOrder: prev.sortOrder } : {}),
    hidden: false,
  };
  if (registry.manualOrder && next.sortOrder === undefined) {
    next.sortOrder = nextSortOrder(registry);
  }
  registry.projects[cwd] = next;
  writeRegistry(registry);
}

export function setProjectPinned(cwdInput: string, pinned: boolean): void {
  const cwd = normalizeCwd(cwdInput);
  if (!cwd) throw new Error("cwd is required");
  const registry = readRegistry();
  const record = ensureProjectRecord(registry, cwd);
  record.hidden = false;
  record.lastAccessed = new Date().toISOString();
  record.pinned = pinned;

  if (registry.manualOrder) {
    const ordered = Object.values(registry.projects)
      .filter((project) => !project.hidden)
      .sort((a, b) => compareProjectRecords(a, b, true))
      .map((project) => project.cwd)
      .filter((projectCwd) => projectCwd !== cwd);

    if (pinned) {
      const firstUnpinnedIndex = ordered.findIndex((projectCwd) => registry.projects[projectCwd]?.pinned !== true);
      const insertIndex = firstUnpinnedIndex === -1 ? ordered.length : firstUnpinnedIndex;
      ordered.splice(insertIndex, 0, cwd);
    } else {
      const firstUnpinnedIndex = ordered.findIndex((projectCwd) => registry.projects[projectCwd]?.pinned !== true);
      const insertIndex = firstUnpinnedIndex === -1 ? ordered.length : firstUnpinnedIndex;
      ordered.splice(insertIndex, 0, cwd);
    }

    reindexVisibleProjects(registry, ordered);
  }

  writeRegistry(registry);
}

export function reorderProjects(cwds: string[]): void {
  const registry = readRegistry();
  reindexVisibleProjects(registry, cwds);
  writeRegistry(registry);
}
