import assert from "node:assert/strict";
import test from "node:test";

const { MARKDOWN_FUSE_CHARS } = await import("./render-limits.ts");
const {
  MARKDOWN_PREFIX_FUSE_CHARS,
  nextMarkdownPrefix,
  markdownRenderPlan,
  isSafeFrozenPrefix,
  hasReferenceDefinitions,
} = await import("./markdown-prefix.ts");

function paras(count) {
  return Array.from({ length: count }, (_, i) => `Paragraph ${i} ` + "x".repeat(120)).join("\n\n");
}

test("fuse constant matches the render limit", () => {
  assert.equal(MARKDOWN_PREFIX_FUSE_CHARS, MARKDOWN_FUSE_CHARS);
});

test("short and fused text stay one piece", () => {
  assert.equal(nextMarkdownPrefix(null, "hi").prefix, "");
  assert.equal(nextMarkdownPrefix(null, "hi").lexedChars, 0);
  const fused = "y".repeat(MARKDOWN_FUSE_CHARS + 1);
  const plan = markdownRenderPlan(fused, null, { isStreaming: true, gallery: false });
  assert.equal(plan.mode, "single");
  assert.equal(plan.tail, fused);
});

test("settled and gallery renders ignore a previous prefix", () => {
  const content = paras(30);
  const streaming = markdownRenderPlan(content, null, { isStreaming: true, gallery: false });
  assert.equal(streaming.mode, "split");
  assert.equal(streaming.prefix + streaming.tail, content);
  assert.equal(isSafeFrozenPrefix(streaming.prefix), true);
  const settled = markdownRenderPlan(content, streaming.state, { isStreaming: false, gallery: false });
  assert.equal(settled.mode, "single");
  assert.equal(settled.state, null);
  assert.equal(settled.tail, content);
  const gallery = markdownRenderPlan(content, null, { isStreaming: true, gallery: true });
  assert.equal(gallery.mode, "single");
});

test("an unclosed fence stays in the tail", () => {
  const content = `${paras(30)}\n\n\`\`\`js\nconst x = 1;\n`;
  const state = nextMarkdownPrefix(null, content);
  assert.equal(state.prefix + state.tail, content);
  assert.equal(state.tail.includes("```js"), true);
  assert.equal(state.prefix.includes("```"), false);
});

test("appending to the tail does not relex the prefix", () => {
  const content = paras(30);
  const first = nextMarkdownPrefix(null, content);
  assert.ok(first.prefix.length > 2048);
  const next = nextMarkdownPrefix(first, content + "y");
  assert.equal(next.prefix, first.prefix);
  assert.equal(next.prefix + next.tail, content + "y");
  assert.ok(next.lexedChars < content.length / 2);
});

test("reference definitions refuse to split", () => {
  const defs = "[doc]: https://example.com/doc\n[pic]: https://example.com/x.png\n\n";
  const content = defs + paras(30) + "\n\nSee [doc] and ![x][pic].\n";
  const state = nextMarkdownPrefix(null, content);
  assert.equal(state.prefix, "");
  assert.equal(state.tail, content);
  const plan = markdownRenderPlan(content, null, { isStreaming: true, gallery: false });
  assert.equal(plan.mode, "single");
});

test("multiline reference definitions (URL on next line) refuse to split", () => {
  const defs = "[doc]:\n  https://example.com/doc\n\n";
  assert.equal(hasReferenceDefinitions(defs + "See [doc].\n"), true);
  const content = defs + paras(30) + "\n\nSee [doc].\n";
  const state = nextMarkdownPrefix(null, content);
  assert.equal(state.prefix, "");
  assert.equal(state.tail, content);
});

test("nextMarkdownPrefix is idempotent on the same content", () => {
  const content = paras(30);
  const first = nextMarkdownPrefix(null, content);
  const second = nextMarkdownPrefix(first, content);
  assert.equal(second.prefix, first.prefix);
  assert.equal(second.tail, first.tail);
  assert.equal(first.prefix + first.tail, content);
});
