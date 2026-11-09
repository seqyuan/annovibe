import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_CEILING_MODE_ENV,
  SUBAGENT_CEILING_MODES,
  SUBAGENT_CEILING_STATUSES,
  buildSubagentCeiling,
  ceilingChanged,
  ceilingModeFromEnv,
  parseSubagentCeilingSnapshot,
  resolveSubagentCeilingMode,
  sanitizeCeilingReasonCode,
} = await import("./subagent-ceiling-model.ts");

test("buildSubagentCeiling dedupes and sorts", () => {
  assert.deepEqual(buildSubagentCeiling(["write", "read", "write", "bash"], { projectTrusted: true }), {
    allowedTools: ["bash", "read", "write"],
    denyExtensions: false,
  });
});

test("buildSubagentCeiling keeps an empty loadout as an empty allow-list, not 'unset'", () => {
  // The whole point: `[]` must not be read by pi-subagents as "no restriction"
  // (see the module comment: downstream this fails a skill-loading agent's launch
  // rather than quietly handing it "no tools").
  const ceiling = buildSubagentCeiling([], { projectTrusted: true });
  assert.deepEqual(ceiling.allowedTools, []);
  assert.ok(Object.hasOwn(ceiling, "allowedTools"));
});

test("buildSubagentCeiling: only a positive trust answer leaves extensions open", () => {
  assert.equal(buildSubagentCeiling(["read"], { projectTrusted: true }).denyExtensions, false);
  assert.equal(buildSubagentCeiling(["read"], { projectTrusted: false }).denyExtensions, true);
  // No answer at all is NOT "trusted": `denyExtensions` is the restrictive
  // direction, so a missing / malformed answer takes it (fail-closed).
  assert.equal(buildSubagentCeiling(["read"], {}).denyExtensions, true);
  assert.equal(buildSubagentCeiling(["read"], { projectTrusted: undefined }).denyExtensions, true);
  assert.equal(buildSubagentCeiling(["read"], { projectTrusted: "yes" }).denyExtensions, true);
});

test("buildSubagentCeiling does not mutate its input", () => {
  const input = ["b", "a"];
  buildSubagentCeiling(input, { projectTrusted: true });
  assert.deepEqual(input, ["b", "a"]);
});

test("ceilingChanged: null previous is always a change", () => {
  assert.equal(ceilingChanged(null, buildSubagentCeiling(["read"], { projectTrusted: true })), true);
});

test("ceilingChanged: same order-insensitive set is not a change", () => {
  const previous = { allowedTools: ["bash", "read"], denyExtensions: false };
  const next = { allowedTools: ["read", "bash"], denyExtensions: false };
  assert.equal(ceilingChanged(previous, next), false);
});

test("ceilingChanged: duplicate entries in next do not count as a change", () => {
  const previous = { allowedTools: ["read"], denyExtensions: false };
  const next = { allowedTools: ["read", "read"], denyExtensions: false };
  assert.equal(ceilingChanged(previous, next), false);
});

test("ceilingChanged: added, removed tool and denyExtensions flip are changes", () => {
  const previous = { allowedTools: ["bash", "read"], denyExtensions: false };
  assert.equal(ceilingChanged(previous, { allowedTools: ["read"], denyExtensions: false }), true);
  assert.equal(ceilingChanged(previous, { allowedTools: ["bash", "read", "write"], denyExtensions: false }), true);
  assert.equal(ceilingChanged(previous, { allowedTools: ["bash", "read"], denyExtensions: true }), true);
});

test("ceilingChanged: empty vs empty is not a change", () => {
  assert.equal(
    ceilingChanged({ allowedTools: [], denyExtensions: false }, buildSubagentCeiling([], { projectTrusted: true })),
    false,
  );
});

test("ceilingModeFromEnv: unset or blank is dry-run without a warning", () => {
  assert.deepEqual(ceilingModeFromEnv(undefined), { mode: "dry-run", warned: false });
  assert.deepEqual(ceilingModeFromEnv(""), { mode: "dry-run", warned: false });
  assert.deepEqual(ceilingModeFromEnv("   "), { mode: "dry-run", warned: false });
});

test("ceilingModeFromEnv: off aliases", () => {
  for (const raw of ["off", "0", "false", "OFF", " False "]) {
    assert.deepEqual(ceilingModeFromEnv(raw), { mode: "off", warned: false }, raw);
  }
});

test("ceilingModeFromEnv: enforce aliases, case-insensitively", () => {
  for (const raw of ["enforce", "1", "true", "ENFORCE", " True "]) {
    assert.deepEqual(ceilingModeFromEnv(raw), { mode: "enforce", warned: false }, raw);
  }
});

test("ceilingModeFromEnv: unknown values fall back to off and warn", () => {
  for (const raw of ["enforced", "dryrun", "dry_run", "ture", "yes", "2", "on"]) {
    assert.deepEqual(ceilingModeFromEnv(raw), { mode: "off", warned: true }, raw);
  }
});

test("SUBAGENT_CEILING_MODE_ENV names the switch the runtime reads", () => {
  assert.equal(SUBAGENT_CEILING_MODE_ENV, "ANNOVIBE_SUBAGENT_CEILING");
});

// ── 模式解析顺序：env > annovibe-settings.json > dry-run ───────────────────────
//
// 这四个变量的组合就是全部协议；每一条都对应一种真实误配（运维只设了环境变量、
// 用户手改了设置文件、两者都没设、值拼错了）。

test("resolve: the env var wins over the settings file", () => {
  assert.deepEqual(resolveSubagentCeilingMode({ env: "off", settings: "enforce" }), {
    mode: "off",
    source: "env",
    warned: false,
  });
  assert.deepEqual(resolveSubagentCeilingMode({ env: "enforce", settings: "off" }), {
    mode: "enforce",
    source: "env",
    warned: false,
  });
});

test("resolve: settings apply when the env var is absent or blank", () => {
  for (const env of [undefined, "", "   "]) {
    assert.deepEqual(resolveSubagentCeilingMode({ env, settings: "enforce" }), {
      mode: "enforce",
      source: "settings",
      warned: false,
    }, String(env));
  }
});

test("resolve: off / enforce pass through both sources unchanged", () => {
  for (const mode of ["off", "enforce", "dry-run"]) {
    assert.equal(resolveSubagentCeilingMode({ env: mode }).mode, mode);
    assert.equal(resolveSubagentCeilingMode({ settings: mode }).mode, mode);
  }
});

test("resolve: an unparseable settings value degrades to dry-run with one warning", () => {
  for (const settings of ["enforced", "dryrun", "ON", 1, true, {}, []]) {
    assert.deepEqual(resolveSubagentCeilingMode({ settings }), {
      mode: "dry-run",
      source: "settings",
      warned: true,
    }, JSON.stringify(settings));
  }
});

test("resolve: nothing configured is dry-run without a warning", () => {
  // Unset, cleared and deleted all mean the same thing: use the default silently.
  for (const input of [
    undefined,
    {},
    { env: undefined, settings: undefined },
    { env: "" },
    { settings: "" },
    { settings: "   " },
    { settings: null },
  ]) {
    assert.deepEqual(resolveSubagentCeilingMode(input), {
      mode: "dry-run",
      source: "default",
      warned: false,
    }, JSON.stringify(input));
  }
});

test("resolve: an unknown env value stays off (never widens to enforce) and warns", () => {
  // Even with a perfectly good settings value behind it: the operator set the switch
  // and got it wrong, so silently honouring the file would hide the typo.
  assert.deepEqual(resolveSubagentCeilingMode({ env: "enforced", settings: "enforce" }), {
    mode: "off",
    source: "env",
    warned: true,
  });
});

test("resolve: 'dry-run' spelled out is honoured (it used to read as unknown -> off)", () => {
  assert.deepEqual(resolveSubagentCeilingMode({ env: "dry-run" }), {
    mode: "dry-run",
    source: "env",
    warned: false,
  });
  assert.deepEqual(resolveSubagentCeilingMode({ env: " DRY-RUN " }), {
    mode: "dry-run",
    source: "env",
    warned: false,
  });
});

// ── 线上形状的投影 ────────────────────────────────────────────────────────────

test("parseSubagentCeilingSnapshot: denyExtensions 只认字面 true（老字段缺失 = 不声称关闭）", () => {
  assert.equal(
    parseSubagentCeilingSnapshot({ mode: "enforce", status: "registered", allowedTools: 1 }).denyExtensions,
    false,
    "缺失时不能说“扩展已关闭”——那是我们无法支撑的一句话",
  );
  assert.equal(
    parseSubagentCeilingSnapshot({ mode: "enforce", status: "registered", allowedTools: 1, denyExtensions: true })
      .denyExtensions,
    true,
  );
  for (const bogus of ["true", 1, {}, []]) {
    assert.equal(
      parseSubagentCeilingSnapshot({ mode: "enforce", status: "registered", allowedTools: 1, denyExtensions: bogus })
        .denyExtensions,
      false,
      JSON.stringify(bogus),
    );
  }
});

test("parseSubagentCeilingSnapshot keeps only the whitelist, as a count", () => {
  assert.deepEqual(
    parseSubagentCeilingSnapshot({
      mode: "enforce",
      status: "registered",
      allowedTools: 19,
      applied: true,
      denyExtensions: true,
      version: "0.84.0",
      sessionFile: "/Users/x/.pi/agent/sessions/a.jsonl",
    }),
    { mode: "enforce", status: "registered", allowedTools: 19, denyExtensions: true },
  );
});

test("parseSubagentCeilingSnapshot drops unknown modes / statuses entirely", () => {
  assert.equal(parseSubagentCeilingSnapshot(null), null);
  assert.equal(parseSubagentCeilingSnapshot(undefined), null);
  assert.equal(parseSubagentCeilingSnapshot("enforce"), null);
  assert.equal(parseSubagentCeilingSnapshot({ mode: "enforced", status: "registered", allowedTools: 1 }), null);
  assert.equal(parseSubagentCeilingSnapshot({ mode: "enforce", status: "enforcing", allowedTools: 1 }), null);
  assert.equal(parseSubagentCeilingSnapshot({ mode: "enforce", allowedTools: 1 }), null);
});

test("parseSubagentCeilingSnapshot normalizes the count and the reason code", () => {
  assert.equal(parseSubagentCeilingSnapshot({ mode: "off", status: "off", allowedTools: -3 }).allowedTools, 0);
  assert.equal(parseSubagentCeilingSnapshot({ mode: "off", status: "off", allowedTools: "7" }).allowedTools, 0);
  assert.equal(parseSubagentCeilingSnapshot({ mode: "off", status: "off", allowedTools: 2.9 }).allowedTools, 2);
  // A free-text reason never leaves the process (`Cannot find module '/Users/…'`).
  assert.equal(
    parseSubagentCeilingSnapshot({
      mode: "enforce",
      status: "failed",
      allowedTools: 0,
      reason: "ENOENT: /home/x/.pi/agent/settings.json",
    }).reason,
    "unknown",
  );
  assert.equal(
    parseSubagentCeilingSnapshot({ mode: "enforce", status: "too-old", allowedTools: 0, reason: "below-0.83.1" })
      .reason,
    "below-min-version",
  );
});

test("the closed sets are the ones the UI switches over", () => {
  assert.deepEqual([...SUBAGENT_CEILING_MODES], ["off", "dry-run", "enforce"]);
  assert.deepEqual(
    [...SUBAGENT_CEILING_STATUSES],
    ["off", "dry-run", "registered", "not-synced", "too-old", "unavailable", "failed"],
  );
  assert.equal(sanitizeCeilingReasonCode("not-installed"), "not-installed");
  assert.equal(sanitizeCeilingReasonCode(undefined), undefined);
});

test("the wire snapshot keeps allowsRead tri-state (missing is not false)", () => {
  const base = { mode: "enforce", status: "registered", allowedTools: 4, denyExtensions: false };
  assert.equal(parseSubagentCeilingSnapshot({ ...base, allowsRead: false })?.allowsRead, false);
  assert.equal(parseSubagentCeilingSnapshot({ ...base, allowsRead: true })?.allowsRead, true);
  // An older server omits it; coercing to `false` would claim children cannot read.
  assert.equal(parseSubagentCeilingSnapshot(base)?.allowsRead, undefined);
  assert.equal(parseSubagentCeilingSnapshot({ ...base, allowsRead: "no" })?.allowsRead, undefined);
});

test("a delegating parent's ceiling also permits the child's own coordination tools", async () => {
  // Measured before this rule: 5 of 31 real child sessions lost a tool they had used
  // (`contact_supervisor`, `watchdog_diff`) because the ceiling came from the parent's
  // active tools and a parent has no reason to hold a child's upward channel.
  const delegating = buildSubagentCeiling(["bash", "read", "subagent"], { projectTrusted: true });
  for (const tool of ["contact_supervisor", "intercom", "bg_wait", "structured_output", "watchdog_diff"]) {
    assert.equal(delegating.allowedTools.includes(tool), true, `${tool} 必须被允许`);
  }
  // Being permitted is not provision: the parent's own tools are untouched.
  assert.deepEqual(
    delegating.allowedTools.filter((tool) => ["bash", "read", "subagent"].includes(tool)),
    ["bash", "read", "subagent"],
  );
});

test("a parent that cannot delegate gets no coordination tools, and no tools still means none", () => {
  // `subagent` is what makes a child possible; without it the union would be granting
  // plumbing to a session that can never use it.
  const notDelegating = buildSubagentCeiling(["bash", "read", "grep"], { projectTrusted: true });
  assert.deepEqual(notDelegating.allowedTools, ["bash", "grep", "read"]);

  // `[]` stays `[]`: "the parent has no tools" is a claim, not an absence.
  assert.deepEqual(buildSubagentCeiling([], { projectTrusted: true }).allowedTools, []);
});
