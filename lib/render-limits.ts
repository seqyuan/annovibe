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

/* ------------------------------------------------------------------------- *
 * Subagent 面板的层级视图（`lib/subagent-tree-model.ts`）
 * ------------------------------------------------------------------------- */

/**
 * 容器最多展开到第几层（`depth >= 这个值` 的容器收口成一个带 `+N not shown` 的行）。
 *
 * 取 3 是因为**上游就只发 3 层**：`lib/subagent-widget.ts` 的 `MAX_SNAPSHOT_DEPTH` 与
 * 扩展自己的 `caps.maxDepth` 都是 3，解析器已经在第 4 层把子树换成一条 `omitted`。
 * 这里再放大只会让我们比快照本身更贪心（多出来的层永远是空的）；调小则会比顶部 chip
 * 的计数少显示 —— 两边用同一个 3。
 */
export const SUBAGENT_TREE_MAX_DEPTH = 3;

/**
 * 面板最多渲染多少**内容**行（`+N not shown` 的诚实行不计入）。
 *
 * 抽屉宽 250px、单行约 30px，滚到 120 行已经是「这棵树上没人会读到这里」的长度；
 * 上游一次最多报 20 个 run × 每层 8 个子节点，正常路径**永远碰不到**这个上限。
 * 它只有一个作用：畸形/超大的快照不能把面板变成一个几万行的列表（渲染量有界）。
 */
export const SUBAGENT_TREE_MAX_ROWS = 120;

/**
 * 容器行每一层的缩进步长（px）。
 *
 * 12px 约等于 6 号字的半个字宽：三层缩进 36px，在 250px 抽屉里还剩 214px 给标签，
 * 同时缩进本身一眼可辨（比 8px 明显，比 16px 省地方）。
 */
export const SUBAGENT_TREE_INDENT_PX = 12;

/**
 * `+N not shown` 那行文案的字符上限。
 *
 * 现在的文案只有十几个字符（`+2 not shown`），这个常量是给**将来的措辞**留的预算：
 * 换成 `+12 not shown (3 workflows hidden)` 之类仍然放得下一行，再长就截断 ——
 * 截断而不是换行，是因为它是一行注脚，不是正文。
 */
export const SUBAGENT_HIDDEN_LABEL_MAX_CHARS = 64;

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
