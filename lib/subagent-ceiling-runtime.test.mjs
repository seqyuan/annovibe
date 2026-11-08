import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";

const {
  MIN_PI_SUBAGENTS_VERSION,
  SUBAGENT_CEILING_SOURCE,
  resetSubagentCeilingWarnings,
  resolveCeilingModuleSpecifier,
  resolveCeilingRuntime,
  versionAtLeast,
} = await import("./subagent-ceiling-runtime.ts");

/** Minimal stand-in for `PiSubagentsStatus` (lib/subagents.ts). */
function fakeStatus(overrides = {}) {
  return {
    installed: true,
    configured: true,
    ready: true,
    packageName: "pi-subagents",
    packagePath: "/fake/pi-subagents",
    version: "0.84.0",
    installCommand: "pi install npm:pi-subagents",
    ...overrides,
  };
}

const SESSION_ID = "01a19b36-0000-7000-8000-000000000000";

function recordingApi() {
  const calls = [];
  return {
    calls,
    api: {
      registerSubagentCapabilityCeiling(options) {
        calls.push(options);
        return {
          update(next) {
            calls.push({ updated: next });
          },
          dispose() {
            calls.push({ disposed: true });
          },
        };
      },
    },
  };
}

function quiet() {
  const messages = [];
  return { messages, warn: (message) => messages.push(message) };
}

test("unset mode defaults to dry-run and never loads the module", async () => {
  const saved = process.env.ANNOVIBE_SUBAGENT_CEILING;
  delete process.env.ANNOVIBE_SUBAGENT_CEILING;
  try {
    let loaded = 0;
    const runtime = await resolveCeilingRuntime(undefined, {
      sessionId: SESSION_ID,
      loadModule: async () => {
        loaded += 1;
        return recordingApi().api;
      },
    });
    assert.equal(runtime.status, "dry-run");
    assert.equal(runtime.mode, "dry-run");
    assert.equal(runtime.register, undefined);
    assert.equal(loaded, 0);
  } finally {
    if (saved !== undefined) process.env.ANNOVIBE_SUBAGENT_CEILING = saved;
  }
});

test("off mode does nothing at all", async () => {
  let probed = 0;
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "off",
    sessionId: SESSION_ID,
    status: () => {
      probed += 1;
      return fakeStatus();
    },
  });
  assert.equal(runtime.status, "off");
  assert.equal(runtime.register, undefined);
  assert.equal(probed, 0);
});

test("enforce without a session id fails instead of registering under a guess", async () => {
  const sink = quiet();
  const runtime = await resolveCeilingRuntime(undefined, { mode: "enforce", warn: sink.warn });
  assert.equal(runtime.status, "failed");
  assert.equal(runtime.reason, "missing-session-id");
  assert.equal(runtime.register, undefined);
});

test("enforce: not installed is 'unavailable', not a crash", async () => {
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus({ installed: false, configured: false, ready: false, version: undefined }),
  });
  assert.equal(runtime.status, "unavailable");
  assert.equal(runtime.reason, "not-installed");
  assert.equal(runtime.register, undefined);
});

test("enforce: installed but not configured in settings.json is 'unavailable'", async () => {
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus({ configured: false, ready: false }),
  });
  assert.equal(runtime.status, "unavailable");
  assert.equal(runtime.reason, "not-configured");
});

test("enforce: versions below 0.83.1 are 'too-old' (0.83.0, 0.82.9, 0.9.0)", async () => {
  for (const version of ["0.83.0", "0.82.9", "0.9.0", "0.84", "not-a-version", undefined]) {
    let loaded = 0;
    const runtime = await resolveCeilingRuntime(undefined, {
      mode: "enforce",
      sessionId: SESSION_ID,
      status: () => fakeStatus({ version }),
      loadModule: async () => {
        loaded += 1;
        return recordingApi().api;
      },
    });
    assert.equal(runtime.status, "too-old", String(version));
    assert.equal(runtime.register, undefined, String(version));
    assert.equal(loaded, 0, String(version));
  }
});

test("versionAtLeast compares numerically, not lexically", () => {
  assert.equal(versionAtLeast("0.83.1", MIN_PI_SUBAGENTS_VERSION), true);
  assert.equal(versionAtLeast("0.84.0", MIN_PI_SUBAGENTS_VERSION), true);
  assert.equal(versionAtLeast("1.0.0", MIN_PI_SUBAGENTS_VERSION), true);
  assert.equal(versionAtLeast("v0.83.2", MIN_PI_SUBAGENTS_VERSION), true);
  assert.equal(versionAtLeast("0.83.1-beta.1", MIN_PI_SUBAGENTS_VERSION), true);
  assert.equal(versionAtLeast("0.83.0", MIN_PI_SUBAGENTS_VERSION), false);
  assert.equal(versionAtLeast("0.9.0", MIN_PI_SUBAGENTS_VERSION), false);
  assert.equal(versionAtLeast(undefined, MIN_PI_SUBAGENTS_VERSION), false);
  assert.equal(versionAtLeast("", MIN_PI_SUBAGENTS_VERSION), false);
});

test("enforce: a module that fails to load is 'failed' and warns exactly once", async () => {
  resetSubagentCeilingWarnings();
  const sink = quiet();
  const deps = {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus(),
    loadModule: async () => {
      throw new Error("Cannot find module 'pi-subagents/capability-ceiling'");
    },
    warn: sink.warn,
  };
  const first = await resolveCeilingRuntime(undefined, deps);
  const second = await resolveCeilingRuntime(undefined, deps);
  assert.equal(first.status, "failed");
  assert.match(first.reason, /Cannot find module/);
  assert.equal(second.status, "failed");
  assert.equal(sink.messages.length, 1, "warned once per process per reason");
});

test("enforce: happy path registers under the session id with the annovibe source", async () => {
  const recorder = recordingApi();
  const runtime = await resolveCeilingRuntime("/fake/agent", {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus(),
    loadModule: async (packagePath) => {
      assert.equal(packagePath, "/fake/pi-subagents");
      return recorder.api;
    },
  });
  assert.equal(runtime.status, "registered");
  assert.equal(runtime.version, "0.84.0");
  assert.ok(runtime.register);

  const handle = runtime.register({ allowedTools: ["read"], denyExtensions: false });
  assert.deepEqual(recorder.calls[0], {
    sessionId: SESSION_ID,
    source: SUBAGENT_CEILING_SOURCE,
    ceiling: { allowedTools: ["read"], denyExtensions: false },
  });

  handle.update({ allowedTools: ["bash", "read"], denyExtensions: false });
  assert.deepEqual(recorder.calls[1], {
    updated: { allowedTools: ["bash", "read"], denyExtensions: false },
  });

  handle.dispose();
  assert.deepEqual(recorder.calls[2], { disposed: true });
});

test("enforce: an empty allowed list is forwarded as [] (an agent that needs skills fails to launch)", async () => {
  const recorder = recordingApi();
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus(),
    loadModule: async () => recorder.api,
  });
  runtime.register({ allowedTools: [], denyExtensions: false });
  assert.deepEqual(recorder.calls[0].ceiling, { allowedTools: [], denyExtensions: false });
});

test("enforce: names pi-subagents would reject are dropped, not forwarded (fail-closed)", async () => {
  resetSubagentCeilingWarnings();
  const recorder = recordingApi();
  const sink = quiet();
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus(),
    loadModule: async () => recorder.api,
    warn: sink.warn,
  });
  runtime.register({ allowedTools: ["read", "weird name", "a".repeat(200)], denyExtensions: false });
  assert.deepEqual(recorder.calls[0].ceiling.allowedTools, ["read"]);
  assert.equal(sink.messages.length, 1);
});

test("enforce: a throwing register is swallowed (children stay unconstrained, turn survives)", async () => {
  resetSubagentCeilingWarnings();
  const sink = quiet();
  const runtime = await resolveCeilingRuntime(undefined, {
    mode: "enforce",
    sessionId: SESSION_ID,
    status: () => fakeStatus(),
    loadModule: async () => ({
      registerSubagentCapabilityCeiling() {
        throw new Error("Invalid capability ceiling sessionId");
      },
    }),
    warn: sink.warn,
  });
  const handle = runtime.register({ allowedTools: ["read"], denyExtensions: false });
  assert.doesNotThrow(() => handle.dispose());
  assert.equal(sink.messages.length, 1);
  assert.match(sink.messages[0], /registration failed/);
});

test("module specifier resolution prefers the exports map and falls back to the bundle path", () => {
  // A path that cannot be resolved (no package.json there) exercises the fallback;
  // the installed package (if present) exercises createRequire's resolve.
  const fallback = resolveCeilingModuleSpecifier("/nonexistent/pi-subagents");
  assert.equal(fallback, join("/nonexistent/pi-subagents", "bundle", "capability-ceiling.js"));
});

test("the real loader imports the installed pi-subagents bundle (skipped when absent)", async (t) => {
  // This is the one test that touches the installed package: the two-form dynamic
  // import (`new Function` + `webpackIgnore`) is invisible to the fakes above, and
  // a broken form only shows up as `status: "failed"` — i.e. a silently
  // unenforced ceiling. Guarded so CI without pi-subagents still passes.
  const { getPiSubagentsStatus } = await import("./subagents.ts");
  const status = getPiSubagentsStatus();
  if (!status.ready || !versionAtLeast(status.version, MIN_PI_SUBAGENTS_VERSION)) {
    t.skip(`pi-subagents not installed/current (${status.version ?? "absent"})`);
    return;
  }
  resetSubagentCeilingWarnings();
  const sessionId = `annovibe-ceiling-loader-test-${process.pid}`;
  const runtime = await resolveCeilingRuntime(undefined, { mode: "enforce", sessionId });
  assert.equal(runtime.status, "registered", runtime.reason);
  assert.equal(runtime.version, status.version);
  const handle = runtime.register({ allowedTools: ["read"], denyExtensions: false });
  handle.dispose();
});
