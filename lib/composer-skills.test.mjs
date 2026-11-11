import assert from "node:assert/strict";
import test from "node:test";

const {
  buildPromptWithSkill,
  isSkillCommand,
  stripPromptSkillPrefix,
} = await import("./composer-skills.ts");

const gzh = { command: "/skill:gzh-design", label: "/skill:gzh-design" };

test("no skill means the text is returned verbatim: no trim, no newline", () => {
  for (const text of ["", "  keep my padding  ", "line one\nline two\n", "/compact"]) {
    assert.equal(buildPromptWithSkill(text, null), text);
  }
});

test("a skill becomes a command line, a blank line, then the trimmed body", () => {
  assert.equal(
    buildPromptWithSkill("  帮我看下这批数据  ", gzh),
    "/skill:gzh-design\n\n帮我看下这批数据",
  );
  assert.equal(buildPromptWithSkill("body", gzh), "/skill:gzh-design\n\nbody");
});

test("a blank body sends only the command, with no trailing blank line", () => {
  for (const text of ["", "   ", "\n\t\n"]) {
    const prompt = buildPromptWithSkill(text, gzh);
    assert.equal(prompt, "/skill:gzh-design");
    assert.equal(prompt.endsWith("\n"), false);
  }
});

test("stripPromptSkillPrefix removes exactly the composed prefix and nothing else", () => {
  assert.equal(stripPromptSkillPrefix("/skill:gzh-design\n\nbody", gzh), "body");
  assert.equal(stripPromptSkillPrefix("/skill:gzh-design\n\nbody\n\n[Current file: `a.ts`]", gzh), "body\n\n[Current file: `a.ts`]");
  // Mid-text occurrences are not a prefix: quoted text must survive untouched.
  assert.equal(stripPromptSkillPrefix("keep /skill:gzh-design here", gzh), "keep /skill:gzh-design here");
  // A different skill's command is not this skill's prefix.
  assert.equal(stripPromptSkillPrefix("/skill:other\n\nbody", gzh), "/skill:other\n\nbody");
  // No skill at all: unchanged.
  assert.equal(stripPromptSkillPrefix("  as is  ", null), "  as is  ");
});

test("stripPromptSkillPrefix inverts buildPromptWithSkill for every body shape", () => {
  // Blank bodies composed the command alone, so the chip (not the text) carries it.
  for (const text of ["", "   ", "\n\t\n"]) {
    assert.equal(stripPromptSkillPrefix(buildPromptWithSkill(text, gzh), gzh), "");
  }
  for (const text of ["body", "  body  ", "line one\nline two"]) {
    assert.equal(stripPromptSkillPrefix(buildPromptWithSkill(text, gzh), gzh), text.trim());
  }
  // Round trip without a skill is the identity.
  assert.equal(stripPromptSkillPrefix(buildPromptWithSkill("  x  ", null), null), "  x  ");
});

test("isSkillCommand matches the /skill: prefix only", () => {
  assert.equal(isSkillCommand("/skill:gzh-design"), true);
  assert.equal(isSkillCommand("/skill:"), true);
  assert.equal(isSkillCommand("/compact"), false);
  assert.equal(isSkillCommand("/skills"), false);
  assert.equal(isSkillCommand("skill:gzh-design"), false);
});
