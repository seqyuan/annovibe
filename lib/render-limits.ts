/**
 * Render thresholds shared by the chat renderers.
 *
 * Keep every number here (one constant, one file) so a follow-up tweak cannot
 * drift between `TerminalOutput`, `CollapsibleCodeBody` and the markdown fuse.
 * Runtime-neutral on purpose (no imports), so `npm test` can require it.
 */

/** A single text block above this size skips markdown entirely. */
export const MARKDOWN_FUSE_CHARS = 100_000;
/** Collapsed body of a fused (plain-text) block. */
export const MARKDOWN_FUSE_PREVIEW_CHARS = 20_000;
/** "Show all" hard cap for a fused block (copy still yields the full text). */
export const MARKDOWN_FUSE_EXPANDED_CHARS = 400_000;

/** Line count above which a code/terminal body collapses. */
export const CODE_COLLAPSE_LINES = 20;
/** Lines rendered while collapsed (the body is clipped, not scrolled). */
export const CODE_COLLAPSED_VISIBLE_LINES = 10;

/** Collapsed `TerminalOutput` renders at most this many characters. */
export const TERMINAL_COLLAPSED_CHARS = 8_000;
/** Expanded `TerminalOutput` grows by this many characters per "Show next". */
export const TERMINAL_EXPANDED_CHUNK_CHARS = 200_000;
/** Above this size the expanded body skips ANSI colouring (span explosion). */
export const TERMINAL_ANSI_MAX_CHARS = 200_000;

/** Collapsed tool previews only scan this prefix for local image paths. */
export const TOOL_PREVIEW_SCAN_CHARS = 20_000;
/**
 * Extra characters kept before a tail scan window so a path that crosses
 * the cut is still intact in one of the two slices.
 */
export const TOOL_PREVIEW_SCAN_OVERLAP = 512;

/** True when a text block must degrade to plain text instead of markdown. */
export function shouldFuseMarkdown(content: string): boolean {
  return content.length > MARKDOWN_FUSE_CHARS;
}

/** True when a terminal body must collapse (line count or character budget). */
export function shouldCollapseTerminal(lineCount: number, charCount: number, collapsible = true): boolean {
  return collapsible && (lineCount > CODE_COLLAPSE_LINES || charCount > TERMINAL_COLLAPSED_CHARS);
}

/**
 * Label for the collapsed terminal toggle.
 * A body longer than one expanded chunk is not "all" of the text.
 * A single over-long line that does fit in one chunk is "Show all", not "Show all 1 lines".
 */
export function terminalCollapsedLabel(lineCount: number, charCount: number): string {
  if (charCount > TERMINAL_EXPANDED_CHUNK_CHARS) {
    return `Show first ${TERMINAL_EXPANDED_CHUNK_CHARS.toLocaleString()} characters`;
  }
  if (lineCount > CODE_COLLAPSE_LINES) return `Show all ${lineCount} lines`;
  return "Show all";
}
