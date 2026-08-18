import { statSync, type Stats } from "fs";
import { createHash } from "crypto";

/**
 * Serializable file identity used by session/project manifests and by the
 * projection cache. Unlike a raw `(mtimeMs, size)` pair, this carries enough
 * dimensions (timestamps in ns when available, inode, device) to detect
 * most in-place rewrites cheaply without hashing file contents.
 *
 * Every field is a string so the identity is trivially JSON-serializable and
 * comparable with strict equality. Timestamps are tagged (`ns:` / `ms:`) so a
 * high-resolution value never collides with a low-resolution one. A missing
 * dimension is `"unknown"`, never a fake `0`; `0` itself is a legal value and
 * is preserved as `"0"`.
 */

export interface FileIdentity {
  size: string;
  mtime: string; // "ns:<value>" | "ms:<value>" | "unknown"
  ctime: string; // "ns:<value>" | "ms:<value>" | "unknown"
  ino: string; // decimal or "unknown"
  dev: string; // decimal or "unknown"
}

/** Convert a bigint or a finite number to its decimal string, else "unknown". */
function decimal(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return value.toString();
  return "unknown";
}

/** Convert a bigint or finite number to a decimal string, or null when absent. */
function decimalOrNull(value: unknown): string | null {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return value.toString();
  return null;
}

function timestampTag(ns: unknown, ms: unknown, date: unknown): string {
  const nsStr = decimalOrNull(ns);
  if (nsStr !== null) return `ns:${nsStr}`;

  const msStr = decimalOrNull(ms);
  if (msStr !== null) return `ms:${msStr}`;

  if (date instanceof Date && Number.isFinite(date.getTime())) {
    return `ms:${date.getTime().toString()}`;
  }
  return "unknown";
}

/** Read a file's identity. Throws on any stat error (including ENOENT). */
export function readFileIdentity(path: string): FileIdentity {
  // Prefer the bigint variant so nanosecond timestamps and large inode/dev
  // values are preserved verbatim. Fall back to a plain Stats object on
  // runtimes/typings where the bigint variant is unavailable.
  let stats: Stats | (Stats & { mtimeNs?: unknown; ctimeNs?: unknown; ino?: unknown; dev?: unknown });
  try {
    stats = statSync(path, { bigint: true }) as unknown as Stats & { mtimeNs?: unknown; ctimeNs?: unknown; ino?: unknown; dev?: unknown };
  } catch {
    stats = statSync(path);
  }

  const s = stats as Stats & { mtimeNs?: unknown; ctimeNs?: unknown; ino?: unknown; dev?: unknown };
  const size = decimal(s.size);
  const mtime = timestampTag(s.mtimeNs, s.mtimeMs, s.mtime);
  const ctime = timestampTag(s.ctimeNs, s.ctimeMs, s.ctime);
  const ino = decimal(s.ino);
  const dev = decimal(s.dev);

  return { size, mtime, ctime, ino, dev };
}

/**
 * Read a file identity, returning null on ENOENT only. Other errors (EACCES,
 * EIO, …) propagate so the caller can classify them as non-missing failures.
 */
export function readFileIdentityOrMissing(path: string): FileIdentity | null {
  try {
    return readFileIdentity(path);
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

export function isEnoent(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: unknown }).code === "ENOENT";
}

/**
 * Canonical JSON serialization: object keys sorted recursively. Produces a
 * deterministic byte string for the same logical manifest regardless of
 * property insertion order, so SHA-256 over the result is a stable revision.
 */
export function stableStringify(value: unknown): string {
  return serialize(value);
}

function serialize(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => serialize(item)).join(",")}]`;
  }
  const type = typeof value;
  if (type === "string") return JSON.stringify(value);
  if (type === "boolean") return value ? "true" : "false";
  if (type === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  if (type === "bigint") return `"${(value as bigint).toString()}"`;
  if (type === "undefined") return "null";
  if (type === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts = keys.map((key) => `${JSON.stringify(key)}:${serialize(record[key])}`);
    return `{${parts.join(",")}}`;
  }
  return "null";
}

/** Deterministic SHA-256 hex digest of a string. Uses node:crypto. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** Best-effort mtime in milliseconds from a tagged identity (for display/sort). */
export function mtimeMillis(identity: FileIdentity): number {
  const match = /^(?:ns|ms):(\d+)$/.exec(identity.mtime);
  if (!match) return 0;
  const value = Number(match[1]);
  return identity.mtime.startsWith("ns:") ? value / 1e6 : value;
}
