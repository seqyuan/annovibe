import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const {
  AUTH_CONFIG_INVALID_MESSAGE,
  authStateForReadError,
  authStatusFromState,
  decideProxyAuth,
  hostAllowListRequired,
  readAuthConfigState,
} = await import("./auth-config.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function withAgentDir(run) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-auth-"));
  try {
    return run(dir);
  } finally {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // already writable
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a missing auth file is open-LAN, not an error", () => {
  withAgentDir((dir) => {
    assert.deepEqual(readAuthConfigState(dir), { kind: "missing" });
    assert.deepEqual(authStatusFromState(readAuthConfigState(dir)), {
      authEnabled: false,
      authConfigError: false,
    });
    assert.deepEqual(decideProxyAuth("session", readAuthConfigState(dir)), { action: "allow" });
  });
});

test("broken JSON is invalid and fail-closes protected routes only", () => {
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), "{");
    const state = readAuthConfigState(dir);
    assert.equal(state.kind, "invalid");
    if (state.kind !== "invalid") return;
    assert.equal(typeof state.error, "string");
    assert.ok(state.error.length > 0);

    assert.deepEqual(authStatusFromState(state), {
      authEnabled: true,
      authConfigError: true,
    });
    assert.deepEqual(decideProxyAuth("public", state), { action: "allow" });
    assert.deepEqual(decideProxyAuth("session", state), { action: "unavailable" });
    assert.deepEqual(decideProxyAuth("internal", state), { action: "unavailable" });
    assert.deepEqual(decideProxyAuth("gateway", state), { action: "unavailable" });
    assert.deepEqual(decideProxyAuth("memory", state), { action: "unavailable" });
  });
});

test("non-object JSON is invalid", () => {
  for (const body of ["null", "[]", "\"x\""]) {
    withAgentDir((dir) => {
      writeFileSync(join(dir, "web-auth.json"), body);
      assert.equal(readAuthConfigState(dir).kind, "invalid");
    });
  }
});

test("read errors other than ENOENT are invalid", () => {
  const missing = authStateForReadError(Object.assign(new Error("gone"), { code: "ENOENT" }));
  assert.deepEqual(missing, { kind: "missing" });

  const denied = authStateForReadError(Object.assign(new Error("permission denied"), { code: "EACCES" }));
  assert.equal(denied.kind, "invalid");
  if (denied.kind === "invalid") assert.match(denied.error, /permission denied/);

  const eisdir = authStateForReadError(Object.assign(new Error("is a directory"), { code: "EISDIR" }));
  assert.equal(eisdir.kind, "invalid");
});

test("an unreadable agent directory is invalid", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), JSON.stringify({ enabled: true, passwordHash: "hash" }));
    chmodSync(dir, 0o000);
    const state = readAuthConfigState(dir);
    assert.equal(state.kind, "invalid");
    chmodSync(dir, 0o700);
  });
});

test("a directory where the auth file should be is invalid", () => {
  withAgentDir((dir) => {
    mkdirSync(join(dir, "web-auth.json"));
    assert.equal(readAuthConfigState(dir).kind, "invalid");
  });
});

test("enabled false stays open even when a hash is present", () => {
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), JSON.stringify({ enabled: false, passwordHash: "hash" }));
    const state = readAuthConfigState(dir);
    assert.equal(state.kind, "ok");
    if (state.kind !== "ok") return;
    assert.equal(state.enabled, false);
    assert.equal(state.passwordHash, "hash");
    assert.deepEqual(authStatusFromState(state), { authEnabled: false, authConfigError: false });
    assert.deepEqual(decideProxyAuth("session", state), { action: "allow" });
  });
});

test("enabled true with a hash requires a cookie, except on public routes", () => {
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), JSON.stringify({ enabled: true, passwordHash: "hash" }));
    const state = readAuthConfigState(dir);
    assert.equal(state.kind, "ok");
    if (state.kind !== "ok") return;
    assert.equal(state.enabled, true);
    assert.equal(state.passwordHash, "hash");
    assert.deepEqual(authStatusFromState(state), { authEnabled: true, authConfigError: false });
    assert.deepEqual(decideProxyAuth("session", state), { action: "require-cookie", passwordHash: "hash" });
    assert.deepEqual(decideProxyAuth("public", state), { action: "allow" });
  });
});

test("the Host allow-list is enforced only when nothing else stops an anonymous caller (ADR-0005)", () => {
  // Password set: an anonymous caller already gets 401, so the list is not forced
  // and custom domains work with no configuration.
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), JSON.stringify({ enabled: true, passwordHash: "hash" }));
    const state = readAuthConfigState(dir);
    assert.equal(hostAllowListRequired(state, false), false);
    // An explicit allow-list is never loosened by that default.
    assert.equal(hostAllowListRequired(state, true), true);
  });

  // No password at all: the list is the only anti-rebinding gate left.
  const off = { kind: "ok", config: { enabled: false, passwordHash: "hash" }, enabled: false, passwordHash: "hash" };
  assert.equal(hostAllowListRequired(off, false), true);
  assert.equal(hostAllowListRequired({ kind: "missing" }, false), true);

  // A broken file could mean “password gone”: fail closed, keep the gate.
  const broken = { kind: "invalid", error: "boom" };
  assert.equal(hostAllowListRequired(broken, false), true);
  assert.equal(hostAllowListRequired(broken, true), true);
});

test("a hash without an enabled flag still turns auth on", () => {
  withAgentDir((dir) => {
    writeFileSync(join(dir, "web-auth.json"), JSON.stringify({ passwordHash: "hash" }));
    const state = readAuthConfigState(dir);
    assert.equal(state.kind, "ok");
    if (state.kind !== "ok") return;
    assert.equal(state.enabled, true);
  });
});

test("enabled true without a non-empty password hash is invalid", () => {
  for (const body of [
    { enabled: true },
    { enabled: true, passwordHash: "" },
    { enabled: true, passwordHash: "   " },
  ]) {
    withAgentDir((dir) => {
      writeFileSync(join(dir, "web-auth.json"), JSON.stringify(body));
      const state = readAuthConfigState(dir);
      assert.equal(state.kind, "invalid");
      if (state.kind !== "invalid") return;
      assert.match(state.error, /password hash/);
      assert.deepEqual(authStatusFromState(state), {
        authEnabled: true,
        authConfigError: true,
      });
      assert.deepEqual(decideProxyAuth("public", state), { action: "allow" });
      assert.deepEqual(decideProxyAuth("session", state), { action: "unavailable" });
      assert.deepEqual(decideProxyAuth("internal", state), { action: "unavailable" });
    });
  }
});

test("proxy and auth share the reader and login stays available when invalid", () => {
  const proxy = readFileSync(join(root, "proxy.ts"), "utf8");
  const auth = readFileSync(join(root, "lib/auth.ts"), "utf8");
  const login = readFileSync(join(root, "app/api/auth/login/route.ts"), "utf8");
  const status = readFileSync(join(root, "app/api/auth/status/route.ts"), "utf8");
  const page = readFileSync(join(root, "app/login/page.tsx"), "utf8");
  const reader = readFileSync(join(root, "lib/auth-config.ts"), "utf8");

  assert.match(proxy, /decideProxyAuth/);
  assert.match(proxy, /readAuthConfigState/);
  assert.equal(proxy.includes("function getAuthConfig"), false);
  assert.equal(proxy.includes("readFileSync"), false);
  assert.match(proxy, /gate\.action === "unavailable"/);
  assert.match(proxy, /gate\.action === "allow"/);

  assert.match(auth, /readAuthConfigState/);
  assert.equal(auth.includes("function getAuthConfig"), false);
  assert.equal(auth.includes("JSON.parse"), false);
  assert.equal(auth.includes("readFileSync"), false);

  const invalidAt = login.indexOf("kind === \"invalid\"");
  const passwordAt = login.indexOf("verifyPassword(");
  assert.ok(invalidAt >= 0 && passwordAt > invalidAt);
  assert.match(login, /AUTH_CONFIG_INVALID_MESSAGE/);
  assert.match(login, /status: 503/);
  assert.match(login, /Invalid password/);

  assert.match(status, /authStatusFromState/);
  assert.match(status, /readAuthConfigState/);
  assert.equal(status.includes("isAuthEnabled"), false);

  assert.ok(page.includes(AUTH_CONFIG_INVALID_MESSAGE));
  assert.equal(/\bexistsSync\s*\(/.test(reader), false);
  assert.equal(
    AUTH_CONFIG_INVALID_MESSAGE,
    "Authentication configuration is invalid. Fix web-auth.json and try again.",
  );
});
