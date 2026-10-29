import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { canonicalizeCwd } from "./session-paths.ts";
import { stableStringify, sha256Hex } from "./file-identity.ts";

/**
 * Strict, dependency-light project registry reader shared by `lib/projects.ts`
 * (mutations) and `lib/session-index-watch.ts` (project manifest revision).
 * Kept free of any import from `session-reader.ts` / `projects.ts` to avoid a
 * dependency cycle.
 *
 * A structural digest covers `version`, `manualOrder` and the sorted
 * `cwd/name/hidden/pinned/sortOrder/addedAt` per project — explicitly NOT
 * `lastAccessed`, which is advisory recency and must not churn the revision.
 */

export interface ProjectRecord {
  cwd: string;
  name?: string;
  hidden?: boolean;
  pinned?: boolean;
  sortOrder?: number | null;
  addedAt?: string;
  lastAccessed?: string;
}

export interface ProjectRegistry {
  version: number;
  manualOrder: boolean;
  projects: Record<string, ProjectRecord>;
}

export function getProjectsPath(): string {
  return join(getAgentDir(), "annovibe-projects.json");
}

export type StrictRegistryResult =
  | { ok: true; registry: ProjectRegistry }
  | { ok: false; missing: true }
  | { ok: false; missing: false; error: string };

/** The canonical empty/missing sentinel used for project manifests. */
export function emptyRegistry(): ProjectRegistry {
  return { version: 2, manualOrder: false, projects: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strictly parse the on-disk registry. `missing:true` is a *stable* sentinel
 * (treated as an empty registry); `missing:false` with an `error` is an
 * unstable failure that must NOT be silently downgraded to an empty registry.
 */
export function readProjectRegistryStrict(): StrictRegistryResult {
  const path = getProjectsPath();
  if (!existsSync(path)) return { ok: false, missing: true };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { ok: false, missing: false, error: `Project registry is not valid JSON: ${errorMessage(error)}` };
  }

  try {
    return { ok: true, registry: parseProjectRegistry(raw) };
  } catch (error) {
    return { ok: false, missing: false, error: errorMessage(error) };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseProjectRegistry(raw: unknown): ProjectRegistry {
  if (!isRecord(raw)) throw new Error("Project registry root must be an object");
  const rawVersion = raw.version;
  if (rawVersion !== undefined && typeof rawVersion !== "number") {
    throw new Error("Project registry `version` must be a number");
  }
  if (raw.manualOrder !== undefined && typeof raw.manualOrder !== "boolean") {
    throw new Error("Project registry `manualOrder` must be a boolean");
  }
  if (!isRecord(raw.projects)) {
    throw new Error("Project registry `projects` must be an object");
  }

  const projects: Record<string, ProjectRecord> = {};
  for (const [key, value] of Object.entries(raw.projects)) {
    if (!isRecord(value)) throw new Error(`Project record for "${key}" must be an object`);
    const cwdRaw = typeof value.cwd === "string" && value.cwd.trim() ? value.cwd : key;
    const cwd = canonicalizeCwd(cwdRaw);
    if (!cwd) throw new Error(`Project record for "${key}" has an empty cwd`);

    const record: ProjectRecord = { cwd };
    if (value.name !== undefined) {
      if (typeof value.name !== "string") throw new Error(`Project "${cwd}" name must be a string`);
      record.name = value.name;
    }
    if (value.hidden !== undefined) {
      if (typeof value.hidden !== "boolean") throw new Error(`Project "${cwd}" hidden must be a boolean`);
      record.hidden = value.hidden;
    }
    if (value.pinned !== undefined) {
      if (typeof value.pinned !== "boolean") throw new Error(`Project "${cwd}" pinned must be a boolean`);
      record.pinned = value.pinned;
    }
    if (value.sortOrder !== undefined && value.sortOrder !== null) {
      if (typeof value.sortOrder !== "number" || !Number.isFinite(value.sortOrder)) {
        throw new Error(`Project "${cwd}" sortOrder must be a finite number`);
      }
      record.sortOrder = value.sortOrder;
    }
    if (value.addedAt !== undefined) {
      if (typeof value.addedAt !== "string") throw new Error(`Project "${cwd}" addedAt must be a string`);
      record.addedAt = value.addedAt;
    }
    if (value.lastAccessed !== undefined) {
      if (typeof value.lastAccessed !== "string") throw new Error(`Project "${cwd}" lastAccessed must be a string`);
      record.lastAccessed = value.lastAccessed;
    }
    projects[cwd] = record;
  }

  return {
    version: typeof rawVersion === "number" ? rawVersion : 2,
    manualOrder: raw.manualOrder === true,
    projects,
  };
}

/**
 * The normalized structural view of a registry — the exact subset hashed into
 * the project revision. Deterministic (sorted by canonical cwd) and free of
 * `lastAccessed`.
 */
export function structuralRegistryView(registry: ProjectRegistry): unknown {
  const projects = Object.values(registry.projects)
    .map((record) => ({
      cwd: record.cwd,
      name: record.name ?? null,
      hidden: record.hidden ?? null,
      pinned: record.pinned ?? null,
      sortOrder: typeof record.sortOrder === "number" ? record.sortOrder : null,
      addedAt: record.addedAt ?? null,
    }))
    .sort((a, b) => (a.cwd < b.cwd ? -1 : a.cwd > b.cwd ? 1 : 0));

  return {
    version: registry.version,
    manualOrder: registry.manualOrder === true,
    projects,
  };
}

export function structuralRegistryDigest(registry: ProjectRegistry): string {
  return sha256Hex(stableStringify(structuralRegistryView(registry)));
}
