/**
 * System-prompt section measurement (pure, unit-tested).
 *
 * pi's `get_state` only reports `{ percent, contextWindow, tokens }` — it has no
 * per-section token accounting. But Annovibe **composes the prompt itself**
 * (`buildFinalBaseSystemPrompt` in `lib/rpc-manager.ts`), so the character count
 * of every part it contributes is known exactly at compose time. No new data
 * from pi is required; this module is the vocabulary for that side-channel.
 *
 * Two honesty rules, both load-bearing:
 *
 * 1. **Characters are exact, tokens are not.** Every consumer converts with
 *    `chars / 4` and must label the result estimated. The exact char count is
 *    carried alongside so the UI can show the real number on hover instead of
 *    implying the token figure is measured.
 * 2. **The skills split is guarded, never guessed.** pi builds its prompt as
 *    named sections wrapped `<name>…</name>` (`buildSystemPromptSections`), so
 *    `<skills>` is structural. If the marker is absent — older pi, a custom
 *    preamble, no skills loaded — the split returns 0 and the whole blob stays
 *    in `tools`. A missing marker must never produce a *wrong* number, and it
 *    must never throw. `lib/prompt-sections.test.mjs` pins the marker against
 *    the installed SDK so an upstream rename is noticed rather than silently
 *    degrading to "no skills" for ever.
 */

/** Exact character counts of the parts Annovibe can attribute. */
export interface PromptSectionChars {
  /** SOUL + HARNESS + MEMORY blocks, including their wrappers. */
  persona: number;
  /** pi's rendered prompt minus the skills section (tools, rules, docs, project context…). */
  tools: number;
  /** pi's `<skills>` section, wrapper included. 0 when the marker is absent. */
  skills: number;
  /** Sections Annovibe appends after the base: widget capability/guidelines, plot, kernel, IM. */
  runtime: number;
}

export const PROMPT_SECTION_KEYS = ["persona", "tools", "skills", "runtime"] as const;

export function emptyPromptSectionChars(): PromptSectionChars {
  return { persona: 0, tools: 0, skills: 0, runtime: 0 };
}

/**
 * Split pi's rendered prompt into "skills" and "everything else".
 *
 * The wrapper is emitted by pi's own section loop, so matching the outer
 * `<skills>` … `</skills>` pair is reading structure, not scraping prose. The
 * closing tag is searched **after** the opening one; an unterminated block is
 * treated as absent (return 0) rather than swallowing the rest of the prompt.
 */
export function measureSkillsSection(piPrompt: string): { skills: number; tools: number } {
  const text = typeof piPrompt === "string" ? piPrompt : "";
  const open = text.indexOf("<skills>");
  const close = open === -1 ? -1 : text.indexOf("</skills>", open);
  if (open === -1 || close === -1) return { skills: 0, tools: text.length };
  const end = close + "</skills>".length;
  return { skills: end - open, tools: text.length - (end - open) };
}

/**
 * Wire projection: accept only a closed shape of four non-negative integers.
 *
 * `get_state` is polled, and an older server omits the field entirely — that
 * must read as "no breakdown available" (null), never as four zeroes claiming
 * an empty prompt. Same rule as `parseSubagentCeilingSnapshot`: a missing field
 * is not a measurement.
 */
export function parsePromptSectionChars(value: unknown): PromptSectionChars | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const out = emptyPromptSectionChars();
  let sawAny = false;
  for (const key of PROMPT_SECTION_KEYS) {
    const raw = record[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
    out[key] = Math.round(raw);
    sawAny = true;
  }
  return sawAny ? out : null;
}

/** Total characters across every attributed section. */
export function totalPromptSectionChars(sections: PromptSectionChars): number {
  return sections.persona + sections.tools + sections.skills + sections.runtime;
}
