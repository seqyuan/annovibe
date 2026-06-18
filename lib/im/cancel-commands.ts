/**
 * IM cancel command vocabulary used by both gateway and server.
 */
const IM_CANCEL_COMMANDS = new Set([
  "取消",
  "停止",
  "终止",
  "cancel",
  "stop",
  "abort",
]);

/** Strip WeCom stream revision suffixes and other zero-width characters. */
const REVISION_SUFFIX_PATTERN = /[\u200b\u200c\u200d\u2060\ufeff]+$/u;
const ZERO_WIDTH_CHARS = /[\u200b\u200c\u200d\u2060\ufeff\u00ad\ufe00-\ufe0f]/g;

export function normalizeImCancelText(text: string): string {
  return text
    .trim()
    .replace(REVISION_SUFFIX_PATTERN, "")
    .replace(ZERO_WIDTH_CHARS, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

export function isImCancelCommand(text: string): boolean {
  return IM_CANCEL_COMMANDS.has(normalizeImCancelText(text));
}

export function formatImCancelReply(cancelled: boolean): string {
  return cancelled ? "已取消当前任务。" : "当前没有可取消的任务。";
}
