import assert from "node:assert/strict";
import test from "node:test";

const { applyContextDeferral, hasDeferredBlocks } = await import("./context-deferral.ts");

const assistant = (content) => ({ role: "assistant", provider: "p", model: "m", content });
const toolResult = (content, details) => ({ role: "toolResult", toolCallId: "call-1", content, details });

test("thinking text is stripped and marked deferred", () => {
  const message = assistant([
    { type: "thinking", thinking: "secret" },
    { type: "text", text: "answer" },
  ]);
  const deferred = applyContextDeferral(message, { deferThinking: true });
  assert.deepEqual(deferred.content[0], { type: "thinking", thinking: "", deferred: true });
  assert.deepEqual(deferred.content[1], { type: "text", text: "answer" });
});

test("empty thinking blocks are left untouched", () => {
  const message = assistant([{ type: "thinking", thinking: "   " }]);
  const deferred = applyContextDeferral(message, { deferThinking: true });
  assert.equal(deferred, message);
});

test("inline tool-result images lose their payload but keep their index", () => {
  const message = toolResult([
    { type: "text", text: "ok" },
    { type: "image", data: "BASE64", mimeType: "image/png" },
    { type: "text", text: "after" },
  ]);
  const deferred = applyContextDeferral(message, { deferToolResultImages: true });
  assert.equal(deferred.content.length, 3);
  assert.deepEqual(deferred.content[1], { type: "image", mimeType: "image/png", deferred: true });
  assert.deepEqual(deferred.content[2], { type: "text", text: "after" });
});

test("base64 images nested under source are stripped too", () => {
  const message = toolResult([
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BASE64" } },
  ]);
  const deferred = applyContextDeferral(message, { deferToolResultImages: true });
  assert.deepEqual(deferred.content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg" },
    deferred: true,
  });
});

test("path images are not deferred", () => {
  const message = toolResult([{ type: "image", path: "/data/plot.png", mimeType: "image/png" }]);
  const deferred = applyContextDeferral(message, { deferToolResultImages: true });
  assert.equal(deferred, message);
});

test("tool images are deferred regardless of the details schema", () => {
  // The kernel_plot_render save UI was removed; even historical render.v1
  // results now lose their inline payload like any other tool image.
  const message = toolResult(
    [{ type: "image", data: "BASE64", mimeType: "image/png" }],
    { schema: "kernel-plot.render.v1" },
  );
  const deferred = applyContextDeferral(message, { deferToolResultImages: true });
  assert.notEqual(deferred, message);
  assert.equal(deferred.content[0].type, "image");
  assert.equal(deferred.content[0].deferred, true);
  assert.equal(deferred.content[0].data, undefined);
});

test("hasDeferredBlocks detects deferred thinking and images", () => {
  assert.equal(hasDeferredBlocks([assistant([{ type: "thinking", thinking: "", deferred: true }])]), true);
  assert.equal(hasDeferredBlocks([toolResult([{ type: "image", deferred: true }])]), true);
  assert.equal(hasDeferredBlocks([assistant([{ type: "text", text: "hi" }])]), false);
  assert.equal(hasDeferredBlocks([{ role: "user", content: "hi" }]), false);
});

test("deferralCompatible requires each deferred kind to still be requested", async () => {
  const { deferralCompatible } = await import("./context-deferral.ts");
  const thinking = [assistant([{ type: "thinking", thinking: "", deferred: true }])];
  const image = [toolResult([{ type: "image", deferred: true }])];
  const plain = [assistant([{ type: "text", text: "hi" }])];
  assert.equal(deferralCompatible(plain, {}), true);
  assert.equal(deferralCompatible(thinking, { deferThinking: true }), true);
  assert.equal(deferralCompatible(thinking, { deferThinking: false }), false);
  assert.equal(deferralCompatible(thinking, { deferToolResultImages: true }), false);
  assert.equal(deferralCompatible(image, { deferToolResultImages: true }), true);
  assert.equal(deferralCompatible(image, { deferThinking: true }), false);
});
