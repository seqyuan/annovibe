import assert from "node:assert/strict";
import test from "node:test";

const {
  buildSkillUpdateArgs,
  checkSkillUpdate,
  checkSkillUpdates,
  compareVersionHash,
  skillUpdateKey,
} = await import("./skill-updates.ts");

function install(overrides = {}) {
  return {
    package: "owner/repo@example-skill",
    scope: "global",
    source: "owner/repo",
    sourceType: "github",
    skillsShUrl: "https://skills.sh/owner/repo/example-skill",
    skillPath: "skills/example-skill/SKILL.md",
    versionHash: "current-hash",
    canCheckForUpdates: true,
    ...overrides,
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("builds npx args for global and project updates", () => {
  assert.deepEqual(buildSkillUpdateArgs(install()), [
    "--yes",
    "skills",
    "add",
    "owner/repo/skills/example-skill",
    "--skill",
    "example-skill",
    "-y",
    "--agent",
    "pi",
    "-g",
  ]);

  assert.deepEqual(
    buildSkillUpdateArgs(
      install({
        scope: "project",
        ref: "release/1",
        skillPath: "skills/example-skill/SKILL.md",
      }),
    ),
    [
      "--yes",
      "skills",
      "add",
      "owner/repo/skills/example-skill#release%2F1",
      "--skill",
      "example-skill",
      "-y",
      "--agent",
      "pi",
    ],
  );
});

test("handles root-level skill paths", () => {
  assert.deepEqual(buildSkillUpdateArgs(install({ skillPath: "SKILL.md" })), [
    "--yes",
    "skills",
    "add",
    "owner/repo",
    "--skill",
    "example-skill",
    "-y",
    "--agent",
    "pi",
    "-g",
  ]);
});

test("compares hashes case-insensitively and treats missing values as unknown", () => {
  assert.equal(compareVersionHash("ABC", "abc"), "up-to-date");
  assert.equal(compareVersionHash("abc", "def"), "update-available");
  assert.equal(compareVersionHash(undefined, "def"), "unknown");
  assert.equal(compareVersionHash("abc", ""), "unknown");
  assert.equal(skillUpdateKey(install()), "global\0owner/repo@example-skill");
});

test("compares a global lock hash with the remote Git tree", async () => {
  const seen = [];
  const upToDate = await checkSkillUpdate(install(), {
    fetcher: async (url) => {
      seen.push(url);
      return jsonResponse({
        sha: "root-hash",
        tree: [{ type: "tree", path: "skills/example-skill", sha: "current-hash" }],
      });
    },
  });

  assert.equal(upToDate.state, "up-to-date");
  assert.equal(upToDate.latestVersion, "current-hash");
  assert.match(seen[0], /repos\/owner\/repo\/git\/trees\/HEAD/);

  const available = await checkSkillUpdate(install(), {
    fetcher: async () =>
      jsonResponse({
        sha: "root-hash",
        tree: [{ type: "tree", path: "skills/example-skill", sha: "next-hash" }],
      }),
  });
  assert.equal(available.state, "update-available");
  assert.equal(available.currentVersion, "current-hash");
  assert.equal(available.latestVersion, "next-hash");
});

test("uses the repository hash for a root global skill", async () => {
  const result = await checkSkillUpdate(install({ skillPath: "SKILL.md" }), {
    fetcher: async () => jsonResponse({ sha: "next-root", tree: [] }),
  });
  assert.equal(result.state, "update-available");
  assert.equal(result.latestVersion, "next-root");
});

test("compares a project lock hash with the skills.sh snapshot", async () => {
  let requestedUrl = "";
  const result = await checkSkillUpdate(install({ scope: "project" }), {
    skillsApiBase: "https://skills.test",
    fetcher: async (url) => {
      requestedUrl = url;
      return jsonResponse({ hash: "current-hash" });
    },
  });

  assert.equal(result.state, "up-to-date");
  assert.equal(
    requestedUrl,
    "https://skills.test/api/download/owner/repo/example-skill",
  );
});

test("returns unknown without a remote request when the entry is not checkable", async () => {
  let called = false;
  const result = await checkSkillUpdate(
    install({ canCheckForUpdates: false, versionHash: undefined }),
    {
      fetcher: async () => {
        called = true;
        return jsonResponse({});
      },
    },
  );

  assert.equal(result.state, "unknown");
  assert.equal(called, false);
});

test("returns a scoped error when the remote check fails", async () => {
  const result = await checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({}, 503),
  });
  assert.equal(result.state, "error");
  assert.equal(result.message, "HTTP 503");
});

test("falls back to Git when the GitHub API is rate limited", async () => {
  let resolved = false;
  const result = await checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({}, 403),
    resolveGitTreeHash: async () => {
      resolved = true;
      return "next-hash";
    },
  });

  assert.equal(resolved, true);
  assert.equal(result.state, "update-available");
  assert.equal(result.latestVersion, "next-hash");
});

test("isolates failures and deduplicates repository requests", async () => {
  let calls = 0;
  const updates = await checkSkillUpdates(
    [
      install({ package: "owner/repo@one", skillPath: "skills/one/SKILL.md" }),
      install({ package: "owner/repo@two", skillPath: "skills/two/SKILL.md" }),
      install({ scope: "project", package: "owner/repo@bad", versionHash: "x" }),
    ],
    {
      fetcher: async (url) => {
        calls += 1;
        if (url.includes("/api/download/")) return jsonResponse({}, 500);
        return jsonResponse({
          sha: "root-hash",
          tree: [
            { type: "tree", path: "skills/one", sha: "current-hash" },
            { type: "tree", path: "skills/two", sha: "next-hash" },
          ],
        });
      },
    },
  );

  assert.equal(calls, 2); // one GitHub tree + one skills.sh snapshot
  assert.equal(updates[0].state, "up-to-date");
  assert.equal(updates[1].state, "update-available");
  assert.equal(updates[2].state, "error");
});
