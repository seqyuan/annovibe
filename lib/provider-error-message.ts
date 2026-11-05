/**
 * Provider-error text sanitizing — pure string work, no imports.
 *
 * Two different jobs, one module:
 * - `statusFromProviderError()` recovers the HTTP status that pi prefixes onto
 *   every provider failure (`503: {…}`), so the classifier can match on it.
 * - `humanizeProviderError()` turns that same string into something a human can
 *   read: the status prefix is dropped, a JSON body is reduced to its `message`
 *   field, and the result is capped. It is the ONLY place raw provider bytes are
 *   allowed to survive, and it always goes into a collapsed `detail`.
 *
 * Dependency-free so `npm test` can import it directly.
 */

/** Hard cap for a `detail` string. Long enough for the useful part of a body. */
export const MAX_DETAIL_CHARS = 500;

/** pi formats provider failures as `${status}: ${body}` (or `prefix (status): body`). */
const LEADING_STATUS = /^\s*(?:[A-Za-z][\w ]{0,40}\s*)?\(?(\d{3})\)?\s*:\s*/;

export function statusFromProviderError(raw: string): number | null {
  const match = LEADING_STATUS.exec(raw) ?? /(?:^|\s)(\d{3})\s*:/.exec(raw);
  const status = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(status) && status >= 100 && status <= 599 ? status : null;
}

function stripJsonBody(text: string): string {
  const cut = text.search(/[{[]/);
  return cut === -1 ? text : text.slice(0, cut);
}

function messageFromJsonBody(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const candidates = [
    record.message,
    (record.error as Record<string, unknown> | undefined)?.message,
    record.error,
    (record.detail as Record<string, unknown> | undefined)?.message,
    record.detail,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

/**
 * Best-effort readable form of a provider failure.
 * Returns `""` when nothing legible is left (the caller then falls back to a
 * template rather than showing punctuation).
 */
export function humanizeProviderError(raw: string): string {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";

  text = text.replace(LEADING_STATUS, "");
  // A body that is JSON but did not parse (truncated by a cap) still gets its
  // JSON part cut, otherwise the detail is a wall of braces.
  const jsonBody = text.trim();
  const fromJson = messageFromJsonBody(jsonBody);
  if (fromJson) text = fromJson;
  else if (jsonBody.startsWith("{") || jsonBody.startsWith("[")) text = stripJsonBody(text);

  text = text.replace(/\s+/g, " ").trim();
  // Punctuation-only leftovers ("{}", ":", "-") carry no information.
  if (!/[A-Za-z0-9\u4e00-\u9fff]/.test(text)) return "";
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS - 1)}…` : text;
}
