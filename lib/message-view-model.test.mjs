import assert from "node:assert/strict";
import test from "node:test";

const {
  buildAssistantProcessData,
  estimateAssistantCharCount,
  estimateAssistantTokenCount,
  getAssistantTextContent,
} = await import("../components/message-view-model.ts");

/**
 * The streaming reducer used to leave holes in `content`, and every helper here
 * iterated it unguarded — `buildAssistantProcessData` threw
 * `Cannot read properties of undefined (reading 'type')` from MessageView's
 * render body, which the route boundary turned into a blank page.
 * A sparse array literally cannot be written as a JS literal, so build one.
 */
function sparse(sparseIndex, block) {
  const content = [];
  content[sparseIndex] = block;
  return content;
}

test("buildAssistantProcessData tolerates holes and null blocks", () => {
  const blocks = sparse(2, { type: "text", text: "tail" });
  blocks[3] = null;
  const data = buildAssistantProcessData(blocks, new Map());
  assert.deepEqual(data.tools, []);
  assert.deepEqual(data.thinkingBlocks, []);
  assert.deepEqual(data.visibleBlocks, [{ type: "text", text: "tail" }]);
});

test("buildAssistantProcessData drops padding slots but keeps indexes aligned", () => {
  const blocks = [
    { type: "text", text: "", padding: true },
    { type: "thinking", thinking: "reasoning" },
    { type: "text", text: "answer" },
  ];
  const durations = new Map([[1, 7]]);
  const data = buildAssistantProcessData(blocks, durations);
  assert.equal(data.visibleBlocks.length, 1);
  assert.deepEqual(data.visibleBlocks[0], { type: "text", text: "answer" });
  assert.equal(data.thinkingBlocks.length, 1);
  assert.equal(data.thinkingBlocks[0].duration, 7, "index must not shift past a padding slot");
});

test("buildAssistantProcessData tolerates a non-array content", () => {
  const data = buildAssistantProcessData([], new Map());
  assert.deepEqual(data.visibleBlocks, []);
});

test("getAssistantTextContent ignores holes, padding and non-string text", () => {
  const blocks = sparse(1, { type: "text", text: "real" });
  blocks[2] = { type: "text", text: "", padding: true };
  blocks[3] = { type: "text" };
  assert.equal(getAssistantTextContent(blocks), "real");
});

test("estimate* never throws on malformed payloads", () => {
  const blocks = sparse(1, { type: "text" });
  blocks[2] = { type: "thinking" };
  assert.equal(estimateAssistantCharCount(blocks), 0);
  assert.equal(estimateAssistantTokenCount(blocks), 0);
  assert.equal(estimateAssistantCharCount([{ type: "text", text: "abcd" }]), 4);
});
