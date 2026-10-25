/**
 * JSON error responses for route handlers.
 *
 * Always use this instead of `NextResponse.json({ error: String(error) })`:
 * the raw message goes to the server log, the client gets a stable, sanitized
 * message plus an optional machine-readable code. See lib/api-error-message.ts.
 */

import { NextResponse } from "next/server";
import { errorDetail, resolveApiErrorMessage } from "./api-error-message";

export interface ApiErrorOptions {
  /** Route context for the server log, e.g. "POST /api/agent/[id]". */
  context: string;
  status?: number;
  /** Machine-readable code returned to the client. */
  code?: string;
  /** Return the real message (domain errors only — never fs/network internals). */
  expose?: boolean;
  /** Extra fields merged into the body (e.g. `{ stale: true }`). */
  extra?: Record<string, unknown>;
  headers?: HeadersInit;
}

function isVerbose(): boolean {
  return process.env.ANNOVIBE_VERBOSE_ERRORS === "1";
}

export function apiErrorResponse(error: unknown, options: ApiErrorOptions): NextResponse {
  const status = options.status ?? 500;
  const log = `[api] ${options.context} failed (${status}): ${errorDetail(error)}`;
  if (status >= 500) {
    console.error(log, error instanceof Error ? (error.stack ?? "") : "");
  } else {
    console.warn(log);
  }

  const { error: message, detail } = resolveApiErrorMessage(error, {
    status,
    expose: options.expose,
    verbose: isVerbose(),
  });

  return NextResponse.json(
    {
      error: message,
      ...(options.code ? { code: options.code } : {}),
      ...(detail ? { detail } : {}),
      ...options.extra,
    },
    { status, ...(options.headers ? { headers: options.headers } : {}) },
  );
}
