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