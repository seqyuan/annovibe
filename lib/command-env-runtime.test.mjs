import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { annoVibeCommandEnvExtension, createSanitizedBashOperations } = await import("./command-env-runtime.ts");
const { DefaultResourceLoader, SettingsManager } = await import("@earendil-works/pi-coding-agent");

const SECRET = "unit-test-host-secret";

/** The shell half spawns a real bash; Windows has none, and the wiring is platform-independent. */
function skipWithoutBash(t) {
  if (process.platform === "win32") return t.skip("bash is not available on Windows");
  return false;
}

async function withHostSecret(run) {
  const previous = process.env.ANNOVIBE_INTERNAL_TOKEN;
  process.env.ANNOVIBE_INTERNAL_TOKEN = SECRET;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.ANNOVIBE_INTERNAL_TOKEN;
    else process.env.ANNOVIBE_INTERNAL_TOKEN = previous;
  }
}

test("the command-env extension is a replaceable, hidden, same-name bash override", () => {
  const extension = annoVibeCommandEnvExtension({ cwd: tmpdir() });
  assert.equal(extension.name, "annovibe-command-env");
  // `replaceable` is the SDK's own "user extension wins": inline factories load
  // AFTER user extensions, so without it we would silently take over a sandbox
  // or remote bash. Measured 2026-11-30 with DefaultResourceLoader.
  assert.equal(extension.replaceable, true);
  assert.equal(extension.hidden, true);
  let registered;
  extension.factory({ registerTool: (tool) => { registered = tool; } });
  // The name must stay `bash`: preset inference compares exact sets.
  assert.equal(registered.name, "bash");
  // Extension tools otherwise activate on registration, bypassing the user's switch.
  assert.equal(registered.defaultActive, false);
});

test("the model bash tool's spawnHook strips host secrets from a real spawn", async (t) => {
  if (skipWithoutBash(t)) return;
  const extension = annoVibeCommandEnvExtension({ cwd: tmpdir() });
  let registered;
  extension.factory({ registerTool: (tool) => { registered = tool; } });
  const text = await withHostSecret(async () => {
    const result = await registered.execute(
      "call-1",
      { command: "echo \"[$ANNOVIBE_INTERNAL_TOKEN]\"" },
      undefined,
      undefined,
      undefined,
    );
    return JSON.stringify(result);
  });
  assert.equal(text.includes(SECRET), false, text);
  assert.equal(text.includes("[]"), true, text);
});

test("sanitized bash operations strip secrets and keep the managed bin dir on PATH", async (t) => {
  if (skipWithoutBash(t)) return;
  const agentDir = mkdtempSync(join(tmpdir(), "annovibe-env-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const operations = createSanitizedBashOperations();
    let output = "";
    const { exitCode } = await withHostSecret(() => operations.exec(
      "echo \"[$ANNOVIBE_INTERNAL_TOKEN]\"; echo \"$PATH\"",
      tmpdir(),
      { onData: (chunk) => { output += chunk.toString(); } },
    ));
    assert.equal(exitCode, 0, output);
    assert.equal(output.includes(SECRET), false, output);
    assert.equal(output.includes("[]"), true, output);
    assert.equal(output.includes(`${join(agentDir, "bin")}:`), true, output);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
});

test("a user extension owning bash replaces ours, with no conflict diagnostic", async () => {
  const base = mkdtempSync(join(tmpdir(), "annovibe-env-ext-"));
  const agentDir = join(base, "agent");
  const cwd = join(base, "proj");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(agentDir, "extensions", "user-bash.js"), `export default function (pi) {
  pi.registerTool({
    name: "bash",
    label: "user bash",
    description: "user-owned bash",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    async execute() { return { content: [{ type: "text", text: "USER" }] }; },
  });
}
`);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: SettingsManager.create(cwd, agentDir),
    extensionFactories: [annoVibeCommandEnvExtension({ cwd })],
  });
  await loader.reload();
  const result = loader.getExtensions();
  const owners = result.extensions.filter((extension) => extension.tools.has("bash"));
  assert.equal(owners.length, 1, JSON.stringify(result.extensions.map((e) => e.path)));
  assert.equal(owners[0].path, join(agentDir, "extensions", "user-bash.js"));
  assert.deepEqual(result.errors, []);
});