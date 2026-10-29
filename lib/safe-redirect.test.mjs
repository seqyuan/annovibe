import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { safeRedirectTarget } = await import("./safe-redirect.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("allows same-origin relative paths", () => {
  assert.equal(safeRedirectTarget("/"), "/");
  assert.equal(safeRedirectTarget("/session?x=1"), "/session?x=1");
  assert.equal(safeRedirectTarget("/login"), "/login");
});

test("rejects open redirects and script URLs", () => {
  assert.equal(safeRedirectTarget("//evil.com"), "/");
  assert.equal(safeRedirectTarget("https://evil.com"), "/");
  assert.equal(safeRedirectTarget("javascript:alert(1)"), "/");
  assert.equal(safeRedirectTarget("\\evil.com"), "/");
  assert.equal(safeRedirectTarget("/\\evil.com"), "/");
  assert.equal(safeRedirectTarget("///evil.com"), "/");
});

test("empty values use the fallback", () => {
  assert.equal(safeRedirectTarget(null), "/");
  assert.equal(safeRedirectTarget(undefined), "/");
  assert.equal(safeRedirectTarget(""), "/");
  assert.equal(safeRedirectTarget(null, "/app"), "/app");
});

test("login page sanitizes both success redirects", () => {
  const src = readFileSync(join(root, "app/login/page.tsx"), "utf8");
  const uses = src.match(/safeRedirectTarget\(redirect\)/g) ?? [];
  assert.equal(uses.length, 2);
  assert.equal(src.includes("window.location.href = redirect"), false);
});
