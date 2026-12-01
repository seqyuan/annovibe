/**
 * Session-level context **budget** (pure, unit-tested).
 *
 * A budget is not a context window. It says "compact earlier than the model's
 * real limit", which is the only safe direction: pi's `shouldCompact()` and
 * `getContextUsage()` both read `model.contextWindow`, so lowering it makes the
 * ring read higher and auto-compaction fire sooner — both true statements about
 * a smaller working set.
 *
 * **Only shrink, never grow.** Setting a 128K model to 1M would render a
 * harmless-looking 12% while the request dies provider-side on context length.
 * That is the 0.8.203 "a status word pretending to be a fact" failure, so the
 * clamp is `min(requested, modelWindow)` and it lives here, in one place.
 *
 * Relative tiers rather than fixed 300K/600K/1M: a fixed absolute tier is a
 * shrink on Gemini and a lie on DeepSeek. See
 * `docs/reviews/2026-12-01-ui-review-and-context-ring.md` §6.3.
 */

/** Fractions of the model's declared window. 1 = follow the model (no override). */
export const CONTEXT_BUDGET_TIERS = [1, 0.5, 0.25] as const;
export type ContextBudgetTier = (typeof CONTEXT_BUDGET_TIERS)[number];

/**
 * Floor for a session budget — **measured, not chosen**.
 *
 * Shrinking `contextWindow` does not only move the compaction threshold: pi-ai's
 * `clampMaxTokensToContext()` derives the **reply** budget from the same window
 * (`room = contextWindow - input - max(4096, input*0.15)`, floored at 1). A live
 * run with a 4096 budget and ~939 input tokens produced `max_tokens: 1` and an
 * assistant message with `stopReason: "length"` — the answer was truncated to a
 * single token. No unit test or state probe can see that; only a real model call.
 *
 * So the floor must leave room for pi's fixed 4096-token safety margin, its
 * compaction reserve (16384 by default) and a usable answer. 32768 clears all
 * three. Requests below it are raised to it, and a floor at or above the model's
 * window means "no override" (the clamp returns null), which is the safe answer
 * for a small-window model.
 */
export const MIN_CONTEXT_BUDGET = 32768;

/**
 * Normalize a requested budget against the model's declared window.
 *
 * Returns `null` for "follow the model" — an absent, non-numeric, non-positive
 * or >= window request. `null` and a number are different states and must not
 * collapse: `null` means no override exists, a number means one does.
 *
 * A model with an unknown window (`<= 0`) can never take an override: there is
 * nothing to clamp against, and inventing a ceiling would be the exact lie this
 * module exists to prevent.
 */
export function clampContextBudget(requested: unknown, modelWindow: unknown): number | null {
  const window = typeof modelWindow === "number" && Number.isFinite(modelWindow) ? Math.floor(modelWindow) : 0;
  if (window <= 0) return null;
  if (typeof requested !== "number" || !Number.isFinite(requested)) return null;
  const value = Math.floor(requested);
  if (value <= 0 || value >= window) return null;
  const floored = Math.max(MIN_CONTEXT_BUDGET, value);
  // Raising to the floor must never produce an override at or above the window:
  // that would be a second spelling of "no override" AND a window too small to
  // answer in. On a small-window model the honest answer is "follow the model".
  return floored >= window ? null : floored;
}

/**
 * Resolve a relative tier to an absolute budget.
 *
 * Tier 1 is always `null` (follow the model) — it must not produce a number
 * equal to the window, or "no override" and "override at 100%" would become two
 * spellings of one state.
 */
export function budgetForTier(tier: unknown, modelWindow: unknown): number | null {
  if (typeof tier !== "number" || !Number.isFinite(tier)) return null;
  if (!(CONTEXT_BUDGET_TIERS as readonly number[]).includes(tier)) return null;
  if (tier === 1) return null;
  const window = typeof modelWindow === "number" && Number.isFinite(modelWindow) ? Math.floor(modelWindow) : 0;
  if (window <= 0) return null;
  return clampContextBudget(Math.floor(window * tier), window);
}

/** The window a session actually works with: the override when there is one. */
export function effectiveContextWindow(modelWindow: number, budget: number | null): number {
  const window = Number.isFinite(modelWindow) ? Math.floor(modelWindow) : 0;
  if (window <= 0) return 0;
  const clamped = clampContextBudget(budget, window);
  return clamped ?? window;
}

/**
 * Clone `model` with the budget applied, or return it untouched.
 *
 * **Clone, never mutate.** `modelRuntime.getModel()` hands out a shared catalog
 * object; writing `contextWindow` on it would change the window for every other
 * session using that model — turning a per-session knob into a global one.
 * Returning the original when there is no override keeps the no-budget path
 * byte-identical to today's behaviour.
 */
export function withContextBudget<T extends { contextWindow?: number }>(model: T, budget: number | null): T {
  const clamped = clampContextBudget(budget, model?.contextWindow);
  if (clamped === null) return model;
  return { ...model, contextWindow: clamped };
}

/** Wire projection for `get_state`: a number or null, nothing else. */
export function parseContextBudget(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

/**
 * Invalid `set_context_budget` input — a domain answer (422), not a 500.
 *
 * The message is a fixed, actionable string: it never echoes the caller's value
 * or any path, so it is safe to `expose` to the browser.
 */
export class ContextBudgetError extends Error {
  readonly code = "CONTEXT_BUDGET_INVALID";
  readonly status = 422;
  constructor() {
    super("上下文预算必须是正整数（tokens），或 null 表示跟随模型");
    this.name = "ContextBudgetError";
  }
}
