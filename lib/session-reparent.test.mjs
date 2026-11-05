import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const {
  parseSessionHeaderLine,
  readSessionHeaderLine,
  reparentSessionContent,
  sameSessionPath,
  sessionIdFromFilePath,
} = await import("./session-reparent.ts");
const { writeFileAtomicSync, writePrivateFileAtomicSync } = await import("./atomic-file.ts");

const DELETED = "/sessions/--proj--/2026-01-01T00-00-00-000Z_11111111-1111-1111-1111-111111111111.jsonl";
const GRANDPARENT = "/sessions/--proj--/2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-000000000000.jsonl";

function header(extra = {}) {
  return JSON.stringify({
    type: "session",
    version: 3,
    id: "22222222-2222-2222-2222-222222222222",
    timestamp: "2026-01-02T00:00:00.000Z",
    cwd: "/proj",
    parentSession: DELETED,
    ...extra,
  });
}

test("sessionIdFromFilePath reads the uuid, not the timestamp", () => {
  assert.equal(sessionIdFromFilePath(DELETED), "11111111-1111-1111-1111-111111111111");
  assert.equal(sessionIdFromFilePath("/x/notes.txt"), null);
  assert.equal(sessionIdFromFilePath("/x/2026-01-01T00-00-00-000Z_deadbeef.jsonl"), null);
});

test("sameSessionPath normalises separators and trailing slashes", () => {
  assert.equal(sameSessionPath("/a/b.jsonl", "/a/b.jsonl/"), true);
  assert.equal(sameSessionPath("C:\\a\\b.jsonl", "C:/a/b.jsonl"), true);
  assert.equal(sameSessionPath("/a/b.jsonl", "/a/c.jsonl"), false);
  assert.equal(sameSessionPath(undefined, "/a/b.jsonl"), false);
});

test("reparentSessionContent rewrites only the header line", () => {
  const body = '{"type":"message","id":"abc"}\n{"type":"message","id":"def"}';
  const next = reparentSessionContent(`${header()}\n${body}`, DELETED, GRANDPARENT);
  assert.ok(next);
  const [firstLine, ...rest] = next.split("\n");
  const parsed = JSON.parse(firstLine);
  assert.equal(parsed.parentSession, GRANDPARENT);
  // Every other byte survives verbatim — the rewrite must not reserialise the body.
  assert.equal(rest.join("\n"), body);
  // The remaining header fields are untouched.
  assert.equal(parsed.cwd, "/proj");
  assert.equal(parsed.version, 3);
});

test("a root deletion drops parentSession entirely", () => {
  const next = reparentSessionContent(`${header()}\n{"type":"message"}`, DELETED, undefined);
  assert.ok(next);
  const parsed = JSON.parse(next.split("\n")[0]);
  assert.equal("parentSession" in parsed, false);
});

test("unrelated siblings are reported as no-change", () => {
  const other = "/sessions/--proj--/2026-01-01T00-00-00-000Z_99999999-9999-9999-9999-999999999999.jsonl";
  assert.equal(reparentSessionContent(`${header({ parentSession: other })}\n{}`, DELETED, GRANDPARENT), null);
  assert.equal(reparentSessionContent(`${header({ parentSession: undefined })}\n{}`, DELETED, GRANDPARENT), null);
});

test("malformed content is never rewritten", () => {
  assert.equal(reparentSessionContent("", DELETED, GRANDPARENT), null);
  assert.equal(reparentSessionContent("not json\n{}", DELETED, GRANDPARENT), null);
  assert.equal(reparentSessionContent('{"type":"model_change"}\n{}', DELETED, GRANDPARENT), null);
  assert.equal(reparentSessionContent("[]\n{}", DELETED, GRANDPARENT), null);
});

test("a file without a trailing newline is not given one", () => {
  const content = header(); // no \n at all
  const next = reparentSessionContent(content, DELETED, GRANDPARENT);
  assert.ok(next);
  assert.equal(next.includes("\n"), false);
  assert.equal(JSON.parse(next).parentSession, GRANDPARENT);
});

test("readSessionHeaderLine is bounded and refuses a half-written header", () => {
  const dir = mkdtempSync(join(tmpdir(), "reparent-"));
  const good = join(dir, "good.jsonl");
  writeFileSync(good, `${header()}\n{"type":"message"}\n`);
  assert.equal(parseSessionHeaderLine(readSessionHeaderLine(good)).parentSession, DELETED);

  const halfWritten = join(dir, "half.jsonl");
  writeFileSync(halfWritten, '{"type":"session","id":"x"'); // no newline yet
  assert.equal(readSessionHeaderLine(halfWritten), null);

  const hugeHeader = join(dir, "huge.jsonl");
  writeFileSync(hugeHeader, `${"x".repeat(200_000)}\n`);
  assert.equal(readSessionHeaderLine(hugeHeader, 4096), null, "a header beyond the window is 'cannot tell'");

  assert.equal(readSessionHeaderLine(join(dir, "missing.jsonl")), null);
});

test("writeFileAtomicSync preserves the replaced file's mode", () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-"));
  const target = join(dir, "session.jsonl");
  writeFileSync(target, "old\n");
  chmodSync(target, 0o664);
  writeFileAtomicSync(target, "new\n");
  assert.equal(readFileSync(target, "utf8"), "new\n");
  assert.equal(statSync(target).mode & 0o777, 0o664, "session files must not silently become 0600");
});

test("the preserved mode survives any process umask", () => {
  // `writeFileSync({mode})` is masked by umask: with the common 022 the temp file
  // became 0644 and the atomic replace silently tightened 0664 -> 0644. CI caught
  // it; this pins both ends so a machine's umask cannot hide the regression.
  const previous = process.umask();
  const dir = mkdtempSync(join(tmpdir(), "atomic-umask-"));
  try {
    for (const [umask, target] of [[0o022, "loose.jsonl"], [0o002, "group.jsonl"], [0o077, "strict.jsonl"]]) {
      process.umask(umask);
      const file = join(dir, target);
      writeFileSync(file, "old\n");
      chmodSync(file, 0o664);
      writeFileAtomicSync(file, "new\n");
      assert.equal(
        statSync(file).mode & 0o777,
        0o664,
        `umask ${umask.toString(8)} must not tighten the mode`,
      );
    }
  } finally {
    process.umask(previous);
  }
});

test("a private write stays 0600 whatever the umask is", () => {
  const previous = process.umask();
  const dir = mkdtempSync(join(tmpdir(), "atomic-private-"));
  try {
    process.umask(0o022);
    const file = join(dir, "auth.json");
    writeFileSync(file, "old\n");
    chmodSync(file, 0o644);
    writePrivateFileAtomicSync(file, "new\n");
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    process.umask(previous);
  }
});

test("writeFileAtomicSync leaves no temp files behind", () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-"));
  const target = join(dir, "session.jsonl");
  writeFileSync(target, "old\n");
  writeFileAtomicSync(target, "new\n");
  assert.deepEqual(readdirSync(dir), ["session.jsonl"]);
});
