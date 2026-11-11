/**
 * How a session is labelled in the sidebar and the top bar.
 *
 * A session's name comes from, in order: the user's own title (`session_info`),
 * then its first user message. When neither exists the API sends the literal
 * `"(no messages)"` — and both the sidebar row and the top bar printed that as
 * the *name*, which reads like a bug rather than an empty session.
 *
 * Those sessions are real: metadata plus `custom_message` entries but no prompt
 * ever sent (a model switch, a subagent notification). They get a neutral label
 * instead, and the edit box starts empty so an unchanged draft can never be saved
 * as a title.
 *
 * Dependency-free so `npm test` can load it.
 */

import { isPlaceholderFirstMessage } from "./first-user-message.ts";

/** Shown where a name would be, for a session that never got a prompt. */
export const UNTITLED_SESSION_LABEL = "未命名会话";

/** Longest first-message prefix used as a title. */
const TITLE_PREVIEW_CHARS = 80;

interface SessionTitleSource {
  name?: string | null;
  firstMessage?: string | null;
  id?: string;
}

/** A usable first message, or "" when the API sent its placeholder. */
export function sessionFirstMessageTitle(session: SessionTitleSource | null | undefined): string {
  if (!session) return "";
  const first = session.firstMessage;
  if (isPlaceholderFirstMessage(first)) return "";
  return (first as string).trim().slice(0, TITLE_PREVIEW_CHARS);
}

/**
 * What the UI *displays*. Never the `"(no messages)"` placeholder.
 */
export function sessionDisplayTitle(session: SessionTitleSource | null | undefined): string {
  if (!session) return "";
  const name = session.name?.trim();
  if (name) return name;
  return sessionFirstMessageTitle(session) || UNTITLED_SESSION_LABEL;
}

/**
 * What the rename box is *prefilled* with. Empty for an unnamed session with no
 * prompt: prefilling the display label would let "save without typing" persist a
 * placeholder as the real title.
 */
export function sessionEditableTitle(session: SessionTitleSource | null | undefined): string {
  if (!session) return "";
  return session.name?.trim() || sessionFirstMessageTitle(session);
}

/**
 * A session created by the scheduler (`lib/automation-runner.ts`).
 *
 * Keyed on `createdBy`, never on the `⏱` name prefix: the prefix is a display
 * convention the user can rename away, and the CLI's `pi --resume` list has no
 * icon so it has to stay — the two markers are not interchangeable.
 */
export function isAutomationSession(session: { createdBy?: string | null } | null | undefined): boolean {
  return session?.createdBy === "automation";
}
