import assert from "node:assert/strict";
import test from "node:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isSessionChildDirectory, isSessionFileInsideRoot } = await import("./session-list-guard.ts");

test("session listing does not follow a symlink directory or an outside jsonl symlink", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-sessions-")));
  const sessions = join(base, "sessions");
  const outside = join(base, "outside");
  const realDir = join(sessions, "real");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.jsonl"), "{\"type\":\"session\"}\n");
  writeFileSync(join(realDir, "ok.jsonl"), "{\"type\":\"session\"}\n");
  symlinkSync(outside, join(sessions, "escape-dir"));
  symlinkSync(join(outside, "secret.jsonl"), join(realDir, "evil.jsonl"));
  try {
    assert.equal(isSessionChildDirectory(sessions, realDir), true);
    assert.equal(isSessionChildDirectory(sessions, join(sessions, "escape-dir")), false);
    assert.equal(lstatSync(join(sessions, "escape-dir")).isSymbolicLink(), true);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "ok.jsonl")), true);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "evil.jsonl")), false);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "missing.jsonl")), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
