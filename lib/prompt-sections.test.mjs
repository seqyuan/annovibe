import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const {
  measureSkillsSection,
  parsePromptSectionChars,
  totalPromptSectionChars,
  emptyPromptSectionChars,
  PROMPT_SECTION_KEYS,
} = await import("./prompt-sections.ts");

test("no skills marker means no split, never a wrong number", () => {
  for (const text of ["", "plain prompt", "<tools>\n- read\n</tools>", "<skills> unterminated"]) {
    const m = measureSkillsSection(text);
    assert.equal(m.skills, 0);
    assert.equal(m.tools, text.length);
  }
});

test("the skills block is measured with its wrapper, the rest stays in tools", () => {
  const skills = "<skills>\n<available_skills>\n  <skill>x</skill>\n</available_skills>\n</skills>";
  const text = `<tools>\n- read\n</tools>\n${skills}\n<cwd>/tmp</cwd>`;
  const m = measureSkillsSection(text);
  assert.equal(m.skills, skills.length);
  assert.equal(m.tools, text.length - skills.length);
  // The two halves must account for the whole blob — no characters invented or lost.
  assert.equal(m.skills + m.tools, text.length);
});

test("a closing tag before the opening one does not produce a negative length", () => {
  const m = measureSkillsSection("</skills> junk <skills> body </skills>");
  assert.ok(m.skills > 0);
  assert.ok(m.tools >= 0);
  assert.equal(m.skills + m.tools, "</skills> junk <skills> body </skills>".length);
});

test("non-string input degrades to zero instead of throwing", () => {
  for (const value of [null, undefined, 42, {}]) {
    assert.deepEqual(measureSkillsSection(value), { skills: 0, tools: 0 });
  }
});

test("wire projection: a missing field is not a measurement", () => {
  // An older server omits the object entirely, or sends an empty one. Both must
  // read as "no breakdown", never as four zeroes claiming an empty prompt.
  assert.equal(parsePromptSectionChars(undefined), null);
  assert.equal(parsePromptSectionChars(null), null);
  assert.equal(parsePromptSectionChars({}), null);
  assert.equal(parsePromptSectionChars("nope"), null);
});

test("wire projection: closed shape, non-negative integers only", () => {
  const ok = parsePromptSectionChars({ persona: 100, tools: 200, skills: 30, runtime: 40 });
  assert.deepEqual(ok, { persona: 100, tools: 200, skills: 30, runtime: 40 });
  assert.equal(totalPromptSectionChars(ok), 370);

  // Partial is fine (a section that does not exist yet), garbage is not.
  assert.deepEqual(parsePromptSectionChars({ persona: 5 }), { persona: 5, tools: 0, skills: 0, runtime: 0 });
  for (const bad of [-1, Number.NaN, Infinity, "12", null, {}]) {
    assert.equal(parsePromptSectionChars({ persona: bad }), null, `accepted ${String(bad)}`);
  }
});

test("zero sections are a real measurement of an empty prompt", () => {
  const zero = parsePromptSectionChars({ persona: 0, tools: 0, skills: 0, runtime: 0 });
  assert.deepEqual(zero, emptyPromptSectionChars());
  assert.equal(totalPromptSectionChars(zero), 0);
});

/**
 * Contract with the installed SDK: the `<skills>` wrapper this module splits on
 * is produced by pi's own section loop. Without this assertion an upstream
 * rename would silently degrade every breakdown to "no skills" — the split
 * would keep returning 0 and every other test here would still pass.
 */
test("pi still wraps the skills section in <skills> (upstream contract)", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = join(here, "..");
  const require = createRequire(join(root, "package.json"));
  let entry;
  try {
    entry = require.resolve("@earendil-works/pi-coding-agent/dist/core/system-prompt.js");
  } catch {
    return; // SDK not installed in this checkout — skip, never fail.
  }
  if (!existsSync(entry)) return;
  const mod = await import(entry);
  if (typeof mod.buildSystemPromptSections !== "function") return;
  const sections = mod.buildSystemPromptSections({
    selectedTools: ["read"],
    toolSnippets: { read: "Read a file." },
    cwd: "/tmp/annovibe-section-contract",
    contextFiles: [],
    skills: [{ name: "demo", description: "a demo skill", filePath: "/tmp/demo/SKILL.md" }],
  });
  assert.ok(sections.skills, "pi no longer emits a `skills` section — update measureSkillsSection");
  assert.match(sections.skills, /^<skills>\n/);
  assert.match(sections.skills, /\n<\/skills>$/);
  // And the marker must be findable by the splitter on the rendered form.
  const rendered = Object.values(sections).join("\n\n");
  assert.ok(measureSkillsSection(rendered).skills > 0);
  // Sanity: the source still builds the wrapper from the section name.
  const source = readFileSync(entry, "utf8");
  assert.match(source, /`<\$\{name\}>\\n\$\{content\}\\n<\/\$\{name\}>`/);
});

test("the key list and the empty shape agree", () => {
  assert.deepEqual(Object.keys(emptyPromptSectionChars()), [...PROMPT_SECTION_KEYS]);
});
