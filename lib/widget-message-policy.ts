/**
 * The widget postMessage boundary, as pure decisions.
 *
 * A widget is model-generated code running in a `sandbox="allow-scripts"` srcdoc
 * iframe: it can run script at load, with no user gesture, and it cannot be
 * trusted with anything that spends the user's money or navigates the browser.
 * `event.source === iframe.contentWindow` proves *which* frame sent a message,
 * never *that a user asked for it* — and an origin check is worthless here
 * (srcdoc is an opaque origin, so `event.origin` is `"null"`).
 *
 * So the policy is: a widget may fill the composer, never send; it may open
 * http(s) links, never `javascript:` / `data:` / anything else; and it may
 * publish a bounded payload to sibling widgets, never an unbounded one.
 *
 * No imports, no DOM: `npm test` covers every branch.
 */

export const WIDGET_SEND_TEXT_MAX = 500;
export const WIDGET_LINK_MAX = 2048;
export const WIDGET_PUBLISH_TOPIC_MAX = 200;
export const WIDGET_PUBLISH_PAYLOAD_MAX = 64 * 1024;

/** Text a widget wants in the composer. `null` = drop the message. */
export function widgetSendText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > WIDGET_SEND_TEXT_MAX) return null;
  return text;
}

/**
 * Resolve a widget link against the page, allowing only http(s).
 *
 * Relative hrefs stay usable (they resolve against the app's own origin); every
 * other scheme is refused, including the `javascript:` / `data:` pair the old
 * inline regex blocked and the `blob:` / `file:` / `vbscript:` it did not.
 */
export function resolveWidgetLink(raw: unknown, baseHref: string): string | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  if (!href || href.length > WIDGET_LINK_MAX) return null;
  let url: URL;
  try {
    url = new URL(href, baseHref);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.href;
}

/**
 * A cross-widget publish payload, bounded on both halves.
 *
 * `data` is rebroadcast into every other widget iframe, so an unbounded value is
 * an amplification channel: one widget can make the parent stringify and deliver
 * arbitrary bytes to N siblings. Unserializable values (cycles, BigInt) are
 * refused rather than thrown.
 */
export function widgetPublishPayload(
  rawTopic: unknown,
  rawData: unknown,
): { topic: string; data: unknown } | null {
  if (typeof rawTopic !== "string") return null;
  const topic = rawTopic.trim();
  if (!topic || topic.length > WIDGET_PUBLISH_TOPIC_MAX) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(rawData ?? null);
  } catch {
    return null;
  }
  if (typeof serialized !== "string" || serialized.length > WIDGET_PUBLISH_PAYLOAD_MAX) return null;
  return { topic, data: rawData ?? null };
}