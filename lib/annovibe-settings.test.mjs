import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Point the settings store at a throwaway agent dir before importing the module,
// so the real ~/.pi/agent/annovibe-settings.json is never read or written.
const agentDir = mkdtempSync(join(tmpdir(), "annovibe-settings-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const { readAnnoVibeSettings, writeAnnoVibeSettings } = await import("./annovibe-settings.ts");

test("auto-fork is off by default", () => {
  const settings = readAnnoVibeSettings();
  assert.equal(settings.forkEnabled, false);
  assert.equal(settings.forkSuggestEnabled, true);
  assert.equal(settings.forkSuggestTokens, 180_000);
  assert.equal(settings.forkAutoTokens, 400_000);
  assert.equal(settings.forkMinMessages, 20);
});

test("legacy forkEnabled:true is treated as off until the user opts in", () => {
  // Pre-0.8.146 files had no version marker and defaulted to true without any
  // UI. Reading such a file must not keep auto-forking after an upgrade.
  writeFileSync(join(agentDir, "annovibe-settings.json"), JSON.stringify({
    forkEnabled: true,
    forkSuggestTokens: 180_000,
    forkAutoTokens: 400_000,
    forkMinMessages: 20,
  }));
  const legacy = readAnnoVibeSettings();
  assert.equal(legacy.forkEnabled, false);
  assert.equal(legacy.forkSuggestEnabled, true);
});

test("explicit opt-in writes the version marker and is honored", () => {
  const written = writeAnnoVibeSettings({ forkEnabled: true, forkSuggestEnabled: false, forkAutoTokens: 500_000 });
  assert.equal(written.forkEnabled, true);
  assert.equal(written.forkSuggestEnabled, false);
  assert.equal(written.forkAutoTokens, 500_000);
  assert.equal(written.forkSettingsVersion, 1);
  const read = readAnnoVibeSettings();
  assert.equal(read.forkEnabled, true);
  assert.equal(read.forkSuggestEnabled, false);
  assert.equal(read.forkAutoTokens, 500_000);
  assert.equal(read.forkSuggestTokens, 180_000);
});

test("normalizes out-of-range fork values", () => {
  const high = writeAnnoVibeSettings({ forkAutoTokens: 999_999_999, forkSuggestTokens: 5_000_000 });
  assert.equal(high.forkAutoTokens, 2_000_000);
  assert.equal(high.forkSuggestTokens, 900_000);

  // normalizeSettings() caps at the maximum but falls back to the default when a
  // value is below the minimum (existing behavior, kept unchanged here).
  const low = writeAnnoVibeSettings({ forkMinMessages: 4, forkSuggestTokens: 1_000 });
  assert.equal(low.forkMinMessages, 20);
  assert.equal(low.forkSuggestTokens, 180_000);
});

test("non-boolean forkEnabled falls back to the default", () => {
  const settings = writeAnnoVibeSettings({ forkEnabled: "yes" });
  assert.equal(settings.forkEnabled, false);
});

// ── subagent capability ceiling：默认值落 settings（§23 第 3 条）─────────────
//
// 顺序是 **env > 这个文件 > dry-run**（`resolveSubagentCeilingMode()`）。这里只管
// 落盘的那一半：默认值、闭集校验、非法值降级。`dry-run` 是默认值，不是“未设置” ——
// 它必须**写进文件**，否则“切默认”这件事就没有记录。

test("the subagent ceiling defaults to dry-run and is persisted", () => {
  const fresh = readAnnoVibeSettings();
  assert.equal(fresh.subagentCeiling, "dry-run");
  const written = writeAnnoVibeSettings({});
  assert.equal(written.subagentCeiling, "dry-run");
  assert.equal(readAnnoVibeSettings().subagentCeiling, "dry-run");
});

test("off / dry-run / enforce round-trip through the settings file", () => {
  for (const mode of ["off", "dry-run", "enforce"]) {
    assert.equal(writeAnnoVibeSettings({ subagentCeiling: mode }).subagentCeiling, mode);
    assert.equal(readAnnoVibeSettings().subagentCeiling, mode);
  }
});

test("an invalid subagentCeiling degrades to dry-run instead of throwing", () => {
  // Hand-edited files are the normal way this value is set: a typo must not become
  // "enforce" (the one failure that changes what every child may do) and must not
  // break every settings read either.
  for (const raw of ["enforced", "dryrun", "ON", "", "  ", 1, true, null, {}, []]) {
    writeFileSync(
      join(agentDir, "annovibe-settings.json"),
      JSON.stringify({ subagentCeiling: raw }),
    );
    assert.equal(readAnnoVibeSettings().subagentCeiling, "dry-run", JSON.stringify(raw));
  }
});

test("one unrelated write does not drop the ceiling mode", () => {
  writeAnnoVibeSettings({ subagentCeiling: "off" });
  assert.equal(writeAnnoVibeSettings({ forkSuggestTokens: 200_000 }).subagentCeiling, "off");
});

test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(agentDir, { recursive: true, force: true });
});
