/**
 * Composer skill chip (work package D).
 *
 * pi's prompt protocol only eats text, and `_expandSkillCommand()` expands exactly
 * **one** command per prompt (agent-session.js: the command is `text.slice(7)` up to the
 * first space, everything after it becomes the skill's *args*) — `/skill:a /skill:b`
 * therefore hands `b` to `a` as a literal argument. So the composer keeps at most **one**
 * skill, and a second pick replaces it.
 *
 * A chip is a *client-side* way to keep that command visible and removable above the
 * composer and to expand it back into the same text on send: no server field, no protocol
 * change, nothing persisted (a chip is not part of the draft store, exactly like the
 * attachments).
 */

export interface ComposerSkill {
  /** `/skill:gzh-design` — the text that reaches the model. Also the identity. */
  command: string;
  /** Row label to show on the chip. */
  label: string;
  source?: string;
}

const SKILL_COMMAND_PREFIX = "/skill:";

export function isSkillCommand(command: string): boolean {
  return typeof command === "string" && command.startsWith(SKILL_COMMAND_PREFIX);
}

/**
 * Compose the text that is actually sent.
 *
 * - no skill ⇒ the text verbatim (no trim, no newline) — a skill-free send must not be
 *   rewritten, or quoted code blocks and the prompt-recovery path drift;
 * - skill + body ⇒ `${command}\n\n${text.trim()}`;
 * - skill + blank body ⇒ just the command (no trailing blank line).
 */
export function buildPromptWithSkill(text: string, skill: ComposerSkill | null): string {
  if (!skill) return text;
  const body = text.trim();
  return body ? `${skill.command}\n\n${body}` : skill.command;
}

/**
 * The inverse of {@link buildPromptWithSkill}: drop a matched `${command}\n\n` prefix,
 * otherwise return the text as-is.
 *
 * A blank-body send composed *only* the command, which has no prefix to strip: the chip
 * still carries it, so the composer gets an empty text back. Without that branch a retry
 * after a failed send would compose `/skill:x\n\n/skill:x`.
 */
export function stripPromptSkillPrefix(text: string, skill: ComposerSkill | null): string {
  if (!skill) return text;
  const prefix = `${skill.command}\n\n`;
  if (text.startsWith(prefix)) return text.slice(prefix.length);
  if (text === skill.command) return "";
  return text;
}
