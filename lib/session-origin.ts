/**
 * Session origin classification — is this `.jsonl` a top-level session, a fork,
 * a subagent child session, or something we cannot name?
 *
 * Why this module exists: the sidebar tree used to be built from one field
 * (`parentSessionId`), so *any* file that happened to carry a `parentSession`
 * header became a child node. Subagent child sessions live inside the parent's
 * own directory, and they sometimes carry `parentSession` and sometimes do not
 * (measured on this machine: `--…-annovibe--/2026-07-24T…/e9ebc226/run-1/session.jsonl`
 * has no `parentSession`, `--…-annovibe--/2026-11-02T…/9d14247a…/run-0/session.jsonl`
 * has one). The header is therefore **corroboration only**; the answer comes
 * from the path shape, and when the shape is not one we recognise the answer is
 * `unknown` — never a guess.
 *
 * Layouts written by pi-subagents (see plan §1.1):
 *   <sessionsRoot>/<cwd-encoded>/<ts>_<uuid>.jsonl                        top level
 *   <sessionsRoot>/<cwd-encoded>/<parentBase>/<runGroup>/run-<N>/session.jsonl
 *   <sessionsRoot>/<cwd-encoded>/<parentBase>/forks/<runDir>/<ts>_<uuid>.jsonl
 *
 * Trap: **the directory name is not the session id.** The `run-0` sample above
 * sits in a directory called `9d14247a…` while its header `id` is `01a19b36…`.
 * Child sessions can only be located by enumerating directories — any
 * `resolveSessionPath(headerId)` lookup for them is wrong.
 *
 * Zero fs, zero SDK imports: this must be loadable by `npm test` as-is.
 */

import { posix } from "path";
import { normalizeSlashes } from "./path-security.ts";

export type SessionOrigin = "root" | "fork" | "subagent" | "unknown";

export type OriginReason =
  /** `<sessionsRoot>/<cwd-encoded>/<file>.jsonl`, no `parentSession` header. */
  | "top-level-no-parent"
  /** Same shape, but the header names a parent → a fork of that session. */
  | "top-level-with-parent"
  /** `<…>/<runGroup>/run-<N>/session.jsonl`. */
  | "subagent-run-dir"
  /** `<…>/forks/<runDir>/<file>.jsonl`. */
  | "subagent-forks-dir"
  /** Recognisable root, unfamiliar shape. */
  | "unexpected-depth"
  /** Two segments but the file is not a `.jsonl`. */
  | "unexpected-filename"
  /** Resolves outside `sessionsRoot` (`..` escape or no containment at all). */
  | "outside-sessions-root"
  /** Relative path — cannot be classified without a root comparison. */
  | "not-absolute";

export interface SessionOriginInput {
  /** Session `.jsonl` path. */
  filePath: string;
  /** `getSessionsDir()` — `~/.pi/agent/sessions`. */
  sessionsRoot: string;
  /** `header.parentSession`, if the file's first line carries one. */
  parentSession?: string;
}

export interface SessionOriginResult {
  origin: SessionOrigin;
  reason: OriginReason;
}

const RUN_DIR_RE = /^run-\d+$/;
const WINDOWS_ABSOLUTE_RE = /^[a-zA-Z]:\//;

/**
 * Absolute check on the slash-normalized form. Windows drive letters and UNC
 * prefixes count; anything else means we have no root to compare against.
 */
function isAbsoluteComparable(normalizedPath: string): boolean {
  return normalizedPath.startsWith("/") || WINDOWS_ABSOLUTE_RE.test(normalizedPath);
}

/** Drop trailing slashes but keep a filesystem root (`/`, `C:/`) intact. */
function trimTrailingSlashes(normalizedPath: string): string {
  if (normalizedPath === "/") return normalizedPath;
  const trimmed = normalizedPath.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Classify one session file. Rules short-circuit in this order:
 *
 * 1. not absolute → `unknown` / `not-absolute`
 * 2. outside `sessionsRoot` (`..` escape) → `unknown` / `outside-sessions-root`
 * 3. two segments, no `parentSession` → `root`
 * 4. two segments, with `parentSession` → `fork`
 * 5. four or more segments ending `<run-N>/session.jsonl` → `subagent`
 * 6. three or more segments containing a non-final `forks` segment → `subagent`
 * 7. two segments, not a `.jsonl` → `unknown` / `unexpected-filename`
 * 8. anything else → `unknown` / `unexpected-depth`
 *
 * `path.posix` is used deliberately after `normalizeSlashes()`: the comparison
 * is between two strings that are already in one separator style, and Windows
 * absolute forms (`C:/…`, `//server/share/…`) survive it as opaque segments.
 */
export function classifySessionOrigin(input: SessionOriginInput): SessionOriginResult {
  const filePath = normalizeSlashes(input.filePath);
  const sessionsRoot = trimTrailingSlashes(normalizeSlashes(input.sessionsRoot));

  if (!isAbsoluteComparable(filePath)) {
    return { origin: "unknown", reason: "not-absolute" };
  }

  // `posix.relative` resolves both sides first, so a lexical `..` in either
  // side is folded before the comparison and an escape shows up as a leading
  // `..` segment.
  const relative = posix.relative(sessionsRoot, filePath);
  const segments = relative.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (relative.startsWith("..") || segments.includes("..") || segments.length === 0) {
    return { origin: "unknown", reason: "outside-sessions-root" };
  }

  const fileName = segments[segments.length - 1];
  const hasParentSession = typeof input.parentSession === "string" && input.parentSession.trim() !== "";

  if (segments.length === 2) {
    if (!fileName.endsWith(".jsonl")) return { origin: "unknown", reason: "unexpected-filename" };
    return hasParentSession
      ? { origin: "fork", reason: "top-level-with-parent" }
      : { origin: "root", reason: "top-level-no-parent" };
  }

  if (
    segments.length >= 4
    && fileName === "session.jsonl"
    && RUN_DIR_RE.test(segments[segments.length - 2])
  ) {
    return { origin: "subagent", reason: "subagent-run-dir" };
  }

  // A `forks` directory only means "subagent" when it is part of the *path*,
  // not the file name (`…/forks.jsonl` at the top level is a plain fork).
  if (segments.length >= 3 && segments.slice(0, -1).includes("forks")) {
    return { origin: "subagent", reason: "subagent-forks-dir" };
  }

  return { origin: "unknown", reason: "unexpected-depth" };
}
