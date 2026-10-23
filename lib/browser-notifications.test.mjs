import assert from "node:assert/strict";
import test from "node:test";

const { shouldShowBrowserNotification } = await import("./browser-notifications.ts");

test("notifies only when the document is hidden or unfocused", () => {
  assert.equal(shouldShowBrowserNotification({ visibilityState: "hidden", hasFocus: true }), true);
  assert.equal(shouldShowBrowserNotification({ visibilityState: "visible", hasFocus: false }), true);
  assert.equal(shouldShowBrowserNotification({ visibilityState: "visible", hasFocus: true }), false);
});
