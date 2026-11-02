import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { materializeSessionHeader } = await import("./session-header-file.ts");

function tempDir() {
  return mkdtempSync(join(tmpdir(), "annovibe-session-header-"));
}

test("materializeSessionHeader writes one JSONL line and creates parent directories", () => {
  const base = tempDir();
  try {
    const sessionFile = join(base, "sessions", "--proj--", "2026-01-01T00-00-00_aaa.jsonl");
    materializeSessionHeader(sessionFile, { type: "session", id: "aaa" });

    const raw = readFileSync(sessionFile, "utf8");
    assert.ok(raw.endsWith("\n"));
    assert.equal(raw.trimEnd().split("\n").length, 1);
    assert.deepEqual(JSON.parse(raw), { type: "session", id: "aaa" });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("materializeSessionHeader refuses an existing session file and never truncates it", () => {
  const base = tempDir();
  try {
    const sessionFile = join(base, "session.jsonl");
    materializeSessionHeader(sessionFile, { type: "session", id: "first" });
    const before = readFileSync(sessionFile, "utf8");

    assert.throws(
      () => materializeSessionHeader(sessionFile, { type: "session", id: "second" }),
      /EEXIST/,
    );

    // The regression this helper exists for: the default `w` flag would have
    // replaced the first header with the second.
    assert.equal(readFileSync(sessionFile, "utf8"), before);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("materializeSessionHeader round-trips parentSession, id and version unchanged", () => {
  const base = tempDir();
  try {
    const sessionFile = join(base, "session.jsonl");
    const header = {
      type: "session",
      version: 3,
      id: "0192f0f0-1111-7222-8333-444455556666",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/home/u/proj",
      parentSession: "/home/u/.pi/agent/sessions/--proj--/2025-12-31T00-00-00_bbb.jsonl",
    };
    materializeSessionHeader(sessionFile, header);

    assert.deepEqual(JSON.parse(readFileSync(sessionFile, "utf8")), header);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
