import { execFile } from "child_process";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import type { SkillInstallInfo } from "./skill-lock";

/**
 * Skills update checking.
 *
 * This module is deliberately network-optional: the API route chooses when to
 * call it, and every network dependency can be injected so unit tests never
 * touch the network.
 *
 * Version comparison differs per scope because the `skills` CLI stores
 * different hashes:
 *  - global: `skillFolderHash` = git tree hash of the skill folder
 *  - project: `computedHash` = sha256 of the folder contents
 * Global installs therefore compare against the GitHub tree API; project
 * installs compare against the skills.sh snapshot endpoint.
 */

const CHECK_TIMEOUT_MS = 15_000;
const GIT_CHECK_TIMEOUT_MS = 30_000;
const DEFAULT_SKILLS_API_BASE = process.env.SKILLS_API_URL || "https://skills.sh";
const execFileAsync = promisify(execFile);

export type SkillUpdateState = "up-to-date" | "update-available" | "unknown" | "error";

export interface SkillUpdateResult {
  package: string;
  scope: SkillInstallInfo["scope"];
  state: SkillUpdateState;
  currentVersion?: string;
  latestVersion?: string;
  message?: string;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export type GitTreeResolver = (install: SkillInstallInfo) => Promise<string>;

export interface CheckSkillOptions {
  fetcher?: Fetcher;
  skillsApiBase?: string;
  githubToken?: string;
  resolveGitTreeHash?: GitTreeResolver;
}

interface GitHubTreeEntry {
  path?: unknown;
  type?: unknown;
  sha?: unknown;
}

interface GitHubTreeResponse {
  sha?: unknown;
  tree?: unknown;
}

interface SnapshotResponse {
  hash?: unknown;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

export function skillUpdateKey(
  install: Pick<SkillInstallInfo, "scope" | "package">,
): string {
  return `${install.scope}\0${install.package}`;
}

export function skillNameFromPackage(pkg: string): string {
  const at = pkg.lastIndexOf("@");
  return at >= 0 ? pkg.slice(at + 1) : pkg;
}

/**
 * Convert a repo-relative `skillPath` (`skills/foo/SKILL.md`) into the folder
 * argument accepted by `skills add` (`skills/foo`).
 */
export function skillFolder(skillPath: string): string {
  let folder = skillPath.replace(/\\/g, "/");
  if (folder.toLowerCase().endsWith("/skill.md")) folder = folder.slice(0, -9);
  else if (folder.toLowerCase().endsWith("skill.md")) folder = folder.slice(0, -8);
  return folder.replace(/^\/+|\/+$/g, "");
}

/** Args for `npx` (without the leading `npx`). Never shell-joined. */
export function buildSkillUpdateArgs(install: SkillInstallInfo): string[] {
  const folder = skillFolder(install.skillPath ?? "");
  const source = folder ? `${install.source}/${folder}` : install.source;
  const ref = install.ref ? `#${encodeURIComponent(install.ref)}` : "";
  const args = [
    "--yes",
    "skills",
    "add",
    `${source}${ref}`,
    "--skill",
    skillNameFromPackage(install.package),
    "-y",
    "--agent",
    "pi",
  ];
  if (install.scope === "global") args.push("-g");
  return args;
}

export function compareVersionHash(
  current: string | undefined,
  latest: string | undefined,
): SkillUpdateState {
  const a = current?.trim().toLowerCase();
  const b = latest?.trim().toLowerCase();
  if (!a || !b) return "unknown";
  return a === b ? "up-to-date" : "update-available";
}

function result(
  install: SkillInstallInfo,
  state: SkillUpdateState,
  latestVersion?: string,
  message?: string,
): SkillUpdateResult {
  return {
    package: install.package,
    scope: install.scope,
    state,
    ...(install.versionHash ? { currentVersion: install.versionHash } : {}),
    ...(latestVersion ? { latestVersion } : {}),
    ...(message ? { message } : {}),
  };
}

async function fetchJson(
  url: string,
  fetcher: Fetcher,
  headers?: HeadersInit,
): Promise<unknown> {
  const response = await fetcher(url, {
    cache: "no-store",
    ...(headers ? { headers } : {}),
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

/**
 * Fallback used when the GitHub API answers 401/403/429 (rate limit).
 * Fetches just the tree object for the skill folder.
 */
export async function resolveGitTreeHash(install: SkillInstallInfo): Promise<string> {
  if (!install.skillPath) throw new Error("Missing skillPath");
  const repository = `https://github.com/${install.source}.git`;
  const ref = install.ref || "HEAD";
  const folder = skillFolder(install.skillPath);
  const gitDir = await mkdtemp(join(tmpdir(), "annovibe-skill-check-"));

  try {
    await execFileAsync("git", ["init", "--bare", gitDir], { timeout: GIT_CHECK_TIMEOUT_MS });
    await execFileAsync(
      "git",
      [
        `--git-dir=${gitDir}`,
        "fetch",
        "--depth=1",
        "--filter=blob:none",
        "--no-tags",
        repository,
        ref,
      ],
      { timeout: GIT_CHECK_TIMEOUT_MS },
    );
    const revision = folder ? `FETCH_HEAD:${folder}` : "FETCH_HEAD^{tree}";
    const { stdout } = await execFileAsync(
      "git",
      [`--git-dir=${gitDir}`, "rev-parse", revision],
      { timeout: GIT_CHECK_TIMEOUT_MS },
    );
    const hash = stdout.trim();
    if (!/^[0-9a-f]{40}$/i.test(hash)) throw new Error("Invalid Git tree hash");
    return hash;
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

async function checkGlobalSkill(
  install: SkillInstallInfo,
  options: Required<Pick<CheckSkillOptions, "fetcher" | "resolveGitTreeHash">> & CheckSkillOptions,
): Promise<SkillUpdateResult> {
  const ref = install.ref || "HEAD";
  const url = `https://api.github.com/repos/${install.source}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "annovibe",
  };
  if (options.githubToken) headers.Authorization = `Bearer ${options.githubToken}`;

  const folder = skillFolder(install.skillPath ?? "");
  let latestVersion: string | undefined;

  try {
    const raw = (await fetchJson(url, options.fetcher, headers)) as GitHubTreeResponse;
    latestVersion = typeof raw.sha === "string" && !folder ? raw.sha : undefined;
    if (folder && Array.isArray(raw.tree)) {
      const entry = (raw.tree as GitHubTreeEntry[]).find(
        (item) => item.type === "tree" && item.path === folder,
      );
      if (entry && typeof entry.sha === "string") latestVersion = entry.sha;
    }
  } catch (error) {
    if (!(error instanceof HttpError) || ![401, 403, 429].includes(error.status)) throw error;
    latestVersion = await options.resolveGitTreeHash(install);
  }

  if (!latestVersion) {
    return result(install, "unknown", undefined, "Remote skill path was not found.");
  }
  return result(install, compareVersionHash(install.versionHash, latestVersion), latestVersion);
}

async function checkProjectSkill(
  install: SkillInstallInfo,
  options: Required<Pick<CheckSkillOptions, "fetcher" | "skillsApiBase">> & CheckSkillOptions,
): Promise<SkillUpdateResult> {
  const [owner, repo] = install.source.split("/");
  if (!owner || !repo) {
    return result(install, "unknown", undefined, "Source is not a GitHub repository.");
  }
  const name = skillNameFromPackage(install.package);
  const url = `${options.skillsApiBase}/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(name)}`;
  const raw = (await fetchJson(url, options.fetcher)) as SnapshotResponse;
  const latestVersion = typeof raw.hash === "string" ? raw.hash : undefined;
  if (!latestVersion) {
    return result(install, "unknown", undefined, "skills.sh did not return a version hash.");
  }
  return result(install, compareVersionHash(install.versionHash, latestVersion), latestVersion);
}

export async function checkSkillUpdate(
  install: SkillInstallInfo,
  options: CheckSkillOptions = {},
): Promise<SkillUpdateResult> {
  if (!install.canCheckForUpdates || !install.versionHash) {
    return result(install, "unknown", undefined, "This lock entry cannot be checked automatically.");
  }

  const resolvedOptions = {
    ...options,
    fetcher: options.fetcher ?? fetch,
    skillsApiBase: options.skillsApiBase ?? DEFAULT_SKILLS_API_BASE,
    resolveGitTreeHash: options.resolveGitTreeHash ?? resolveGitTreeHash,
  };

  try {
    return install.scope === "global"
      ? await checkGlobalSkill(install, resolvedOptions)
      : await checkProjectSkill(install, resolvedOptions);
  } catch (error) {
    return result(
      install,
      "error",
      undefined,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Check several installs. Failures are isolated per skill and identical
 * GitHub URLs are fetched once (several skills commonly share a repository).
 */
export async function checkSkillUpdates(
  installs: SkillInstallInfo[],
  options: CheckSkillOptions = {},
): Promise<SkillUpdateResult[]> {
  const fetcher = options.fetcher ?? fetch;
  const requests = new Map<string, Promise<Response>>();
  const cachedFetcher: Fetcher = async (input, init) => {
    let request = requests.get(input);
    if (!request) {
      request = fetcher(input, init);
      requests.set(input, request);
    }
    return (await request).clone();
  };

  return Promise.all(
    installs.map((install) =>
      checkSkillUpdate(install, { ...options, fetcher: cachedFetcher }),
    ),
  );
}
