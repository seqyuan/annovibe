import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "path";

/**
 * Installed-skill metadata from the `skills` CLI lock files.
 *
 * The CLI keeps two locks:
 *  - global: `$XDG_STATE_HOME/skills/.skill-lock.json` (or `~/.agents/.skill-lock.json`)
 *  - project: `<cwd>/skills-lock.json`
 *
 * Lock files are optional and may be malformed. Reading them must never break
 * the skills list, so every failure degrades to "no install info".
 */

export type SkillInstallScope = "global" | "project";

export interface SkillInstallInfo {
  /** `<source>@<skill name>`, matching the skills.sh search result format. */
  package: string;
  scope: SkillInstallScope;
  source: string;
  sourceType?: string;
  skillsShUrl?: string;
  skillPath?: string;
  ref?: string;
  versionHash?: string;
  canCheckForUpdates: boolean;
}

export interface SkillLike {
  name: string;
  filePath: string;
}

export type AnnotatedSkill<T extends SkillLike> = T & { install?: SkillInstallInfo };

interface SkillLockEntry {
  source?: unknown;
  sourceType?: unknown;
  skillPath?: unknown;
  ref?: unknown;
  skillFolderHash?: unknown;
  computedHash?: unknown;
}

interface SkillLockFile {
  version?: unknown;
  skills?: unknown;
}

export interface GlobalLockPathOptions {
  homeDir?: string;
  xdgStateHome?: string;
}

export interface AnnotateSkillOptions {
  cwd: string;
  agentDir: string;
  homeDir?: string;
  /** Override for tests. Defaults to the CLI global lock location. */
  globalLockPath?: string;
  /** Override for tests. Defaults to `skills-lock.json`, then `.agents/.skill-lock.json`. */
  projectLockPath?: string;
}

export function getGlobalSkillsLockPath({
  homeDir = homedir(),
  xdgStateHome = process.env.XDG_STATE_HOME,
}: GlobalLockPathOptions = {}): string {
  return xdgStateHome
    ? join(xdgStateHome, "skills", ".skill-lock.json")
    : join(homeDir, ".agents", ".skill-lock.json");
}

/**
 * Project lock locations, in precedence order.
 *
 * The CLI writes `skills-lock.json` at the project root. Older/alternative
 * layouts (and several agent installers) use `.agents/.skill-lock.json`, so we
 * read it as a fallback.
 */
export function getProjectSkillsLockPaths(cwd: string): string[] {
  return [
    join(cwd, "skills-lock.json"),
    join(cwd, ".agents", ".skill-lock.json"),
  ];
}

function readSkillLock(path: string): Record<string, SkillLockEntry> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as SkillLockFile;
    if (!parsed || typeof parsed !== "object") return {};
    if (typeof parsed.version === "number" && parsed.version < 1) return {};
    return parsed.skills && typeof parsed.skills === "object"
      ? (parsed.skills as Record<string, SkillLockEntry>)
      : {};
  } catch {
    return {};
  }
}

function readMergedSkillLocks(paths: string[]): Record<string, SkillLockEntry> {
  // Later files win only for keys they actually define.
  const merged: Record<string, SkillLockEntry> = {};
  for (let i = paths.length - 1; i >= 0; i -= 1) {
    Object.assign(merged, readSkillLock(paths[i]));
  }
  return merged;
}

function isWithin(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function findLockEntry(
  entries: Record<string, SkillLockEntry>,
  skillName: string,
): SkillLockEntry | undefined {
  if (entries[skillName]) return entries[skillName];
  const normalized = skillName.toLowerCase();
  const key = Object.keys(entries).find((name) => name.toLowerCase() === normalized);
  return key ? entries[key] : undefined;
}

function normalizeSource(source: string, sourceType?: string): string {
  if (sourceType === "npm") return source.trim();
  return source
    .trim()
    .replace(/^git\+/, "")
    .replace(/^https?:\/\/github\.com\//, "")
    .replace(/^git@github\.com:/, "")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
}

function isGitHubRepo(source: string): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(source);
}

function buildSkillsShUrl(source: string, skillName: string): string | undefined {
  if (!source || source.includes("://") || source.startsWith("git@")) return undefined;
  const path = source
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  if (!path) return undefined;
  return `https://skills.sh/${path}/${encodeURIComponent(skillName)}`;
}

function getInstallInfo(
  entries: Record<string, SkillLockEntry>,
  skillName: string,
  scope: SkillInstallScope,
): SkillInstallInfo | undefined {
  const entry = findLockEntry(entries, skillName);
  if (!entry || typeof entry.source !== "string" || !entry.source.trim()) return undefined;

  const sourceType = typeof entry.sourceType === "string" ? entry.sourceType : undefined;
  const source = normalizeSource(entry.source, sourceType);
  if (!source) return undefined;

  const skillPath = typeof entry.skillPath === "string" && entry.skillPath ? entry.skillPath : undefined;
  const ref = typeof entry.ref === "string" && entry.ref ? entry.ref : undefined;
  // Global installs use the git tree hash of the skill folder; project installs
  // use a content hash (`computedHash`) because they are compared against the
  // skills.sh snapshot endpoint.
  const rawHash = scope === "global" ? entry.skillFolderHash : entry.computedHash;
  const versionHash = typeof rawHash === "string" && rawHash ? rawHash : undefined;
  const github = sourceType !== "npm" && sourceType !== "local" && isGitHubRepo(source);
  // Global checks need the repo-relative folder; project checks resolve the
  // skill by name through skills.sh.
  const canCheckForUpdates = Boolean(github && versionHash && (scope === "project" || skillPath));

  return {
    package: `${source}@${skillName}`,
    scope,
    source,
    ...(sourceType ? { sourceType } : {}),
    ...(sourceType === "local"
      ? {}
      : { skillsShUrl: buildSkillsShUrl(source, skillName) }),
    ...(skillPath ? { skillPath } : {}),
    ...(ref ? { ref } : {}),
    ...(versionHash ? { versionHash } : {}),
    canCheckForUpdates,
  };
}

function ancestorAgentsSkillRoots(cwd: string, homeSkillsRoot: string): string[] {
  const roots: string[] = [];
  let dir = resolve(cwd);
  while (true) {
    const candidate = join(dir, ".agents", "skills");
    if (resolve(candidate) !== resolve(homeSkillsRoot)) roots.push(candidate);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return roots;
}

function detectScope(
  filePath: string,
  { cwd, agentDir, homeDir }: { cwd: string; agentDir: string; homeDir: string },
): SkillInstallScope | undefined {
  const homeSkillsRoot = join(homeDir, ".agents", "skills");
  const globalRoots = [join(agentDir, "skills"), homeSkillsRoot];
  if (globalRoots.some((root) => isWithin(filePath, root))) return "global";

  const projectRoots = [
    join(cwd, ".pi", "skills"),
    ...ancestorAgentsSkillRoots(cwd, homeSkillsRoot),
  ];
  if (projectRoots.some((root) => isWithin(filePath, root))) return "project";

  return undefined;
}

/**
 * Attach lock metadata to loaded skills. Skills without a matching lock entry
 * (manually created, package-provided, out of scope) are returned unchanged.
 */
export function annotateSkillsWithInstallInfo<T extends SkillLike>(
  skills: T[],
  {
    cwd,
    agentDir,
    homeDir = homedir(),
    globalLockPath = getGlobalSkillsLockPath({ homeDir }),
    projectLockPath,
  }: AnnotateSkillOptions,
): AnnotatedSkill<T>[] {
  const globalEntries = readSkillLock(globalLockPath);
  const projectEntries = readMergedSkillLocks(
    projectLockPath ? [projectLockPath] : getProjectSkillsLockPaths(cwd),
  );

  return skills.map((skill) => {
    if (!skill.filePath || !existsSync(skill.filePath)) return skill;

    const scope = detectScope(skill.filePath, { cwd, agentDir, homeDir });
    if (!scope) return skill;

    const install = getInstallInfo(
      scope === "global" ? globalEntries : projectEntries,
      skill.name,
      scope,
    );
    return install ? { ...skill, install } : skill;
  });
}
