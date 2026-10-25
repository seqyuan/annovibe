/**
 * Per-session system-prompt replacement.
 *
 * Annovibe composes its own system prompt (SOUL/HARNESS/MEMORY + pi's generated
 * prompt + runtime sections such as widget/plot/kernel state). Up to pi 0.84
 * that was applied by mutating `session.agent.state.systemPrompt` and the
 * private `_baseSystemPrompt` field. pi 1.4 makes `agent.state.systemPrompt` a
 * getter-only property and builds the prompt from private options, so the
 * mutation throws.
 *
 * The supported replacement is a `before_agent_start` handler returning
 * `{ systemPrompt }` (pi sets `forceSystemPrompt` from it for that turn). The
 * box below is the hand-off between `rpc-manager` (which computes the text) and
 * this extension (which applies it), keyed on the session object so both sides
 * find the same instance.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface SystemPromptBox {
  /** pi's own rendered prompt, captured when the session starts. */
  base: string;
  /** Annovibe's replacement for the run; null keeps pi's prompt. */
  override: string | null;
}

const BOX_KEY = Symbol.for("annovibe.systemPromptBox");

export function createSystemPromptBox(): SystemPromptBox {
  return { base: "", override: null };
}

export function attachSystemPromptBox(target: object, box: SystemPromptBox): void {
  Object.defineProperty(target, BOX_KEY, {
    value: box,
    configurable: true,
    enumerable: false,
    writable: false,
  });
}

export function getSystemPromptBox(target: object): SystemPromptBox | undefined {
  return (target as { [BOX_KEY]?: SystemPromptBox })[BOX_KEY];
}

/** Inline extension factory: apply the box override for every agent run. */
export function registerAnnovibeSystemPromptExtension(box: SystemPromptBox) {
  return (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", () => {
      const prompt = box.override;
      return prompt ? { systemPrompt: prompt } : undefined;
    });
  };
}
