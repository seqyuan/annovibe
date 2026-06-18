/**
 * IM reply text cleanup — strips `show-widget` fences and
 * WeCom-incompatible markdown blocks from agent replies.
 */

const SHOW_WIDGET_FENCE_RE = /```\s*show-widget[\s\S]*?```/gi;
const SHOW_WIDGET_PARTIAL_RE = /```\s*show-widget[\s\S]*$/;

export function collapseBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function stripShowWidgetFences(text: string): string {
  let cleaned = text.replace(SHOW_WIDGET_FENCE_RE, "");
  cleaned = cleaned.replace(SHOW_WIDGET_PARTIAL_RE, "");
  return cleaned;
}

export function cleanImReplyText(text: string): string {
  const cleaned = stripShowWidgetFences(String(text || ""));
  if (stripShowWidgetFences(String(text || "")).includes("show-widget") && !cleaned.trim()) {
    return "";
  }
  return collapseBlankLines(cleaned);
}
