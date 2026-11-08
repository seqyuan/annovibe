/**
 * Subagent artifacts on disk: directory layout, run membership, meta reads and
 * child-session lookup.
 *
 * pi-subagents 0.84.0 writes three shapes under a session's own directory:
 *
 *   ~/.pi/agent/sessions/--<cwd>--/<ts>_<uuid>.jsonl                          parent session
 *   ~/.pi/agent/sessions/--<cwd>--/<parentBase>/<runGroupId>/run-<N>/session.jsonl   child session
 *   ~/.pi/agent/sessions/--<cwd>--/<parentBase>/forks/<runDir>/<ts>_<uuid>.jsonl     fork-context child
 *   ~/.pi/agent/sessions/--<cwd>--/subagent-artifacts/<runId>_<agent>_<idx>_meta.json  step artifacts
 *
 * Four things this module encodes, because each one is a bug waiting to happen:
 *
 * 1. **A directory name is not a session id.** The directory on disk is the
 *    *run group* id; the `session.jsonl` inside it carries a completely
 *    different `id` in its header. Child sessions are located by *enumerating
 *    directories*, never by mapping a header id back to a path.
 * 2. **Membership before access.** `listRunDirNames()` is the member set; a
 *    `runId` that is not in it is rejected before any other filesystem call, so
 *    a request cannot probe for existence with error messages.
 * 3. **Artifacts are shared flat.** `subagent-artifacts/` holds the metas of
 *    every session of that cwd, so `readArtifactMetas()` filters on
 *    `meta.parentSessionId`. The JSON is authoritative; the file name is only
 *    used for `childIndex`.
 * 4. **`exitCode !== 0` is not failure.** `-2` is the detached receipt
 *    ("detached, still running" as far as this layer knows), not an error.
 *
 * Kept free of SDK imports so `npm test` can load it with node's type stripping.
 */

import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isExistingPathWithinRoots } from "./path-security.ts";
import { realpathForSecurity } from "./realpath.ts";
import {
  parseSessionHeaderLine,
  readSessionHeaderLine,
  sameSessionPath,
} from "./session-reparent.ts";

/** Bound on run directories considered for one session. */
export const MAX_RUNS = 50;
/** Bound on `run-<N>` children inside one run directory. */
export const MAX_CHILDREN = 16;
/** Bound on meta files scanned for one session. */
export const MAX_META_FILES = 200;
/**
 * Default per-meta read cap (callers may raise it through `caps.maxBytes`).
 *
 * Measured, not guessed: every `*_meta.json` on a real machine is 1.6–12.4 KB —
 * `launchResolvedExtensions`, `acceptance` and `usage` make worker metas large,
 * and a 4 KB cap silently dropped 10 of 13 of them (the list then showed runs
 * with no agent, model or usage while the data was right there). 32 KB keeps a
 * hostile file bounded without discarding real ones; anything larger is refused
 * after a 4 KB prefix read.
 */
export const MAX_META_BYTES = 32 * 1024;
/**
 * Hard bound on how many meta files one call may *inspect*, matching or not.
 *
 * A cwd shares one artifacts directory between all of its sessions, so the owner
 * filter has to run per file; this keeps that walk finite even for a directory
 * with thousands of entries. Foreign files are rejected on a 4 KB prefix.
 */
export const MAX_META_SCAN = 1000;
/** Run ids are uuid-ish; this is also the path-injection guard (no `/`, no `.`). */
export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const ARTIFACTS_DIR_NAME = "subagent-artifacts";
const FORKS_DIR_NAME = "forks";
const RUN_DIR_PREFIX = "run-";
const CHILD_SESSION_FILE_NAME = "session.jsonl";
const META_SUFFIX = "_meta.json";
const OUTPUT_SUFFIX = "_output.md";
const MAX_META_PREFIX_BYTES = 4096;
/** Hard ceiling for a caller-raised `caps.maxBytes`; never read more than this. */
const MAX_META_BYTES_CEILING = 1024 * 1024;
const MAX_AGENT_CHARS = 64;
const MAX_MODEL_CHARS = 128;

/**
 * Directory names in the run root that are never run groups.
 *
 * `subagent-artifacts` is a directory too, so a plain `isDirectory()` filter
 * would hand it back to the caller as a run id that has no child session and no
 * meta. `forks` is the same class of mistake: `forks/<runDir>/` holds fork
 * children, not run groups.
 */
const NON_RUN_DIR_NAMES: ReadonlySet<string> = new Set([ARTIFACTS_DIR_NAME, FORKS_DIR_NAME]);

export interface SubagentUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  turns: number;
}

export type SubagentDiskStatus = "completed" | "failed" | "unknown";

export interface SubagentLayout {
  /** Absolute path of the parent session `.jsonl`. */
  sessionFile: string;
  /** `<dirname>/<basename without .jsonl>` — the run-group root. */
  runRoot: string;
  /** `<dirname>/subagent-artifacts` — shared by every session of that cwd, may not exist. */
  artifactsDir: string;
}

export interface SubagentMeta {
  runId: string;
  agent: string;
  /** `_<n>_meta.json`; `0` when the name carries no index. */
  childIndex: number;
  exitCode?: number;
  /** `exitCode === -2` (detached receipt) or an explicit `detached: true`. */
  detached: boolean;
  status: SubagentDiskStatus;
  usage?: SubagentUsage;
  model?: string;
  durationMs?: number;
  toolCount?: number;
  timestamp?: number;
  /** Size of the sibling `*_output.md`, when present. */
  outputBytes?: number;
}

/**
 * Derive the three paths from a parent session file.
 *
 * Throws only on a programmer error (a non-absolute path): every filesystem
 * helper below is allowed to answer "nothing here" but not to guess a base
 * directory from `process.cwd()`.
 */
export function resolveSubagentLayout(sessionFile: string): SubagentLayout {
  if (!isAbsolute(sessionFile)) {
    throw new Error(`resolveSubagentLayout: sessionFile must be absolute (${sessionFile})`);
  }
  const directory = dirname(sessionFile);
  const base = basename(sessionFile).replace(/\.jsonl$/i, "");
  return {
    sessionFile,
    runRoot: join(directory, base),
    artifactsDir: join(directory, ARTIFACTS_DIR_NAME),
  };
}

/**
 * The member set: run group directory names under `runRoot`.
 *
 * Sorting is deliberate — `MAX_RUNS` truncation of an unsorted `readdirSync`
 * result would depend on the filesystem's hash order, so the same session could
 * report a different set of runs on two consecutive calls.
 *
 * `Dirent.isDirectory()` is false for a symlink, so a linked run group never
 * enters the member set at all. That is the first of two layers; the second is
 * `locateChildSession`'s containment check on each family root.
 */
export function listRunDirNames(runRoot: string): { names: string[]; truncated: number } {
  if (!isAbsolute(runRoot)) {
    throw new Error(`listRunDirNames: runRoot must be absolute (${runRoot})`);
  }

  let entries;
  try {
    entries = readdirSync(runRoot, { withFileTypes: true });
  } catch {
    // Missing / unreadable run root is "no runs", not an error the caller must handle.
    return { names: [], truncated: 0 };
  }

  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (NON_RUN_DIR_NAMES.has(entry.name)) continue;
    names.push(entry.name);
  }
  names.sort();

  if (names.length <= MAX_RUNS) return { names, truncated: 0 };
  return { names: names.slice(0, MAX_RUNS), truncated: names.length - MAX_RUNS };
}

/**
 * Read the `*_meta.json` files that belong to `parentSessionId`.
 *
 * `parentSessionId` is the parent session's **uuid** (`header.id`), not its file
 * path — that is what the extension writes into `meta.parentSessionId`. Callers
 * holding only a path must resolve the id from the header first.
 *
 * Bounds: at most `caps.maxFiles` **matching** metas are returned, `caps.maxScan`
 * files are inspected, and each accepted file is read through `readSync` into an
 * exactly-sized buffer. A file larger than `caps.maxBytes` is never read in full —
 * a bounded 4 KB prefix is taken and the file is reported as an error, so a
 * 200 KB (or 200 MB) meta costs the same as a small one.
 *
 * `maxFiles` counts *this session's* metas, not the directory: `subagent-artifacts/`
 * is shared by every session of a cwd, and capping the directory before filtering
 * made a session lose all of its own metas once roughly fifty runs had accumulated
 * in it (measured: 253 files, 3 ours, ours sorted last → 0 returned, and the
 * `omitted` count named another session's files). Foreign files are recognised by
 * a 4 KB prefix read and skipped without being parsed.
 *
 * Failures never throw: an unparseable / oversized / unreadable meta lands in
 * `errors` (basename only, never an absolute path) and the remaining metas are
 * still returned.
 */
export function readArtifactMetas(
  artifactsDir: string,
  parentSessionId: string,
  caps: { maxFiles?: number; maxBytes?: number; maxScan?: number } = {},
): {
  metas: SubagentMeta[];
  errors: string[];
  /** Metas of this session the accept cap kept out. */
  truncatedFiles: number;
  /** Files inspected. */
  scanned: number;
  /** Files never inspected because `maxScan` was reached. */
  scanCapped: number;
} {
  if (!isAbsolute(artifactsDir)) {
    throw new Error(`readArtifactMetas: artifactsDir must be absolute (${artifactsDir})`);
  }

  const maxFiles = clampCap(caps.maxFiles, MAX_META_FILES, MAX_META_FILES);
  const maxBytes = clampCap(caps.maxBytes, MAX_META_BYTES, MAX_META_BYTES_CEILING);
  const maxScan = clampCap(caps.maxScan, MAX_META_SCAN, MAX_META_SCAN);

  const metas: SubagentMeta[] = [];
  const errors: string[] = [];

  let entries: Dirent[];
  try {
    entries = readdirSync(artifactsDir, { withFileTypes: true });
  } catch {
    return { metas, errors, truncatedFiles: 0, scanned: 0, scanCapped: 0 };
  }

  // `Dirent` comes from the directory listing, so a symlink named `*_meta.json`
  // is not `isFile()` here and can never be followed out of the artifacts dir.
  const fileNames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(META_SUFFIX))
    .map((entry) => entry.name)
    .sort();

  // `truncatedFiles` counts metas **of this session** that the cap kept out, and
  // is reported twice on purpose: the number is what callers compute from (a
  // count behind a string format is a count that breaks when the string changes),
  // the message is what a human reads in a log.
  let truncatedFiles = 0;
  let scanCapped = 0;
  let scanned = 0;

  for (const fileName of fileNames) {
    if (scanned >= maxScan) {
      // Reported in the return value as well as in `errors`: a caller that only
      // reads `metas` must be able to tell "there are no more" from "we stopped
      // looking". `MAX_META_SCAN` is reachable — one cwd shares this directory.
      scanCapped = fileNames.length - scanned;
      errors.push(`meta-scan-capped:${scanCapped}`);
      break;
    }
    scanned += 1;

    const metaPath = join(artifactsDir, fileName);
    // One bounded read decides as much as it can: a 4 KB prefix usually carries
    // `parentSessionId`, so another session's file costs 4 KB instead of a full
    // parse, and a file smaller than the prefix is already complete (measured:
    // reviewer metas are 1.6 KB — they used to be opened twice).
    //
    // A *positive* verdict is required to skip: the regex has no notion of depth,
    // so a nested object whose key happens to be `parentSessionId` can win the
    // prefix. Keeping every occurrence means "our id is somewhere in the prefix"
    // is enough to look at the file properly, instead of discarding one of our own
    // metas without a word.
    const firstRead = readBoundedMetaFile(metaPath, MAX_META_PREFIX_BYTES);
    if (!firstRead) {
      errors.push(`meta-unreadable:${fileName}`);
      continue;
    }
    const prefixText = firstRead.kind === "text" ? firstRead.text : firstRead.prefixText;
    const owners = parseMetaOwnerPrefixes(prefixText);
    if (owners.length > 0 && !owners.includes(parentSessionId)) continue;

    let read: BoundedMetaRead;
    if (firstRead.kind === "text" && firstRead.size <= maxBytes) {
      read = firstRead; // the whole file was in the prefix read
    } else {
      read = readBoundedMetaFile(metaPath, maxBytes) ?? { kind: "oversized", size: firstRead.size, prefixBytes: firstRead.size, prefixText: "" };
    }
    if (read.kind === "oversized") {
      errors.push(
        `meta-too-large:${fileName}:${read.size}>${maxBytes}:prefix${read.prefixBytes}`,
      );
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      errors.push(`meta-unparseable:${fileName}`);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`meta-unparseable:${fileName}`);
      continue;
    }
    const record = parsed as Record<string, unknown>;

    // Flat directory: metas of every session of this cwd live side by side. The
    // prefix read may have missed the field, so the parsed value still decides.
    if (record.parentSessionId !== parentSessionId) continue;

    if (metas.length >= maxFiles) {
      truncatedFiles += 1;
      continue;
    }

    const runId = boundedString(record.runId, MAX_AGENT_CHARS * 2);
    if (!runId || !RUN_ID_PATTERN.test(runId)) {
      errors.push(`meta-invalid-run-id:${fileName}`);
      continue;
    }

    const childIndex = parseChildIndex(fileName);
    if (childIndex >= MAX_CHILDREN) {
      errors.push(`meta-child-index-out-of-range:${fileName}`);
      continue;
    }

    const exitCode = finiteInt(record.exitCode);
    const meta: SubagentMeta = {
      runId,
      agent: boundedString(record.agent, MAX_AGENT_CHARS) ?? parseAgentFromFileName(fileName),
      childIndex,
      detached: exitCode === -2 || record.detached === true,
      status: statusFromExitCode(exitCode),
    };
    if (exitCode !== undefined) meta.exitCode = exitCode;

    const usage = readUsage(record.usage);
    if (usage) meta.usage = usage;

    const model = boundedString(record.model, MAX_MODEL_CHARS);
    if (model) meta.model = model;

    const durationMs = finiteNonNegative(record.durationMs);
    if (durationMs !== undefined) meta.durationMs = durationMs;

    const toolCount = finiteNonNegative(record.toolCount);
    if (toolCount !== undefined) meta.toolCount = toolCount;

    const timestamp = finiteNonNegative(record.timestamp);
    if (timestamp !== undefined) meta.timestamp = timestamp;

    const outputBytes = statFileBytes(join(artifactsDir, `${stripMetaSuffix(fileName)}${OUTPUT_SUFFIX}`));
    if (outputBytes !== undefined) meta.outputBytes = outputBytes;

    metas.push(meta);
  }

  if (truncatedFiles > 0) errors.push(`meta-scan-truncated:${truncatedFiles}`);
  return { metas, errors, truncatedFiles, scanned, scanCapped };
}

/**
 * Locate the child session of a run, if it exists on disk.
 *
 * Order is part of the contract:
 *
 * 1. membership — `runId` must be a directory name under `runRoot`, checked
 *    before *any* other filesystem call, so a bad `runId` cannot be used to
 *    probe for existence through error codes;
 * 2. candidate paths in a fixed priority (exact `run-<childIndex>`, then any
 *    `run-*`, then the `forks/<runId>/` layout) — all built server-side, no
 *    client fragment is ever joined into a path;
 * 3. per candidate: `isFile()` → `realpathForSecurity()` →
 *    `isExistingPathWithinRoots(real, [realpath(<runRoot>/<runId>)])` (the
 *    `forks` family authorizes against `<runRoot>/forks/<runId>` instead, since
 *    a fork child can never live inside the run group directory). Both family
 *    roots are themselves required to resolve inside `<runRoot>`, so a
 *    symlinked run directory cannot become its own authority;
 * 4. kinship: the header's `parentSession` must be the parent file we were
 *    asked about — a header id or a directory name proves nothing.
 *
 * Returns `null` (never throws) when nothing matches.
 */
export function locateChildSession(
  layout: SubagentLayout,
  runId: string,
  childIndex: number,
  parentSessionFile: string,
): { file: string; bytes: number } | null {
  if (!layout || typeof layout.runRoot !== "string" || !isAbsolute(layout.runRoot)) return null;
  if (!RUN_ID_PATTERN.test(runId)) return null;
  if (!Number.isInteger(childIndex) || childIndex < 0 || childIndex >= MAX_CHILDREN) return null;

  const { names } = listRunDirNames(layout.runRoot);
  if (!names.includes(runId)) return null;

  const runDir = join(layout.runRoot, runId);

  // Containment is per candidate family: a fork child lives in
  // `<runRoot>/forks/<runId>/`, so it can never be inside `<runRoot>/<runId>`.
  // Every family root must ALSO still resolve inside the parent's own directory:
  // a `runId` directory that is itself a symlink out of the tree would otherwise
  // make its own target the containment root and authorize itself.
  let realRunRoot: string;
  try {
    realRunRoot = realpathForSecurity(layout.runRoot);
  } catch {
    return null;
  }
  const familyRoots = new Map<string, string | null>();
  const realFamilyRoot = (root: string): string | null => {
    const cached = familyRoots.get(root);
    if (cached !== undefined) return cached;
    let real: string | null;
    try {
      const resolved = realpathForSecurity(root);
      real = isExistingPathWithinRoots(resolved, [realRunRoot]) ? resolved : null;
    } catch {
      real = null;
    }
    familyRoots.set(root, real);
    return real;
  };

  for (const candidate of childSessionCandidates(layout.runRoot, runDir, runId, childIndex)) {
    const containmentRoot = realFamilyRoot(candidate.familyRoot);
    if (!containmentRoot) continue;
    const hit = verifyChildSession(candidate.file, containmentRoot, parentSessionFile);
    if (hit) return hit;
  }
  return null;
}

/**
 * `0` → completed, `-2` → unknown (detached receipt, still running as far as
 * this layer can tell), anything else non-zero → failed, missing / non-numeric
 * → unknown. Deliberately *not* `exitCode !== 0 ? "failed"`.
 */
export function statusFromExitCode(exitCode: number | undefined): SubagentDiskStatus {
  if (exitCode === undefined || !Number.isFinite(exitCode)) return "unknown";
  if (exitCode === 0) return "completed";
  if (exitCode === -2) return "unknown";
  return "failed";
}

interface ChildSessionCandidate {
  file: string;
  /** The directory this candidate must resolve inside (its own run directory). */
  familyRoot: string;
}

function childSessionCandidates(
  runRoot: string,
  runDir: string,
  runId: string,
  childIndex: number,
): ChildSessionCandidate[] {
  const candidates: ChildSessionCandidate[] = [];
  const seen = new Set<string>();
  const add = (file: string, familyRoot: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    candidates.push({ file, familyRoot });
  };

  // 1. the exact child index this meta was named after
  add(join(runDir, `${RUN_DIR_PREFIX}${childIndex}`, CHILD_SESSION_FILE_NAME), runDir);

  // 2. an unambiguous sibling. The index in a meta file name and the index in a
  //    directory name are written by different code paths and can disagree, so a
  //    single `run-*` directory may still be the child that was asked for.
  //    With several siblings the requested index IS meaningful: falling back to
  //    "any run-*" there would serve another child's transcript under this
  //    child's summary — a wrong answer is worse than no answer.
  //    Bounded, because `readdirSync` here is the one enumeration the member set
  //    does not cap.
  const siblingRunDirs = listSubdirectoryNames(runDir)
    .filter((name) => name.startsWith(RUN_DIR_PREFIX))
    .slice(0, MAX_CHILDREN);
  if (siblingRunDirs.length === 1) {
    add(join(runDir, siblingRunDirs[0], CHILD_SESSION_FILE_NAME), runDir);
  }

  // 3. fork-context children. Measured with a real `context: "fork"` run
  //    (2026-11-07): the launch creates **both** an (empty) run-group directory
  //    `<runRoot>/<runId>/` — which is what makes the member check above pass —
  //    and the forked session under `<runRoot>/forks/<runId>/<ts>_<uuid>.jsonl`,
  //    whose header names the parent file. A parallel fork run puts one file per
  //    child in the *same* directory with nothing to tell them apart, which is
  //    why the block below refuses anything but a single candidate.
  const forkDir = join(runRoot, FORKS_DIR_NAME, runId);
  const forkFiles = listFileNames(forkDir).filter((name) => name.endsWith(".jsonl")).slice(0, MAX_CHILDREN);
  // This layout has no per-child directory, so nothing in it says which child a
  // file belongs to. Serving the first one under whatever index was asked for is
  // the same "wrong answer instead of no answer" this module refuses elsewhere —
  // and `childIndex === 0` is not an exception: the alphabetically first file is
  // just as likely to be another child's session. Exactly one candidate, or
  // nothing.
  if (forkFiles.length === 1) add(join(forkDir, forkFiles[0]), forkDir);

  return candidates;
}

function verifyChildSession(
  candidate: string,
  containmentRoot: string,
  parentSessionFile: string,
): { file: string; bytes: number } | null {
  let size: number;
  try {
    const stats = statSync(candidate);
    if (!stats.isFile()) return null;
    size = stats.size;
  } catch {
    return null;
  }

  let real: string;
  try {
    real = realpathForSecurity(candidate);
  } catch {
    return null;
  }
  // Never a bare `startsWith`: a symlinked `run-0` must fail here, and the
  // shared helper compares whole segments with kernel realpath semantics.
  if (!isExistingPathWithinRoots(real, [containmentRoot])) return null;

  const headerLine = readSessionHeaderLine(real);
  if (!headerLine) return null; // half-written / unreadable header: skip, never guess
  const header = parseSessionHeaderLine(headerLine);
  if (!header || !sameSessionPath(header.parentSession, parentSessionFile)) return null;

  return { file: real, bytes: size };
}

/**
 * Every `parentSessionId` value a bounded prefix shows, in order.
 *
 * This exists only to make another session's meta cheap to reject: the field is
 * written near the front of the object, so 4 KB almost always carries it. An empty
 * list means "the prefix did not decide" and the parsed value rules. Returning all
 * occurrences (not the first) is what keeps a nested look-alike key from
 * discarding a meta that is ours — see the caller.
 */
function parseMetaOwnerPrefixes(text: string): string[] {
  const owners: string[] = [];
  const pattern = /"parentSessionId"\s*:\s*"([^"]{1,128})"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) owners.push(match[1]);
  return owners;
}

type BoundedMetaRead =
  | { kind: "text"; text: string; size: number }
  | { kind: "oversized"; size: number; prefixBytes: number; prefixText: string };

/**
 * Read at most `maxBytes` of a file. A larger file yields a bounded prefix read
 * plus its size — never the whole file (`readFileSync` on a hostile 200 MB meta
 * would be a memory spike reachable from a list route).
 */
function readBoundedMetaFile(filePath: string, maxBytes: number): BoundedMetaRead | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const stats = fstatSync(fd);
    if (!stats.isFile()) return null;

    const size = stats.size;
    if (size > maxBytes) {
      const prefix = Buffer.allocUnsafe(Math.min(size, MAX_META_PREFIX_BYTES));
      const prefixBytes = readSync(fd, prefix, 0, prefix.length, 0);
      return {
        kind: "oversized",
        size,
        prefixBytes,
        prefixText: prefix.toString("utf-8", 0, prefixBytes),
      };
    }

    const buffer = Buffer.allocUnsafe(size);
    const bytesRead = readSync(fd, buffer, 0, size, 0);
    return { kind: "text", text: buffer.toString("utf-8", 0, bytesRead), size };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function listSubdirectoryNames(directory: string): string[] {
  try {
    const entries = readdirSync(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

function listFileNames(directory: string): string[] {
  try {
    const entries = readdirSync(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

function statFileBytes(filePath: string): number | undefined {
  try {
    const stats = statSync(filePath);
    return stats.isFile() ? stats.size : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `0` for `runId_agent_meta.json`.
 *
 * The prefix before the index must itself contain an underscore (`runId_agent`),
 * otherwise `<runId>_2_meta.json` — an agent literally named `2` — would report
 * child index 2.
 */
function parseChildIndex(fileName: string): number {
  const stem = stripMetaSuffix(fileName);
  const match = /^(.+)_(\d{1,3})$/.exec(stem);
  if (!match || !match[1].includes("_")) return 0;
  const index = Number(match[2]);
  return Number.isInteger(index) && index >= 0 ? index : 0;
}

function parseAgentFromFileName(fileName: string): string {
  const stem = stripMetaSuffix(fileName);
  const parts = stem.split("_");
  // `<runId>_<agent>_<idx>` / `<runId>_<agent>`; a bare `<runId>` has no agent.
  if (parts.length < 2) return "";
  const last = parts[parts.length - 1];
  const agentParts = /^\d{1,3}$/.test(last) && parts.length >= 3 ? parts.slice(1, -1) : parts.slice(1);
  return agentParts.join("_").slice(0, MAX_AGENT_CHARS);
}

function stripMetaSuffix(fileName: string): string {
  return fileName.endsWith(META_SUFFIX) ? fileName.slice(0, -META_SUFFIX.length) : fileName;
}

function boundedString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxChars);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function finiteInt(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed === undefined || !Number.isInteger(parsed) ? undefined : parsed;
}

function finiteNonNegative(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed === undefined || parsed < 0 ? undefined : parsed;
}

/** `undefined` when the payload has no usable numbers at all — never `NaN`. */
function readUsage(value: unknown): SubagentUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const input = finiteNonNegative(record.input);
  const output = finiteNonNegative(record.output);
  const cacheRead = finiteNonNegative(record.cacheRead);
  const cacheWrite = finiteNonNegative(record.cacheWrite);
  const cost = finiteNonNegative(record.cost);
  const turns = finiteNonNegative(record.turns);
  if ([input, output, cacheRead, cacheWrite, cost, turns].every((field) => field === undefined)) {
    return undefined;
  }
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
    cost: cost ?? 0,
    turns: turns ?? 0,
  };
}

/** Caps are safety bounds: a caller can only lower them (or raise bytes to the ceiling). */
function clampCap(value: number | undefined, fallback: number, ceiling: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) return fallback;
  const floor = 0;
  return Math.min(Math.max(Math.floor(value), floor), ceiling);
}

/**
 * The **header uuid** of a session file — the value `readArtifactMetas()` filters
 * metas on (`meta.parentSessionId === readParentSessionId(file)`).
 *
 * Two details are load-bearing:
 *
 * 1. It reads through `readSessionHeaderLine()`: a bounded 64 KB window and only
 *    the first complete line, so this stays cheap on a 50 MB session and cannot
 *    be turned into a full-file read by a header that never ends.
 * 2. It cannot use `parseSessionHeaderLine()`: that one deliberately narrows the
 *    result to the reparenting fields (`cwd` / `parentSession`) and **drops `id`**.
 *    Parsing here also requires `type === "session"`, so a stray first line that
 *    happens to carry an `id` is not mistaken for a session header.
 *
 * `null` means "no usable header" (missing file, half-written header, no id):
 * the callers degrade to "no metas" instead of inventing an owner. Extracted from
 * the two subagent routes, which each carried an identical copy
 * (docs/tech-debt.md §21 item 3).
 */
export function readParentSessionId(filePath: string): string | null {
  const headerLine = readSessionHeaderLine(filePath);
  if (!headerLine) return null;
  try {
    const parsed = JSON.parse(headerLine) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const header = parsed as Record<string, unknown>;
    if (header.type !== "session") return null;
    const value = typeof header.id === "string" ? header.id.trim() : "";
    return value || null;
  } catch {
    return null;
  }
}
