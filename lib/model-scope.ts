/**
 * `enabledModels` scoping for the web model selector.
 *
 * pi's setting uses the same syntax as the `--models` CLI flag:
 *   - glob patterns against `provider/modelId` or a bare `modelId`
 *   - fuzzy (subsequence) matching for non-glob patterns
 *   - an optional `:thinkingLevel` suffix (`anthropic/*:high`)
 *
 * pi 0.80.2 does not export the SDK resolver yet, so this module implements
 * the subset the UI needs. Keep it pure: server routes and tests both use it.
 * After the 0.84 upgrade, delegate to `resolveModelScopeWithDiagnostics()`.
 */

import { THINKING_LEVELS, type ThinkingLevel } from "./thinking-levels.ts";

/** 这里只用 pi 的档位名；单一来源在 `lib/thinking-levels.ts`，不要再手写一遍。 */
type ScopeThinkingLevel = ThinkingLevel;

const THINKING_LEVEL_SUFFIXES: ReadonlySet<string> = new Set(THINKING_LEVELS);

export interface ScopeModel {
  provider: string;
  id: string;
}

export interface ModelScopeResult<T extends ScopeModel> {
  visible: T[];
  /** `provider:modelId` → thinking level pinned with a `:level` suffix. */
  thinkingLevelPins: Record<string, string>;
  /** Patterns that matched nothing, e.g. a typo in settings.json. */
  warnings: string[];
}

function hasGlob(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (const char of pattern) {
    if (char === "*") out += ".*";
    else if (char === "?") out += ".";
    else out += escapeRegExp(char);
  }
  return new RegExp(`${out}$`, "i");
}

/** True when every character of `needle` appears in `haystack` in order. */
export function isSubsequence(haystack: string, needle: string): boolean {
  if (!needle) return true;
  let cursor = 0;
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1;
    if (cursor === needle.length) return true;
  }
  return false;
}

interface ParsedPattern {
  raw: string;
  base: string;
  thinkingLevel: ScopeThinkingLevel | null;
}

function parsePattern(raw: string): ParsedPattern {
  const trimmed = raw.trim();
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0) {
    const suffix = trimmed.slice(colon + 1) as ScopeThinkingLevel;
    if (THINKING_LEVEL_SUFFIXES.has(suffix)) {
      return { raw: trimmed, base: trimmed.slice(0, colon), thinkingLevel: suffix };
    }
  }
  return { raw: trimmed, base: trimmed, thinkingLevel: null };
}

function matchesPattern(model: ScopeModel, base: string): boolean {
  const qualified = `${model.provider}/${model.id}`;
  const lowered = base.toLowerCase();

  if (hasGlob(base)) {
    const regex = globToRegExp(base);
    return regex.test(qualified) || regex.test(model.id);
  }

  if (qualified.toLowerCase() === lowered || model.id.toLowerCase() === lowered) {
    return true;
  }

  // Non-glob patterns are fuzzy in pi: `sonnet` should find `claude-sonnet-4`.
  return isSubsequence(qualified.toLowerCase(), lowered)
    || isSubsequence(model.id.toLowerCase(), lowered);
}

/**
 * Resolve the visible model list for `patterns`.
 *
 * Falls back to every available model when no patterns are configured or when
 * the patterns resolve to nothing, so a stale/typo'd setting can never leave
 * the selector empty. Unmatched patterns are reported as warnings.
 */
export function resolveModelScope<T extends ScopeModel>(
  models: readonly T[],
  patterns: readonly string[] | undefined,
): ModelScopeResult<T> {
  const cleaned = (patterns ?? []).map((pattern) => pattern.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return { visible: [...models], thinkingLevelPins: {}, warnings: [] };
  }

  const matchedKeys = new Set<string>();
  const thinkingLevelPins: Record<string, string> = {};
  const warnings: string[] = [];

  for (const raw of cleaned) {
    const pattern = parsePattern(raw);
    if (!pattern.base) {
      warnings.push(`Invalid enabledModels pattern: "${raw}"`);
      continue;
    }

    let matched = 0;
    for (const model of models) {
      if (!matchesPattern(model, pattern.base)) continue;
      matched += 1;
      const key = `${model.provider}:${model.id}`;
      matchedKeys.add(key);
      if (pattern.thinkingLevel) thinkingLevelPins[key] = pattern.thinkingLevel;
    }

    if (matched === 0) {
      warnings.push(`enabledModels pattern matched no model: "${raw}"`);
    }
  }

  if (matchedKeys.size === 0) {
    return { visible: [...models], thinkingLevelPins: {}, warnings };
  }

  return {
    visible: models.filter((model) => matchedKeys.has(`${model.provider}:${model.id}`)),
    thinkingLevelPins,
    warnings,
  };
}
