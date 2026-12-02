import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import { readdirSync, statSync } from "fs";
import { join, relative } from "path";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
} from "@/lib/file-access";
import { isPathWithinRoots, normalizeSlashes } from "@/lib/path-security";
import { resolveAgentDir } from "@/lib/auth-config";
import { filterFileEntries, type FileIndexEntry } from "@/lib/file-fuzzy";
import { apiErrorResponse } from "@/lib/api-error";

const execFileAsync = promisify(execFile);

// Same skip lists as /api/files — only used by the non-git walk fallback.
const IGNORED_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);
const IGNORED_SUFFIXES = [".pyc"];

/** Cap returned when no query is provided (used as the client-side index). */
const MAX_CLIENT_FILES = 5000;
/** Hard cap on the in-memory listing. */
const GIT_HARD_CAP = 100_000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
const MAX_QUERY_LENGTH = 500;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

interface FileListing {
  files: FileIndexEntry[];
  hardTruncated: boolean;
}

interface CacheEntry {
  listing: FileListing;
  expiresAt: number;
}

declare global {
  var __annovibeFileIndexCache: Map<string, CacheEntry> | undefined;
}

function getCache(): Map<string, CacheEntry> {
  if (!globalThis.__annovibeFileIndexCache) globalThis.__annovibeFileIndexCache = new Map();
  return globalThis.__annovibeFileIndexCache;
}

function toPosix(value: string): string {
  return value.split("\\").join("/");
}

function shouldIgnore(name: string): boolean {
  return IGNORED_NAMES.has(name) || IGNORED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * The composer's `@` index is built by walking (or `git ls-files`) the project
 * cwd, and `$HOME` is a legal project. Without this filter the menu would offer
 * `~/.pi/agent/sessions/...` and `auth.json` for a root whose every child path
 * `/api/files` denies — names only, but a boundary that lists what it refuses is
 * a boundary people stop believing.
 *
 * Lexical on purpose: this is a listing, not an authorization. A symlink inside
 * the project still lists under its own name, and clicking it stays denied by
 * the realpath check in `/api/files`.
 */
function agentDirLexicalRoot(): string | null {
  try {
    return normalizeSlashes(resolveAgentDir());
  } catch {
    return null;
  }
}

function isUnderAgentDir(cwd: string, relPath: string, agentRoot: string | null): boolean {
  if (!agentRoot) return false;
  return isPathWithinRoots(normalizeSlashes(join(cwd, relPath)), [agentRoot]);
}

async function listGitFiles(cwd: string, agentRoot: string | null): Promise<FileIndexEntry[] | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 5000 },
    );
    const files: FileIndexEntry[] = [];
    for (const raw of stdout.split("\0")) {
      if (!raw) continue;
      const path = toPosix(raw);
      if (shouldIgnore(path.split("/").pop() ?? path)) continue;
      if (isUnderAgentDir(cwd, path, agentRoot)) continue;
      files.push({ path, isDir: false });
      if (files.length >= GIT_HARD_CAP) break;
    }
    return files;
  } catch {
    return null;
  }
}

function listWalkFiles(cwd: string, agentRoot: string | null): FileIndexEntry[] {
  const files: FileIndexEntry[] = [];
  let truncated = false;

  const walk = (dir: string, depth: number) => {
    if (truncated || depth > MAX_WALK_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (shouldIgnore(name)) continue;
      const full = join(dir, name);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      const rel = toPosix(relative(cwd, full));
      if (isUnderAgentDir(cwd, rel, agentRoot)) continue;
      if (isDir) {
        if (depth < MAX_WALK_DEPTH) walk(full, depth + 1);
      } else {
        files.push({ path: rel, isDir: false });
      }
      if (files.length >= WALK_HARD_CAP) {
        truncated = true;
        return;
      }
    }
  };

  walk(cwd, 0);
  return files;
}

async function loadListing(cwd: string): Promise<FileListing> {
  const cached = getCache().get(cwd);
  if (cached && cached.expiresAt > Date.now()) return cached.listing;

  const agentRoot = agentDirLexicalRoot();
  const gitFiles = await listGitFiles(cwd, agentRoot);
  const files = gitFiles ?? listWalkFiles(cwd, agentRoot);
  const hardTruncated = files.length >= (gitFiles ? GIT_HARD_CAP : WALK_HARD_CAP);
  files.sort((a, b) => a.path.localeCompare(b.path));

  const listing = { files, hardTruncated };
  const cache = getCache();
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cwd, { listing, expiresAt: Date.now() + CACHE_TTL_MS });
  return listing;
}

// GET /api/file-index?cwd=/abs/path&q=fragment
export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd")?.trim() ?? "";
  const query = (request.nextUrl.searchParams.get("q") ?? "").slice(0, MAX_QUERY_LENGTH);
  if (!cwd) {
    return NextResponse.json({ error: "cwd is required" }, { status: 400 });
  }

  try {
    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const { files, hardTruncated } = await loadListing(cwd);
    if (query) {
      return NextResponse.json({
        cwd,
        files: filterFileEntries(files, query, 50),
        truncated: hardTruncated,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({
      cwd,
      files: files.slice(0, MAX_CLIENT_FILES),
      truncated: hardTruncated || files.length > MAX_CLIENT_FILES,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/file-index" });
  }
}
