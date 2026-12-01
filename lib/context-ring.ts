/**
 * Context-ring geometry + pressure semantics (pure, unit-tested).
 *
 * One decision table for the composer context ring (`components/ContextRing.tsx`):
 * - thresholds are annovibe's own **70 / 90** (strictly greater), NOT ennote's
 *   85 / 95 — they share semantics with the old top-bar readout and the
 *   compaction/fork suggestions; do not drift them silently.
 * - `percent === null` means "pi has not reported usage": the ring must render
 *   **no fill** (a 0% arc would claim an empty budget nobody reported — the
 *   0.8.203 "status word pretending to be a fact" lesson). The trigger still
 *   renders, because the panel also carries thinking level and compaction.
 */

export const CONTEXT_RING_WARN_PERCENT = 70;
export const CONTEXT_RING_CRITICAL_PERCENT = 90;

export type ContextRingPressure = "normal" | "warn" | "critical";

/** Strictly-greater thresholds, matching the old TopBarSessionStats colors. */
export function contextRingPressure(percent: number | null): ContextRingPressure {
  if (percent === null || !Number.isFinite(percent)) return "normal";
  if (percent > CONTEXT_RING_CRITICAL_PERCENT) return "critical";
  if (percent > CONTEXT_RING_WARN_PERCENT) return "warn";
  return "normal";
}

/** Clamp to 0..100; null/NaN stays null (no fill). */
export function clampRingPercent(percent: number | null): number | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, percent));
}

/**
 * SVG stroke-dasharray for the fill arc. `null` percent → zero-length fill
 * (track only). The gap is always the full circumference so the arc never
 * wraps past 100%.
 */
export function ringDasharray(percent: number | null, circumference: number): string {
  const pct = clampRingPercent(percent);
  const fill = pct === null ? 0 : (circumference * pct) / 100;
  return `${fill} ${circumference}`;
}

/** Glance label: `37%`, or `—` when usage is unknown (never `0%` for null). */
export function ringPercentLabel(percent: number | null): string {
  const pct = clampRingPercent(percent);
  return pct === null ? "—" : `${Math.round(pct)}%`;
}

/** Status colors, one source. Semantic status colors, not theme accents. */
export const CONTEXT_RING_COLORS: Record<ContextRingPressure, string> = {
  normal: "var(--accent)",
  warn: "rgba(234,179,8,0.95)",
  critical: "#ef4444",
};