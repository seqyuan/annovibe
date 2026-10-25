import assert from "node:assert/strict";
import test from "node:test";

const { isLoadedSkillPath } = await import("./skills-path-guard.ts");

const skills = [
  { filePath: "/home/u/.pi/agent/skills/review/SKILL.md" },
  { filePath: "/repo/.agents/skills/deploy/SKILL.md" },
  { filePath: null },
  {},
];

const identity = (p) => p;

test("accepts a path returned by the skill loader", () => {
  assert.equal(isLoadedSkillPath("/home/u/.pi/agent/skills/review/SKILL.md", skills, identity), true);
  assert.equal(isLoadedSkillPath("/repo/.agents/skills/deploy/SKILL.md", skills, identity), true);
});

test("rejects anything outside the loaded set", () => {
  const lexical = (p) => p;
  assert.equal(isLoadedSkillPath("/etc/passwd", skills, lexical), false);
  assert.equal(isLoadedSkillPath("/home/u/.pi/agent/skills/other/SKILL.md", skills, lexical), false);
  // realpath resolves the traversal, so it can never equal a loaded skill file
  const resolving = (p) => (p.includes("..") ? "/etc/passwd" : p);
  assert.equal(isLoadedSkillPath("/repo/.agents/skills/deploy/../../../../etc/passwd", skills, resolving), false);
});

test("rejects empty input without touching the filesystem", () => {
  const boom = () => { throw new Error("realpath must not be called"); };
  assert.equal(isLoadedSkillPath("", skills, boom), false);
  assert.equal(isLoadedSkillPath("   ", skills, boom), false);
});

test("symlinked skill paths compare after realpath", () => {
  const aliases = new Map([
    ["/link/SKILL.md", "/real/skills/a/SKILL.md"],
    ["/real/skills/a/SKILL.md", "/real/skills/a/SKILL.md"],
  ]);
  const fakeRealPath = (p) => {
    const hit = aliases.get(p);
    if (!hit) throw new Error("ENOENT");
    return hit;
  };
  assert.equal(
    isLoadedSkillPath("/real/skills/a/SKILL.md", [{ filePath: "/link/SKILL.md" }], fakeRealPath),
    true,
  );
  assert.equal(
    isLoadedSkillPath("/link/SKILL.md", [{ filePath: "/real/skills/a/SKILL.md" }], fakeRealPath),
    true,
  );
});

test("symlink escape is rejected when the loader knows the real path", () => {
  const fakeRealPath = (p) => (p === "/skills/a/SKILL.md" ? "/skills/a/SKILL.md" : "/etc/passwd");
  assert.equal(isLoadedSkillPath("/skills/a/evil-link", [{ filePath: "/skills/a/SKILL.md" }], fakeRealPath), false);
});

test("windows separators are normalized", () => {
  const fakeRealPath = (p) => p.replace(/\\/g, "/");
  assert.equal(
    isLoadedSkillPath("C:\\repo\\.agents\\skills\\x\\SKILL.md", [{ filePath: "C:/repo/.agents/skills/x/SKILL.md" }], fakeRealPath),
    true,
  );
});
