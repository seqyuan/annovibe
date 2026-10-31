/**
 * Compaction failure classification — pure, no SDK imports.
 *
 * Moved verbatim out of `lib/rpc-manager.ts` so the four user-facing branches
 * (`already-compacted` / `too-short` / `cancelled` / `failed`) can be unit
 * tested without constructing an `AgentSession`. `rpc-manager.ts` re-exports
 * everything here, so its public API is unchanged.
 */

/** Classified compaction failure surfaced to the client for a clean message. */
export class CompactionError extends Error {
  readonly code = "COMPACTION_ERROR";
  // Explicit field + assignment instead of a TS parameter property: Node's
  // `--experimental-strip-types` (the `npm test` runner) rejects those.
  readonly reason: "too-short" | "already-compacted" | "cancelled" | "failed";

  constructor(reason: "too-short" | "already-compacted" | "cancelled" | "failed", message: string) {
    super(message);
    this.reason = reason;
    this.name = "CompactionError";
  }
}

/** Compaction failures carry a user-facing reason, so routes may show them. */
export function isCompactionError(error: unknown): error is CompactionError {
  return error instanceof CompactionError
    || (!!error && typeof error === "object" && (error as { code?: unknown }).code === "COMPACTION_ERROR");
}

/** Map pi's compaction failures to stable, user-friendly classifications. */
export function classifyCompactionError(error: unknown): CompactionError {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (lower.includes("already compacted")) {
    return new CompactionError("already-compacted", "This session has already been compacted");
  }
  if (lower.includes("too small") || lower.includes("nothing to compact") || lower.includes("too short")) {
    return new CompactionError("too-short", "Conversation is too short to compact");
  }
  if (lower.includes("cancelled") || lower.includes("abort")) {
    return new CompactionError("cancelled", "Compaction was cancelled");
  }
  return new CompactionError("failed", message || "Compaction failed");
}
