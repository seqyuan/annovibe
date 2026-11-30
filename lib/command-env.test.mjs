import assert from "node:assert/strict";
import test from "node:test";

const {
  sanitizeCommandEnv,
  withAgentBinPath,
  HOST_SECRET_ENV_NAMES,
} = await import("./command-env.ts");

test("sanitizeCommandEnv strips every host secret", () => {
  const env = { PATH: "/usr/bin" };
  for (const name of HOST_SECRET_ENV_NAMES) env[name] = "sekret";
  const out = sanitizeCommandEnv(env, { platform: "linux" });
  for (const name of HOST_SECRET_ENV_NAMES) {
    assert.equal(name in out, false, name);
  }
  assert.equal(out.PATH, "/usr/bin");
});

test("sanitizeCommandEnv strips the host runtime (PORT / NODE_ENV / NEXT_*)", () => {
  const out = sanitizeCommandEnv({
    PORT: "30141",
    NODE_ENV: "production",
    NEXT_RUNTIME: "nodejs",
    NEXT_DEPLOYMENT_ID: "abc",
    NEXT_PUBLIC_THING: "x",
    HOME: "/home/me",
  }, { platform: "linux" });
  assert.deepEqual(out, { HOME: "/home/me" });
});

test("sanitizeCommandEnv keeps the user's own ANNOVIBE_* / PI_* variables", () => {
  const env = {
    ANNOVIBE_SUBAGENT_CEILING: "enforce",
    ANNOVIBE_ENABLE_SMOKE: "1",
    PI_CODING_AGENT_DIR: "/tmp/agent",
    PI_SESSION_ID: "s1",
    ANNOVIBE_APP_ID: "app1",
    FORCE_COLOR: "0",
  };
  assert.deepEqual(sanitizeCommandEnv(env, { platform: "linux" }), env);
});

test("sanitizeCommandEnv never mutates the input", () => {
  const env = { ANNOVIBE_PASSWORD: "d", NODE_ENV: "production", PATH: "/usr/bin" };
  const snapshot = { ...env };
  sanitizeCommandEnv(env, { platform: "linux" });
  assert.deepEqual(env, snapshot);
});

test("sanitizeCommandEnv folds case on Windows only", () => {
  const env = { AnnoVibe_Password: "d", pIdEx_Password: "e", Port: "1", Node_Env: "production", next_x: "y", PATH: "C:\\bin" };
  const win = sanitizeCommandEnv(env, { platform: "win32" });
  assert.deepEqual(win, { PATH: "C:\\bin" });
  // POSIX env names are case-sensitive: a lower-case spelling is a different variable.
  const posix = sanitizeCommandEnv(env, { platform: "linux" });
  assert.deepEqual(posix, env);
});

test("withAgentBinPath prepends the managed bin dir once", () => {
  const out = withAgentBinPath({ PATH: "/usr/bin:/bin" }, "/agent/bin", { platform: "linux" });
  assert.equal(out.PATH, "/agent/bin:/usr/bin:/bin");
  const again = withAgentBinPath(out, "/agent/bin", { platform: "linux" });
  assert.equal(again.PATH, "/agent/bin:/usr/bin:/bin");
});

test("withAgentBinPath handles a missing PATH, an empty bin dir and the Windows key", () => {
  assert.equal(withAgentBinPath({}, "/agent/bin", { platform: "linux" }).PATH, "/agent/bin");
  assert.deepEqual(withAgentBinPath({ PATH: "/usr/bin" }, "", { platform: "linux" }), { PATH: "/usr/bin" });
  const win = withAgentBinPath({ Path: "C:\\Windows" }, "C:\\agent\\bin", { platform: "win32" });
  assert.equal(win.Path, "C:\\agent\\bin;C:\\Windows");
  assert.equal("PATH" in win, false);
});

test("sanitize + withAgentBinPath is the shell-mode pipeline: no secrets, bin dir kept", () => {
  const env = withAgentBinPath(
    { PATH: "/agent/bin:/usr/bin", ANNOVIBE_INTERNAL_TOKEN: "t", NODE_ENV: "production" },
    "/agent/bin",
    { platform: "linux" },
  );
  const out = sanitizeCommandEnv(env, { platform: "linux" });
  assert.deepEqual(out, { PATH: "/agent/bin:/usr/bin" });
});