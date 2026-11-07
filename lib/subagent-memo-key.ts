/**
 * The memo key for `GET /api/sessions/[id]/subagents`.
 *
 * Lives here, not inside the route, because the route file is **not** on
 * `npm test`'s scan surface (`lib/**\/*.test.mjs`) and this logic had zero
 * coverage while it decided whether a stale body was replayed. Only `node:*`
 * imports, so node's type stripping can load it directly.
 *
 * ## Why the key has to see file contents change
 *
 * The runs list is assembled from two *objects* — `*_meta.json` and
 * `*_output.md` — that pi-subagents **rewrites in place** under the same name
 * (`<runId>_<agent>_<child>_meta.json`). An in-place rewrite bumps no directory
 * mtime: the parent session file is untouched, `runRoot` is untouched,
 * `artifactsDir` is untouched and every `run-<N>/` directory is untouched. With
 * only those four mtimes in the key the tuple stayed identical, so the memo
 * replayed the old body after the content had changed (`docs/tech-debt.md` §20
 * item 3 — "content changed, key did not").
 *
 * `artifactsSignature()` closes that hole by fingerprinting each artifact's
 * `mtime+size`. `size` carries the weight: two rewrites inside the same
 * millisecond can leave `mtimeMs` byte-identical on filesystems with coarse
 * timestamps, and a re-written meta almost always changes length.
 *
 * ## Ordering discipline (do not flip this)
 *
 * The key is computed from **already-read stats**, *before* the contents are
 * read. That direction is safe: if an artifact is rewritten between our `stat`
 * and our `read`, we cache *new* content under an *old* key, and the very next
 * request re-stats the file, computes a different key and misses — the stale
 * entry is never served again. Reading contents first and stamping the key
 * afterwards would do the opposite: old content under a new key, which is a
 * cache hit forever. Nothing here may move after a content read.
 */

import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Artifact files fingerprinted per call (one `statSync` each). The rest are only
 * counted: the signature is a cheap change detector, not an inventory.
 */
export const MAX_SIGNATURE_FILES = 200;

/** Run directories folded in individually, mirroring `MAX_RUNS` in the artifacts layer. */
export const MAX_SIGNATURE_RUN_DIRS = 50;

/**
 * The two artifact families the runs list reads. Everything else in
 * `artifactsDir` (temporary files, unrelated dumps) is ignored — a key that
 * flips on writes the list cannot see is a permanent cache miss.
 */
function isSignedArtifactName(name: string): boolean {
  return name.endsWith("_meta.json") || name.endsWith("_output.md");
}

function mtimeOf(target: string): string {
  try {
    return String(statSync(target).mtimeMs);
  } catch {
    // Missing path is a stable fact ("0"): a run root that never appears must not
    // make every request a cache miss by changing the key each time.
    return "0";
  }
}

/**
 * `realpathSync.native`, not `realpathSync`: this is not an authorization check
 * (see `lib/realpath.ts` for the security-critical use), but the two spellings
 * resolve `..` differently and a key must not disagree with the path the read
 * later opens. Falls back to the input when the file is gone.
 */
function safeRealpath(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}

/**
 * Fingerprint of the artifact directory's file contents, as `name:mtimeMs:size`
 * tuples joined by `,`.
 *
 * - Only `*_meta.json` / `*_output.md`, sorted by name (so the string is stable
 *   across filesystems whose `readdir` order is hash-based).
 * - Capped at `MAX_SIGNATURE_FILES`; `files` is the uncapped match count and
 *   `truncated` how many were not fingerprinted (both join the key, so adding an
 *   overflow file still changes it).
 * - A missing directory yields `signature: ""` and does not throw.
 */
export function artifactsSignature(artifactsDir: string): {
  signature: string;
  files: number;
  truncated: number;
} {
  let names: string[];
  try {
    names = readdirSync(artifactsDir);
  } catch {
    // No artifacts directory is a normal state (`artifactDir: "temp"`), and it is
    // stable: returning "" keeps the memo working instead of throwing a 500.
    return { signature: "", files: 0, truncated: 0 };
  }

  const artifacts = names.filter(isSignedArtifactName).sort();
  const signed = artifacts.slice(0, MAX_SIGNATURE_FILES);
  const parts: string[] = [];
  for (const name of signed) {
    try {
      const stats = statSync(join(artifactsDir, name));
      parts.push(`${name}:${stats.mtimeMs}:${stats.size}`);
    } catch {
      // Vanished between readdir and stat: a distinct, stable marker.
      parts.push(`${name}:-1:-1`);
    }
  }
  return {
    signature: parts.join(","),
    files: artifacts.length,
    truncated: artifacts.length - signed.length,
  };
}

/**
 * The full memo key for the runs list: one `\0`-separated string.
 *
 * Parts, in order: the parent session's realpath + mtime, `runRoot` mtime,
 * `artifactsDir` mtime, one `run:<name>@<mtime>` per run directory (≤50, because
 * `runRoot`'s own mtime does not change when `session.jsonl` lands inside an
 * existing group), then the artifact signature with its counts.
 */
export function buildSubagentRunsCacheKey(input: {
  sessionFile: string;
  runRoot: string;
  artifactsDir: string;
  runDirNames: readonly string[];
}): string {
  const { sessionFile, runRoot, artifactsDir, runDirNames } = input;
  const parts = [
    safeRealpath(sessionFile),
    mtimeOf(sessionFile),
    mtimeOf(runRoot),
    mtimeOf(artifactsDir),
  ];

  for (const name of runDirNames.slice(0, MAX_SIGNATURE_RUN_DIRS)) {
    parts.push(`run:${name}@${mtimeOf(join(runRoot, name))}`);
  }

  const artifacts = artifactsSignature(artifactsDir);
  parts.push(`artifacts:${artifacts.files}:${artifacts.truncated}:${artifacts.signature}`);
  return parts.join("\0");
}
