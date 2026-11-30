import assert from "node:assert/strict";
import test from "node:test";

const {
  widgetSendText,
  resolveWidgetLink,
  widgetPublishPayload,
  WIDGET_SEND_TEXT_MAX,
  WIDGET_LINK_MAX,
  WIDGET_PUBLISH_TOPIC_MAX,
  WIDGET_PUBLISH_PAYLOAD_MAX,
} = await import("./widget-message-policy.ts");

const BASE = "http://localhost:30141/chat/session-1";

test("widgetSendText accepts bounded text and trims it", () => {
  assert.equal(widgetSendText("  summarize this  "), "summarize this");
  assert.equal(widgetSendText("a".repeat(WIDGET_SEND_TEXT_MAX)), "a".repeat(WIDGET_SEND_TEXT_MAX));
});

test("widgetSendText refuses empty, oversized and non-string payloads", () => {
  assert.equal(widgetSendText(""), null);
  assert.equal(widgetSendText("   "), null);
  assert.equal(widgetSendText("a".repeat(WIDGET_SEND_TEXT_MAX + 1)), null);
  assert.equal(widgetSendText(undefined), null);
  assert.equal(widgetSendText(null), null);
  assert.equal(widgetSendText(42), null);
  assert.equal(widgetSendText({ text: "hi" }), null);
});

test("resolveWidgetLink keeps http(s), absolute and relative", () => {
  assert.equal(resolveWidgetLink("https://example.com/a", BASE), "https://example.com/a");
  assert.equal(resolveWidgetLink("http://example.com", BASE), "http://example.com/");
  assert.equal(resolveWidgetLink("/files/readme.md", BASE), "http://localhost:30141/files/readme.md");
  assert.equal(resolveWidgetLink("  https://example.com  ", BASE), "https://example.com/");
});

test("resolveWidgetLink refuses every non-http scheme, not just javascript/data", () => {
  for (const href of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "blob:http://localhost:30141/abc",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "ftp://example.com/x",
    "mailto:a@example.com",
  ]) {
    assert.equal(resolveWidgetLink(href, BASE), null, href);
  }
});

test("resolveWidgetLink refuses malformed, empty and oversized hrefs", () => {
  assert.equal(resolveWidgetLink("", BASE), null);
  assert.equal(resolveWidgetLink("   ", BASE), null);
  assert.equal(resolveWidgetLink(undefined, BASE), null);
  assert.equal(resolveWidgetLink(7, BASE), null);
  assert.equal(resolveWidgetLink("https://example.com/" + "a".repeat(WIDGET_LINK_MAX), BASE), null);
  // No base and no scheme: nothing to resolve against, so it is not a link.
  assert.equal(resolveWidgetLink("/relative", ""), null);
});

test("widgetPublishPayload keeps a bounded topic and payload", () => {
  assert.deepEqual(widgetPublishPayload("filter", { year: 2026 }), { topic: "filter", data: { year: 2026 } });
  assert.deepEqual(widgetPublishPayload("  filter  ", null), { topic: "filter", data: null });
  assert.deepEqual(widgetPublishPayload("t", undefined), { topic: "t", data: null });
  const big = "x".repeat(WIDGET_PUBLISH_PAYLOAD_MAX - 20);
  assert.equal(widgetPublishPayload("t", big)?.data, big);
});

test("widgetPublishPayload refuses an unbounded or unserializable payload", () => {
  assert.equal(widgetPublishPayload("t", "x".repeat(WIDGET_PUBLISH_PAYLOAD_MAX)), null);
  const cycle = {};
  cycle.self = cycle;
  assert.equal(widgetPublishPayload("t", cycle), null);
  assert.equal(widgetPublishPayload("t", { n: 1n }), null);
});

test("widgetPublishPayload refuses a missing, empty or oversized topic", () => {
  assert.equal(widgetPublishPayload(undefined, {}), null);
  assert.equal(widgetPublishPayload("", {}), null);
  assert.equal(widgetPublishPayload("   ", {}), null);
  assert.equal(widgetPublishPayload(42, {}), null);
  assert.equal(widgetPublishPayload("t".repeat(WIDGET_PUBLISH_TOPIC_MAX + 1), {}), null);
});