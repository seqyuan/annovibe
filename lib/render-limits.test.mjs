import assert from "node:assert/strict";
import test from "node:test";

const {
  MARKDOWN_FUSE_CHARS,
  MARKDOWN_FUSE_PREVIEW_CHARS,
  MARKDOWN_FUSE_EXPANDED_CHARS,
  CODE_COLLAPSE_LINES,
  CODE_COLLAPSED_VISIBLE_LINES,
  TERMINAL_COLLAPSED_CHARS,
  TERMINAL_EXPANDED_CHUNK_CHARS,
  TERMINAL_ANSI_MAX_CHARS,
  TOOL_PREVIEW_SCAN_CHARS,
  TOOL_PREVIEW_SCAN_OVERLAP,
  shouldFuseMarkdown,
  shouldCollapseTerminal,
  terminalCollapsedLabel,
} = await import("./render-limits.ts");

test("fuses only above the character limit", () => {
  assert.equal(shouldFuseMarkdown("a".repeat(MARKDOWN_FUSE_CHARS)), false);
  assert.equal(shouldFuseMarkdown("a".repeat(MARKDOWN_FUSE_CHARS + 1)), true);
  assert.equal(shouldFuseMarkdown(""), false);
});

test("documented constant values", () => {
  assert.equal(MARKDOWN_FUSE_CHARS, 100_000);
  assert.equal(MARKDOWN_FUSE_PREVIEW_CHARS, 20_000);
  assert.equal(MARKDOWN_FUSE_EXPANDED_CHARS, 400_000);
  assert.equal(CODE_COLLAPSE_LINES, 20);
  assert.equal(CODE_COLLAPSED_VISIBLE_LINES, 10);
  assert.equal(TERMINAL_COLLAPSED_CHARS, 8_000);
  assert.equal(TERMINAL_EXPANDED_CHUNK_CHARS, 200_000);
  assert.equal(TERMINAL_ANSI_MAX_CHARS, 200_000);
  assert.equal(TOOL_PREVIEW_SCAN_CHARS, 20_000);
  assert.equal(TOOL_PREVIEW_SCAN_OVERLAP, 512);
});

test("terminal collapse follows lines or characters", () => {
  assert.equal(shouldCollapseTerminal(CODE_COLLAPSE_LINES, TERMINAL_COLLAPSED_CHARS), false);
  assert.equal(shouldCollapseTerminal(CODE_COLLAPSE_LINES + 1, 10), true);
  assert.equal(shouldCollapseTerminal(1, TERMINAL_COLLAPSED_CHARS + 1), true);
  assert.equal(shouldCollapseTerminal(1, TERMINAL_COLLAPSED_CHARS + 1, false), false);
});

test("collapsed terminal label does not promise the unmounted tail", () => {
  assert.equal(
    terminalCollapsedLabel(40, 100),
    "Show all 40 lines",
  );
  assert.equal(terminalCollapsedLabel(1, TERMINAL_COLLAPSED_CHARS + 1), "Show all");
  const huge = terminalCollapsedLabel(1, TERMINAL_EXPANDED_CHUNK_CHARS + 1);
  assert.equal(huge.includes("Show all"), false);
  assert.equal(huge, `Show first ${TERMINAL_EXPANDED_CHUNK_CHARS.toLocaleString()} characters`);
});
