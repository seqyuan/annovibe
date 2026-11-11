/**
 * Session creation — the one path that turns "a cwd + a prompt" into a live
 * `AgentSessionWrapper` plus its on-disk session file.
 *
 * Why this file exists: the ~30 lines lived only inside
 * `app/api/agent/new/route.ts`, so the automation runner (which creates a
 * session per task with **no HTTP request behind it**) would have had to copy
 * them and drift. C0 measured the shared version outside a route
 * (`setTimeout` callback): `ok: true`, `elapsedMs: 38`, header materialized,
 * session visible in `/api/sessions?cwd=` under its own name. So the shape
 * below is measured, not designed.
 *
 * Order matters, each step for a reason:
 *
 * 1. cwd must exist — a session for a missing directory can never be browsed.
 * 2. fork only (`parentSessionId`): pi defers persisting a fresh session until
 *    the first assistant reply, so the child's header is written by hand.
 *    A plain new session's header is materialized inside `startRpcSession()`.
 * 3. A one-time registry key (`__new__<uuid>`) keeps the start lock from
 *    colliding with a real session id.
 * 4. `allowFileRoot(cwd)` makes the brand-new project readable via
 *    `/api/files` + the file tree without waiting for the roots cache.
 * 5. model / thinking level are applied **before** any prompt is sent.
 * 6. the display name is appended after the file exists.
 * 7. the cwd list + project index are invalidated now that the file is on disk.
 */

import { existsSync } from "fs";
import { randomUUID } from "crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { startRpcSession, type AgentSessionWrapper } from "./rpc-manager";
import { materializeSessionHeader } from "./session-header-file";
import { allowFileRoot } from "./file-access";
import { resolveSessionPath } from "./session-reader";
import { bumpSessionIndex, bumpProjectIndex } from "./session-index-watch";
import { setSessionMeta } from "./session-meta-store";

/**
 * Creation failures the HTTP caller must show verbatim (400 / 404).
 *
 * The route used to branch on these three cases inline; keeping them as a
 * closed set with stable messages is what lets the message live in one place
 * (`test:api` asserts the 400 wording, and `POST /api/agent/new` still 404s for
 * an unknown parent).
 */
export type SessionCreateErrorCode =
  | "CWD_REQUIRED"
  | "CWD_NOT_FOUND"
  | "PARENT_SESSION_NOT_FOUND";

export class SessionCreateError extends Error {
  readonly code: SessionCreateErrorCode;

  // Explicit field + assignment instead of a TS parameter property: Node's
  // `--experimental-strip-types` (the `npm test` runner) rejects those.
  constructor(code: SessionCreateErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "SessionCreateError";
  }
}

export interface CreateSessionInput {
  cwd: string;
  toolNames?: string[];
  sessionName?: string;
  parentSessionId?: string;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  /**
   * Who created this session, when that is not a human (the automation runner)
   * or not this route (`launcher` = `POST /api/agent/new`). **Omitted → no meta
   * record is written at all**, so the HTTP path keeps its exact previous
   * behaviour (the first turn's `updateSessionMeta` then finds no record and
   * returns, as before).
   */
  createdBy?: "automation" | "launcher";
}

export interface CreatedSession {
  session: AgentSessionWrapper;
  /** pi's real session id (never the one-time `__new__` key). */
  sessionId: string;
  sessionFile: string;
}

export async function createSession(input: CreateSessionInput): Promise<CreatedSession> {
  const { cwd, toolNames, sessionName, parentSessionId, provider, modelId, thinkingLevel, createdBy } = input;

  if (!cwd || typeof cwd !== "string") {
    throw new SessionCreateError("CWD_REQUIRED", "cwd is required");
  }
  if (!existsSync(cwd)) {
    throw new SessionCreateError("CWD_NOT_FOUND", `Directory does not exist: ${cwd}`);
  }

  let sessionFile = "";
  if (typeof parentSessionId === "string" && parentSessionId.trim()) {
    const parentPath = await resolveSessionPath(parentSessionId.trim());
    if (!parentPath) {
      throw new SessionCreateError("PARENT_SESSION_NOT_FOUND", "Parent session not found");
    }
    const newManager = SessionManager.create(cwd, undefined);
    sessionFile = newManager.newSession({ parentSession: parentPath }) ?? "";
    // pi defers persisting a fresh session until the first assistant reply.
    // Write the header now so the child session is durable/browsable before
    // then, and so startRpcSession's open() keeps the same session id instead
    // of regenerating one for the not-yet-existing file.
    if (sessionFile) {
      const header = newManager.getHeader();
      if (header) materializeSessionHeader(sessionFile, header);
    }
  }

  // Use a one-time key so startRpcSession's lock doesn't conflict with real session ids
  const tempKey = `__new__${randomUUID()}`;
  const { session, realSessionId } = await startRpcSession(tempKey, sessionFile, cwd, toolNames);

  // Make the new cwd immediately readable via /api/files and the file tree;
  // otherwise a file request for a brand-new project would 403 until the
  // allowed-roots cache refresh.
  allowFileRoot(cwd);

  // Apply pre-selected model before sending the prompt
  if (provider && modelId) {
    await session.send({ type: "set_model", provider, modelId });
  }

  // Apply pre-selected thinking level before sending the prompt
  if (thinkingLevel) {
    await session.send({ type: "set_thinking_level", level: thinkingLevel });
  }

  if (typeof sessionName === "string" && sessionName.trim()) {
    const sm = SessionManager.open(session.sessionFile);
    sm.appendSessionInfo(sessionName.trim());
  }

  // Last, once the session file and its id are real: a task session must stay
  // identifiable after its `⏱` name is renamed away. `setSessionMeta()` bumps the
  // session index for this cwd (the in-process meta cache is invalidated by the
  // write itself), so the sidebar sees the marker on its next list.
  if (createdBy) {
    await setSessionMeta(realSessionId, {
      sessionKind: "chat",
      createdBy,
      lastToolNames: [],
      createdAt: new Date().toISOString(),
    }, { cwd });
  }

  // New session file is now visible: invalidate the cwd list + project index.
  bumpSessionIndex(cwd);
  bumpProjectIndex();

  return { session, sessionId: realSessionId, sessionFile: session.sessionFile };
}
