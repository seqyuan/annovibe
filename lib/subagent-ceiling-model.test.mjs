import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_CEILING_MODE_ENV,
  buildSubagentCeiling,
  ceilingChanged,
  ceilingModeFromEnv,
} = await import("./subagent-ceiling-model.ts");

test("buildSubagentCeiling dedupes and sorts", () => {
  assert.deepEqual(buildSubagentCeiling(["write", "read", "write", "bash"]), {
    allowedTools: ["bash", "read", "write"],
    denyExtensions: false,
  });
});

test("buildSubagentCeiling keeps an empty loadout as an empty allow-list, not 'unset'", () => {
  // The whole point: `[]` must not be read by pi-subagents as "no restriction"
  // (see the module comment: downstream this fails a skill-loading agent's launch
  // rather than quietly handing it "no tools").
  const ceiling = buildSubagentCeiling([]);
  assert.deepEqual(ceiling.allowedTools, []);
  assert.ok(Object.hasOwn(ceiling, "allowedTools"));
});

test("buildSubagentCeiling never widens denyExtensions yet", () => {
  assert.equal(buildSubagentCeiling(["read"]).denyExtensions, false);
});

test("buildSubagentCeiling does not mutate its input", () => {
  const input = ["b", "a"];
  buildSubagentCeiling(input);
  assert.deepEqual(input, ["b", "a"]);
});

test("ceilingChanged: null previous is always a change", () => {
  assert.equal(ceilingChanged(null, buildSubagentCeiling(["read"])), true);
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
    ceilingChanged({ allowedTools: [], denyExtensions: false }, buildSubagentCeiling([])),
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
