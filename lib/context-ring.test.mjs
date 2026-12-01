import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTEXT_RING_WARN_PERCENT,
  CONTEXT_RING_CRITICAL_PERCENT,
  contextRingPressure,
  clampRingPercent,
  ringDasharray,
  ringPercentLabel,
} from "./context-ring.ts";

test("thresholds are annovibe's 70/90, not ennote's 85/95", () => {
  assert.equal(CONTEXT_RING_WARN_PERCENT, 70);
  assert.equal(CONTEXT_RING_CRITICAL_PERCENT, 90);
});

test("pressure is strictly-greater at the boundaries", () => {
  assert.equal(contextRingPressure(70), "normal");
  assert.equal(contextRingPressure(70.01), "warn");
  assert.equal(contextRingPressure(90), "warn");
  assert.equal(contextRingPressure(90.01), "critical");
  assert.equal(contextRingPressure(100), "critical");
  assert.equal(contextRingPressure(0), "normal");
});

test("null percent is normal pressure, never a claimed empty budget", () => {
  assert.equal(contextRingPressure(null), "normal");
  assert.equal(contextRingPressure(Number.NaN), "normal");
});

test("clamp keeps the arc inside 0..100", () => {
  assert.equal(clampRingPercent(-5), 0);
  assert.equal(clampRingPercent(150), 100);
  assert.equal(clampRingPercent(37.4), 37.4);
  assert.equal(clampRingPercent(null), null);
});

test("dasharray: null fills nothing, 50% fills half, gap is always full circumference", () => {
  const C = 34.5575; // 2π·5.5
  assert.equal(ringDasharray(null, C), `0 ${C}`);
  assert.equal(ringDasharray(50, C), `${C / 2} ${C}`);
  assert.equal(ringDasharray(100, C), `${C} ${C}`);
  assert.equal(ringDasharray(150, C), `${C} ${C}`);
});

test("percent label: null is an em dash, never 0%", () => {
  assert.equal(ringPercentLabel(null), "—");
  assert.equal(ringPercentLabel(37.4), "37%");
  assert.equal(ringPercentLabel(0), "0%"); // a real reported zero is a real zero
  assert.equal(ringPercentLabel(99.6), "100%");
});
/**
 * The hover channel's third path: leave the trigger, then come BACK inside the
 * 400ms grace. `handleTriggerEnter` used to `return` early whenever `open` was
 * true, leaving the armed close timer running — it fired and closed the panel
 * while the pointer sat on the trigger, and `mouseenter` does not fire again, so
 * the panel could only be reopened by leaving and re-entering. Replaying the
 * real callbacks confirmed it (arm open → preview → arm close → close fires,
 * open=false). The browser smoke only covers hover-open and click-pin, so this
 * source guard is the cheap half; the rendered half is a `smoke:ui` check.
 */
test("re-entering the trigger inside the close grace cancels the close", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../components/ContextRing.tsx", import.meta.url), "utf8");
  const start = source.indexOf("const handleTriggerEnter");
  assert.ok(start >= 0, "handleTriggerEnter 没找到（rename 了？同步更新这条断言）");
  const body = source.slice(start, source.indexOf("const scheduleHoverClose", start));
  // The early-return branch must clear the close timer before returning.
  const openBranch = body.slice(body.indexOf("if (open)"), body.indexOf("clearTimers();"));
  assert.match(
    openBranch,
    /clearTimeout\(closeTimerRef\.current\)/,
    "hover 回移分支没清关闭定时器：面板会在指针停在触发钮上时被关掉",
  );
});

/**
 * `composerLevelsFor(null)` returns all seven levels for a model that never
 * declared any, so without the availability hint the panel offers `high` and pi
 * silently clamps it. The hint moved here with thinking itself (0.8.224); losing
 * it again would leave `lib/thinking-hints.ts` a dead module and the UI claiming
 * a capability it does not know about.
 */
test("the ring panel renders the thinking availability hint", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../components/ContextBreakdown.tsx", import.meta.url), "utf8");
  assert.match(source, /describeThinkingAvailability\(thinking\.availableLevels\)/);
  assert.match(source, /data-thinking-availability-hint=\{thinkingAvailability\.kind\}/);
});
