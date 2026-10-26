import assert from "node:assert/strict";
import test from "node:test";

const { createAuthToken, verifyAuthToken, constantTimeEqual } = await import("./auth-token.ts");

const SECRET = "test-secret-value";
const DAY = 24 * 60 * 60 * 1000;

test("round-trips a freshly issued token", async () => {
  const token = await createAuthToken(SECRET);
  assert.equal(await verifyAuthToken(token, SECRET), true);
});

test("rejects a token signed with another secret", async () => {
  const token = await createAuthToken("other-secret");
  assert.equal(await verifyAuthToken(token, SECRET), false);
});

test("rejects tampered payloads and malformed tokens", async () => {
  const token = await createAuthToken(SECRET);
  const [issuedAt, random, sig] = token.split(":");
  // Deterministic tampering: reusing Date.now() here made the "tampered" token
  // identical to the original whenever the test ran in the same millisecond.
  assert.equal(await verifyAuthToken(`${Number(issuedAt) - 1}:${random}:${sig}`, SECRET), false);
  assert.equal(await verifyAuthToken(`${issuedAt}:${random}0:${sig}`, SECRET), false);
  // Flip the last hex digit instead of hard-coding "0": if the signature
  // already ended in 0 that rewrite produced an identical (valid) token.
  const lastDigit = sig.slice(-1);
  const flipped = lastDigit === "0" ? "1" : "0";
  assert.equal(await verifyAuthToken(`${issuedAt}:${random}:${sig.slice(0, -1)}${flipped}`, SECRET), false);
  assert.equal(await verifyAuthToken("nonsense", SECRET), false);
  assert.equal(await verifyAuthToken("", SECRET), false);
});

test("expires after 30 days even though the cookie could still be replayed", async () => {
  const token = await createAuthToken(SECRET);
  assert.equal(await verifyAuthToken(token, SECRET, Date.now() + 29 * DAY), true);
  assert.equal(await verifyAuthToken(token, SECRET, Date.now() + 31 * DAY), false);
});

test("tolerates small forward clock skew but rejects far-future timestamps", async () => {
  const token = await createAuthToken(SECRET);
  assert.equal(await verifyAuthToken(token, SECRET, Date.now() - 60 * 1000), true);
  assert.equal(await verifyAuthToken(token, SECRET, Date.now() - 60 * 60 * 1000), false);
});

test("never signs or verifies with an empty secret", async () => {
  await assert.rejects(() => createAuthToken(""), /auth secret is not configured/);
  const token = await createAuthToken(SECRET);
  assert.equal(await verifyAuthToken(token, ""), false);
});

test("constant-time compare", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  assert.equal(constantTimeEqual("", ""), true);
});
