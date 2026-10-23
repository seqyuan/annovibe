import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  annotateSkillsWithInstallInfo,
  getGlobalSkillsLockPath,
  getProjectSkillsLockPaths,
} = await import("./skill-lock.ts");

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function makeSkill(name, filePath, scope) {
  return {
    name,
    description: `${name} description`,
    filePath,
    baseDir: filePath.slice(0, -"/SKILL.md".length),
    disableModelInvocation: false,
    sourceInfo: { source: "local", scope },
  };
}

function makeLayout() {
  const root = mkdtempSync(join(tmpdir(), "annovibe-skill-lock-"));
  const home = join(root, "home");
  const cwd = join(root, "project");
  const agentDir = join(home, ".pi", "agent");
  const globalLockPath = join(home, ".agents", ".skill-lock.json");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  return { root, home, cwd, agentDir, globalLockPath };
}

test("resolves the CLI global lock location", () => {
  assert.equal(
    getGlobalSkillsLockPath({ homeDir: "/home/test", xdgStateHome: undefined }),
    join("/home/test", ".agents", ".skill-lock.json"),
  );
  assert.equal(
    getGlobalSkillsLockPath({ homeDir: "/home/test", xdgStateHome: "/state" }),
    join("/state", "skills", ".skill-lock.json"),
  );
});

test("reads the project lock from skills-lock.json, then .agents", () => {
  assert.deepEqual(getProjectSkillsLockPaths("/repo"), [
    join("/repo", "skills-lock.json"),
    join("/repo", ".agents", ".skill-lock.json"),
  ]);
});

test("annotates global and project skills only within their own scope", () => {
  const { root, home, cwd, agentDir, globalLockPath } = makeLayout();
  try {
    const globalSkill = join(agentDir, "skills", "edge-tts", "SKILL.md");
    const agentsGlobalSkill = join(home, ".agents", "skills", "gzh-design", "SKILL.md");
    const projectSkill = join(cwd, ".pi", "skills", "find-skills", "SKILL.md");
    const agentsProjectSkill = join(cwd, ".agents", "skills", "local-skill", "SKILL.md");
    const manualSkill = join(agentDir, "skills", "manual", "SKILL.md");

    for (const path of [globalSkill, agentsGlobalSkill, projectSkill, agentsProjectSkill, manualSkill]) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "---\nname: test\n---\n", "utf8");
    }

    writeJson(globalLockPath, {
      version: 3,
      skills: {
        "edge-tts": {
          source: "https://github.com/aahl/skills.git",
          sourceType: "github",
          skillPath: "skills/edge-tts/SKILL.md",
          skillFolderHash: "global-version",
        },
        "gzh-design": {
          source: "owner/repo",
          sourceType: "github",
          skillPath: "skills/gzh-design/SKILL.md",
          skillFolderHash: "agents-version",
        },
      },
    });
    writeJson(join(cwd, "skills-lock.json"), {
      version: 1,
      skills: {
        "find-skills": {
          source: "vercel-labs/skills",
          sourceType: "github",
          skillPath: "skills/find-skills/SKILL.md",
          computedHash: "project-version",
        },
        "local-skill": {
          source: "owner/local",
          sourceType: "github",
          computedHash: "local-version",
        },
      },
    });

    const annotated = annotateSkillsWithInstallInfo(
      [
        makeSkill("edge-tts", globalSkill, "user"),
        makeSkill("gzh-design", agentsGlobalSkill, "user"),
        makeSkill("find-skills", projectSkill, "project"),
        makeSkill("local-skill", agentsProjectSkill, "project"),
        makeSkill("manual", manualSkill, "user"),
      ],
      {
        cwd,
        agentDir,
        homeDir: home,
        globalLockPath,
        projectLockPath: join(cwd, "skills-lock.json"),
      },
    );

    assert.equal(annotated[0].install.scope, "global");
    assert.equal(annotated[0].install.source, "aahl/skills");
    assert.equal(annotated[0].install.versionHash, "global-version");
    assert.equal(annotated[0].install.canCheckForUpdates, true);
    assert.equal(annotated[0].install.skillsShUrl, "https://skills.sh/aahl/skills/edge-tts");

    assert.equal(annotated[1].install.scope, "global");
    assert.equal(annotated[1].install.versionHash, "agents-version");

    assert.equal(annotated[2].install.scope, "project");
    assert.equal(annotated[2].install.versionHash, "project-version");
    assert.equal(annotated[2].install.canCheckForUpdates, true);

    assert.equal(annotated[3].install.scope, "project");
    assert.equal(annotated[3].install.versionHash, "local-version");

    assert.equal(annotated[4].install, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("falls back to .agents/.skill-lock.json for project installs", () => {
  const { root, home, cwd, agentDir, globalLockPath } = makeLayout();
  try {
    const skillPath = join(cwd, ".pi", "skills", "fallback", "SKILL.md");
    mkdirSync(join(skillPath, ".."), { recursive: true });
    writeFileSync(skillPath, "---\nname: fallback\n---\n", "utf8");
    writeJson(join(cwd, ".agents", ".skill-lock.json"), {
      version: 1,
      skills: {
        fallback: {
          source: "owner/repo",
          sourceType: "github",
          skillPath: "skills/fallback/SKILL.md",
          computedHash: "fallback-hash",
        },
      },
    });

    const [skill] = annotateSkillsWithInstallInfo([makeSkill("fallback", skillPath, "project")], {
      cwd,
      agentDir,
      homeDir: home,
      globalLockPath,
    });

    assert.equal(skill.install.scope, "project");
    assert.equal(skill.install.versionHash, "fallback-hash");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tolerates missing and malformed lock files", () => {
  const { root, home, cwd, agentDir } = makeLayout();
  try {
    const skillPath = join(agentDir, "skills", "manual", "SKILL.md");
    mkdirSync(join(skillPath, ".."), { recursive: true });
    writeFileSync(skillPath, "---\nname: manual\n---\n", "utf8");

    const missing = annotateSkillsWithInstallInfo([makeSkill("manual", skillPath, "user")], {
      cwd,
      agentDir,
      homeDir: home,
      globalLockPath: join(home, "nope.json"),
      projectLockPath: join(cwd, "nope-lock.json"),
    });
    assert.equal(missing[0].install, undefined);

    const badLock = join(home, "bad.json");
    writeFileSync(badLock, "{ not json", "utf8");
    const malformed = annotateSkillsWithInstallInfo([makeSkill("manual", skillPath, "user")], {
      cwd,
      agentDir,
      homeDir: home,
      globalLockPath: badLock,
      projectLockPath: join(cwd, "nope-lock.json"),
    });
    assert.equal(malformed[0].install, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("marks entries without a comparable hash as not checkable", () => {
  const { root, home, cwd, agentDir, globalLockPath } = makeLayout();
  try {
    const skillPath = join(agentDir, "skills", "one", "SKILL.md");
    mkdirSync(join(skillPath, ".."), { recursive: true });
    writeFileSync(skillPath, "---\nname: one\n---\n", "utf8");
    writeJson(globalLockPath, {
      version: 3,
      skills: {
        one: { source: "owner/repo", sourceType: "github", skillPath: "skills/one/SKILL.md" },
      },
    });

    const [skill] = annotateSkillsWithInstallInfo([makeSkill("one", skillPath, "user")], {
      cwd,
      agentDir,
      homeDir: home,
      globalLockPath,
      projectLockPath: join(cwd, "nope.json"),
    });

    assert.equal(skill.install.canCheckForUpdates, false);
    assert.equal(skill.install.versionHash, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
