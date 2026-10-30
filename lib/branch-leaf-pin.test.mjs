import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { decideBranchLeafPinRestore } = await import("./session-load-url.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("a remount of the same session restores the cached pin when the ref is fresh", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "side", followsFileTip: false },
  }), "side");
});

test("the same mount keeps a live pin while the cache is still empty", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: "leaf-live",
    cached: null,
  }), "leaf-live");
});

test("switching sessions restores that session cache, not the previous ref", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: { branchLeafPin: "leaf-b", followsFileTip: false },
  }), "leaf-b");
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: null,
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "side:extra:1",
    cached: null,
  }), null);
});

test("followsFileTip with a null pin follows the file tip", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: null, followsFileTip: true },
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: { branchLeafPin: null, followsFileTip: true },
  }), null);
});

test("pending and :extra: ids are not stored as the pin", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "pending:local-1", followsFileTip: false },
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "side:extra:1", followsFileTip: false },
  }), "side");
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: "pending:local-1",
    cached: { branchLeafPin: "side", followsFileTip: false },
  }), "side");
});

test("a real cached pin is kept when followsFileTip is also set", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: null,
    cached: { branchLeafPin: "side", followsFileTip: true },
  }), "side");
});

test("the mount effect restores this session cache before loadSession", () => {
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const mountStart = hook.indexOf("// Load session on mount");
  const mountEnd = hook.indexOf("Keep the per-session stream alive");
  const mount = hook.slice(mountStart, mountEnd);
  const restoreAt = mount.indexOf("decideBranchLeafPinRestore");
  const loadAt = mount.indexOf("loadSession(session.id");
  assert.ok(restoreAt !== -1 && loadAt !== -1 && restoreAt < loadAt);
  assert.match(mount, /sessionChanged: sessionIdRef\.current !== session\.id/);
  assert.match(mount, /currentRefPin: branchLeafPinRef\.current/);
  assert.match(mount, /cached: getCachedSession\(session\.id\)/);
  assert.equal(mount.includes("branchLeafPinRef.current = null"), false);
  assert.match(hook, /branchLeafPinRef\.current = null;\s*invalidateCachedSession\(session\.id\)/);
});

test("cache writes keep branchLeafPin next to followsFileTip", () => {
  const cache = readFileSync(join(root, "lib/session-message-cache.ts"), "utf8");
  assert.match(cache, /branchLeafPin: string \| null;/);
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  assert.match(hook, /branchLeafPin: adopted\.nextPin/);
  assert.match(hook, /branchLeafPin: pin/);
});
