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
import type { PromptSectionChars } from "./prompt-sections";

export interface SystemPromptBox {
  /** pi's own rendered prompt, captured when the session starts. */
  base: string;
  /**
   * Builds Annovibe's prompt for one turn from pi's freshly rendered prompt.
   * Using the per-turn base is what keeps the tool section in sync after
   * `set_tools`: the startup snapshot goes stale, and the model then writes
   * native tool-call markup as plain text instead of calling the tool.
   */
  compose?: (basePrompt: string) => string | null;
  /** The user message of the current turn (drives message-specific guidelines). */
  message?: string;
  /**
   * Current active tool names. pi syncs `systemPromptOptions.selectedTools`
   * from the live loadout only *after* `before_agent_start` handlers run, so
   * the rendered `event.systemPrompt` lags behind `set_tools()`. We align it
   * ourselves before rendering.
   */
  getActiveToolNames?: () => string[];
  /** Last composed prompt; reported by `get_state`. */
  override: string | null;
  /**
   * Exact character counts of the parts of `override` we can attribute,
   * recorded by the same compose call that produced it (never a startup
   * snapshot). `null` until the first composition. Reported by `get_state` so
   * the context panel can show a real breakdown instead of one lump estimate.
   */
  sections?: PromptSectionChars | null;
}

const BOX_KEY = Symbol.for("annovibe.systemPromptBox");

export function createSystemPromptBox(): SystemPromptBox {
  return { base: "", override: null, sections: null };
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
    pi.on("before_agent_start", (event) => {
      const activeTools = box.getActiveToolNames?.();
      if (activeTools) {
        // Mutating the options makes pi treat this as an explicit handler edit
        // and re-render `event.systemPrompt` with the current tool set.
        event.systemPromptOptions.selectedTools = activeTools;
      }
      const prompt = box.compose ? box.compose(event.systemPrompt) : box.override;
      if (!prompt) return undefined;
      box.override = prompt;
      return { systemPrompt: prompt };
    });
  };
}
