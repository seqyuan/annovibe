import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const {
  MAX_TIMELINE_ITEMS,
  TIMELINE_PREVIEW_CHARS,
  projectTimeline,
} = await import("./subagent-timeline.ts");
const { JSONL_CHUNK_BYTES } = await import("./session-tail.ts");

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-timeline-"));
after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

const HEADER = {
  type: "session",
  version: 3,
  id: "019fa434-c077-7611-a2a5-50443ac0ad55",
  timestamp: "2026-11-05T00:00:00.000Z",
  cwd: "/proj",
};

let counter = 0;
const files = new Map();

/** Write a child-session JSONL under its own directory; every file is fresh. */
function writeSession(lines) {
  const dir = join(ROOT, `s${counter++}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "session.jsonl");
  const body = lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
  writeFileSync(file, `${body.join("\n")}\n`);
  files.set(file, body);
  return file;
}

function iso(seconds) {
  return `2026-11-05T00:00:${String(seconds % 60).padStart(2, "0")}.000Z`;
}

function userMessage(index, text = `msg ${index}`) {
  return {
    type: "message",
    id: `u${index}`,
    parentId: index === 0 ? null : `u${index - 1}`,
    timestamp: iso(index),
    message: { role: "user", content: text, timestamp: 1 },
  };
}

function assistantMessage(id, content) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: iso(1),
    message: {
      role: "assistant",
      content,
      provider: "deep-provider",
      model: "gpt-5.6-sol",
      timestamp: 1,
    },
  };
}

function toolResult(id, extra = {}) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: iso(2),
    message: {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "bash",
      content: [{ type: "text", text: "boom" }],
      ...extra,
    },
  };
}

test("a 5-entry file comes back oldest-first", () => {
  const file = writeSession([HEADER, ...[0, 1, 2, 3, 4].map((i) => userMessage(i))]);
  const page = projectTimeline(file, { limit: 5 });
  assert.deepEqual(
    page.items.map((item) => item.entryId),
    ["u0", "u1", "u2", "u3", "u4"],
  );
  assert.deepEqual(
    page.items.map((item) => item.text),
    ["msg 0", "msg 1", "msg 2", "msg 3", "msg 4"],
  );
  assert.equal(page.items.every((item) => item.kind === "user"), true);
  assert.equal(page.hasEarlier, false);
  assert.equal(page.degraded, undefined);
  assert.equal(page.fileBytes > 0, true);
});

test("offset pages back without overlapping or skipping entries", () => {
  const file = writeSession([HEADER, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => userMessage(i))]);
  const first = projectTimeline(file, { limit: 3 });
  const second = projectTimeline(file, { limit: 3, offset: 3 });
  const third = projectTimeline(file, { limit: 3, offset: 6 });

  assert.deepEqual(first.items.map((i) => i.entryId), ["u7", "u8", "u9"]);
  assert.deepEqual(second.items.map((i) => i.entryId), ["u4", "u5", "u6"]);
  assert.deepEqual(third.items.map((i) => i.entryId), ["u1", "u2", "u3"]);
  assert.equal(first.hasEarlier, true);
  assert.equal(second.hasEarlier, true);
  assert.equal(third.hasEarlier, true);

  const seen = [...first.items, ...second.items, ...third.items].map((i) => i.entryId);
  assert.equal(new Set(seen).size, seen.length, "pages overlapped");
  assert.deepEqual(seen.slice().sort(), ["u1", "u2", "u3", "u4", "u5", "u6", "u7", "u8", "u9"]);
});

test("reaching the file head flips hasEarlier to false", () => {
  const file = writeSession([HEADER, ...[0, 1, 2, 3, 4].map((i) => userMessage(i))]);
  const tail = projectTimeline(file, { limit: 2, offset: 3 });
  assert.deepEqual(tail.items.map((i) => i.entryId), ["u0", "u1"]);
  assert.equal(tail.hasEarlier, false);

  const whole = projectTimeline(file, { limit: 40 });
  assert.equal(whole.items.length, 5);
  assert.equal(whole.hasEarlier, false);
});

test("a 200 KB line is truncated, keeps its byte count and carries no text", () => {
  const huge = userMessage(0, "a".repeat(200 * 1024));
  const file = writeSession([HEADER, huge, userMessage(1, "after")]);
  const lineBytes = Buffer.byteLength(JSON.stringify(huge));
  assert.equal(lineBytes > 64 * 1024, true, "fixture line is not over the inline limit");

  const page = projectTimeline(file, { limit: 5 });
  assert.deepEqual(page.items.map((i) => i.entryId), ["u0", "u1"]);
  const truncated = page.items[0];
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.bytes, lineBytes);
  assert.equal(truncated.text, undefined);
  // The prefix scan still knows the role, and never guesses the body.
  assert.equal(truncated.kind, "user");
  assert.equal(JSON.stringify(truncated).includes("aaaa"), false);
  // The whole file fits in one chunk, so the walk backwards stays bounded.
  assert.equal(page.bytesRead <= 2 * JSONL_CHUNK_BYTES, true);
});

test("an image block sets hasMedia and never leaks base64", () => {
  // Under the 64 KB inline limit, so the block scan (not the prefix scan) runs.
  const base64 = `data:image/png;base64,${"A".repeat(30 * 1024)}`;
  const file = writeSession([
    HEADER,
    assistantMessage("a1", [
      { type: "text", text: "look at this" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
    ]),
  ]);
  const page = projectTimeline(file, { limit: 5 });
  const item = page.items[0];
  assert.equal(item.hasMedia, true);
  assert.equal(item.kind, "assistant");
  assert.equal(item.text, "look at this");
  const json = JSON.stringify(page.items);
  assert.equal(json.includes("data:image"), false);
  assert.equal(json.includes("base64"), false);
  assert.equal(json.length < 2000, true);
});

test("image-only toolResult keeps hasMedia and drops the payload", () => {
  const file = writeSession([
    HEADER,
    toolResult("r1", {
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(30 * 1024) } },
      ],
    }),
  ]);
  const page = projectTimeline(file, { limit: 5 });
  const item = page.items[0];
  assert.equal(item.hasMedia, true);
  assert.equal(item.kind, "toolResult");
  assert.equal(item.text, undefined);
  assert.equal(JSON.stringify(page.items).includes("data:image"), false);
});

test("toolResult surfaces isError and its tool name", () => {
  const file = writeSession([HEADER, toolResult("r1", { isError: true })]);
  const item = projectTimeline(file, { limit: 5 }).items[0];
  assert.equal(item.kind, "toolResult");
  assert.equal(item.isError, true);
  assert.equal(item.toolName, "bash");
  assert.equal(item.text, "boom");

  const ok = writeSession([HEADER, toolResult("r2")]);
  const clean = projectTimeline(ok, { limit: 5 }).items[0];
  assert.equal(clean.isError, undefined);
});

test("a header-only file yields an empty page and does not throw", () => {
  const file = writeSession([HEADER]);
  const page = projectTimeline(file, { limit: 10 });
  assert.deepEqual(page.items, []);
  assert.equal(page.hasEarlier, false);
  assert.equal(page.degraded, undefined);
  assert.equal(page.fileBytes > 0, true);
});

test("a missing file degrades to unreadable and a 0-byte file to empty", () => {
  const missing = projectTimeline(join(ROOT, "does-not-exist", "session.jsonl"), { limit: 5 });
  assert.deepEqual(missing, {
    items: [],
    hasEarlier: false,
    bytesRead: 0,
    fileBytes: 0,
    degraded: "unreadable",
  });

  const emptyFile = join(ROOT, "empty.jsonl");
  writeFileSync(emptyFile, "");
  const empty = projectTimeline(emptyFile, { limit: 5 });
  assert.deepEqual(empty, {
    items: [],
    hasEarlier: false,
    bytesRead: 0,
    fileBytes: 0,
    degraded: "empty",
  });

  const dir = join(ROOT, "a-directory");
  mkdirSync(dir, { recursive: true });
  assert.equal(projectTimeline(dir, { limit: 5 }).degraded, "unreadable");
});

test("a non-absolute path is a programmer error and throws", () => {
  assert.throws(
    () => projectTimeline("lib/session.jsonl", { limit: 5 }),
    /requires an absolute path/,
  );
});

test("an offset past the end returns an empty page with hasEarlier false", () => {
  const file = writeSession([HEADER, ...[0, 1, 2].map((i) => userMessage(i))]);
  const page = projectTimeline(file, { limit: 5, offset: 100 });
  assert.deepEqual(page.items, []);
  assert.equal(page.hasEarlier, false);
});

test("previewChars caps the collapsed preview", () => {
  const long = `${"x".repeat(5000)}\n\n  ${"y".repeat(5000)}`;
  const file = writeSession([HEADER, userMessage(0, long)]);
  const page = projectTimeline(file, { limit: 5, previewChars: 40 });
  const text = page.items[0].text;
  assert.equal(typeof text, "string");
  assert.equal(text.length <= 40, true);
  assert.equal(text.includes("\n"), false, "whitespace was not collapsed");
  assert.equal(text.startsWith("xxx"), true);

  const wide = projectTimeline(file, { limit: 5, previewChars: 100000 });
  // Collapsed: 5000 x, one space, 5000 y — no ellipsis under the cap.
  assert.equal(wide.items[0].text.length, 10001);
  assert.equal(wide.items[0].text.length > 40, true);

  const byDefault = projectTimeline(file, { limit: 5 });
  assert.equal(byDefault.items[0].text.length <= TIMELINE_PREVIEW_CHARS, true);
});

test("a broken JSON line is skipped without throwing", () => {
  const file = writeSession([
    HEADER,
    userMessage(0, "first"),
    '{"type":"message","id":"broken",',
    userMessage(1, "second"),
  ]);
  const page = projectTimeline(file, { limit: 10 });
  assert.deepEqual(page.items.map((i) => i.entryId), ["u0", "u1"]);
  assert.equal(page.degraded, undefined);
});

test("a file whose every line is broken degrades instead of returning empty items", () => {
  const file = join(ROOT, "all-broken.jsonl");
  writeFileSync(file, "{not json\nstill not json\n");
  const page = projectTimeline(file, { limit: 10 });
  assert.deepEqual(page.items, []);
  assert.equal(page.degraded, "unreadable");
});

test("a ~2 MB file stays within two chunks for limit 40", () => {
  const lines = [HEADER];
  for (let i = 0; i < 4000; i += 1) {
    lines.push(userMessage(i, `${"z".repeat(480)} ${i}`));
  }
  const file = writeSession(lines);
  const page = projectTimeline(file, { limit: 40 });
  assert.equal(page.items.length, 40);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.fileBytes > 2 * 1024 * 1024, true);
  assert.equal(
    page.bytesRead <= 2 * JSONL_CHUNK_BYTES,
    true,
    `bytesRead ${page.bytesRead} exceeded two chunks for a ${page.fileBytes} byte file`,
  );
  assert.equal(Buffer.byteLength(JSON.stringify(page.items)) <= 32 * 1024, true);
});

test("kinds follow the classification table", () => {
  const file = writeSession([
    HEADER,
    { type: "model_change", id: "mc", parentId: null, timestamp: iso(0), provider: "p", modelId: "m" },
    {
      type: "custom_message",
      id: "cm",
      parentId: null,
      timestamp: iso(1),
      customType: "model-selection",
      display: true,
      content: "switched to p/m",
    },
    assistantMessage("a-tool", [
      { type: "thinking", thinking: "  let me look  " },
      { type: "toolCall", id: "call_1", name: "read", arguments: { path: "/proj/a" } },
    ]),
    assistantMessage("a-tool-2", [
      { type: "toolCall", id: "call_2", toolName: "grep", input: { pattern: "x" } },
    ]),
    assistantMessage("a-think", [{ type: "thinking", thinking: "only deliberation" }]),
    assistantMessage("a-text", [{ type: "text", text: "here is the answer" }]),
    {
      type: "message",
      id: "bash",
      parentId: null,
      timestamp: iso(3),
      message: { role: "bashExecution", command: "ls", output: "a", exitCode: 0, timestamp: 1 },
    },
    { type: "compaction", id: "comp", parentId: null, timestamp: iso(4), summary: "sum", firstKeptEntryId: "u0", tokensBefore: 1 },
  ]);
  const page = projectTimeline(file, { limit: 20 });
  const byId = new Map(page.items.map((item) => [item.entryId, item]));

  assert.equal(byId.get("mc").kind, "entry");
  assert.equal(byId.get("cm").kind, "custom");
  assert.equal(byId.get("cm").text, "switched to p/m");
  assert.equal(byId.get("a-tool").kind, "toolCall");
  assert.equal(byId.get("a-tool").toolName, "read");
  // The row names what the call was aimed at (it used to say nothing at all).
  assert.equal(byId.get("a-tool").text, "/proj/a");
  assert.equal(byId.get("a-tool-2").kind, "toolCall");
  assert.equal(byId.get("a-tool-2").toolName, "grep");
  assert.equal(byId.get("a-tool-2").text, "x");
  assert.equal(byId.get("a-think").kind, "thinking");
  assert.equal(byId.get("a-think").text, "only deliberation");
  assert.equal(byId.get("a-text").kind, "assistant");
  assert.equal(byId.get("a-text").text, "here is the answer");
  assert.equal(byId.get("bash").kind, "entry");
  assert.equal(byId.get("comp").kind, "entry");
  // `summary` / `name` are not `text` blocks, so they are never promoted to text.
  assert.equal(byId.get("comp").text, undefined);
  assert.equal(page.items.at(-1).entryId, "comp");
});

test("limit is clamped to MAX_TIMELINE_ITEMS", () => {
  const lines = [HEADER];
  for (let i = 0; i < 150; i += 1) lines.push(userMessage(i, `m${i}`));
  const file = writeSession(lines);
  const page = projectTimeline(file, { limit: 500 });
  assert.equal(page.items.length, MAX_TIMELINE_ITEMS);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.items.at(-1).entryId, "u149");
  assert.equal(page.items[0].entryId, "u50");
});

test("a preview-char budget stop still reports that earlier entries exist", () => {
  const lines = [HEADER];
  for (let i = 0; i < 60; i += 1) lines.push(userMessage(i, `${i} ${"w".repeat(3000)}`));
  const file = writeSession(lines);
  const page = projectTimeline(file, { limit: 60, previewChars: 2000 });
  assert.equal(page.items.length < 60, true);
  assert.equal(page.hasEarlier, true);
  const chars = page.items.reduce((sum, item) => sum + (item.text?.length ?? 0), 0);
  assert.equal(chars > 64 * 1024, true, "the fixture did not reach the char budget");
});

test("a byte budget stop still reports that earlier entries exist", () => {
  const lines = [HEADER];
  // 120 lines of ~50 KB each: the 4 MB budget runs out before 100 items, and no
  // single line is over the 64 KB inline limit.
  for (let i = 0; i < 120; i += 1) lines.push(userMessage(i, `${"q".repeat(50 * 1024)}${i}`));
  const file = writeSession(lines);
  const page = projectTimeline(file, { limit: 120 });
  assert.equal(page.items.length < MAX_TIMELINE_ITEMS, true);
  assert.equal(page.items.length > 0, true);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.fileBytes > 4 * 1024 * 1024, true);
});

test("a tool call names its target, and never its payload", () => {
  const file = writeSession([
    HEADER,
    assistantMessage("call-read", [
      { type: "toolCall", id: "c1", name: "read", arguments: { file_path: "src/auth.ts", content: "SECRET PAYLOAD" } },
    ]),
    assistantMessage("call-grep", [
      { type: "toolCall", id: "c2", name: "grep", arguments: { pattern: "hidden", output_mode: "content" } },
    ]),
    assistantMessage("call-bash", [
      { type: "toolCall", id: "c3", name: "bash", arguments: { command: "npm test\n  --silent" } },
    ]),
    assistantMessage("call-unknown", [
      { type: "toolCall", id: "c4", name: "unknown_tool", arguments: { somethingElse: "x" } },
    ]),
  ]);

  const page = projectTimeline(file, { limit: 40 });
  const byId = new Map(page.items.map((item) => [item.entryId, item]));

  assert.equal(byId.get("call-read").text, "src/auth.ts");
  assert.equal(byId.get("call-read").toolName, "read");
  assert.equal(byId.get("call-grep").text, "hidden");
  // Whitespace collapses onto one line so a row stays a row.
  assert.equal(byId.get("call-bash").text, "npm test --silent");
  // No recognised field: no invented text.
  assert.equal(byId.get("call-unknown").text, undefined);
  // The whitelist is a whitelist: a payload field never reaches the preview.
  assert.equal(JSON.stringify(page.items).includes("SECRET"), false);
});

// ---------------------------------------------------------------------------
// Byte-budget stops (`docs/tech-debt.md` §20 item 2).
//
// One line larger than `MAX_TIMELINE_BYTES_READ` (4 MB) cannot be skipped: its
// start is only known by walking. So such a line fills a page by itself, and the
// page for any deeper `offset` is empty *while older entries still exist*. The
// three tests below pin the report (`degraded: "budget"`) and the two rules that
// must not be confused with it (`hasEarlier` true when the walk stopped short,
// false when it reached the file head).
// ---------------------------------------------------------------------------

const { MAX_TIMELINE_BYTES_READ } = await import("./subagent-timeline.ts");

/**
 * A child session whose newest entry is a single ~5 MB line. Not mocked: the
 * fixture is a real file, and `readLinesBackward()` really has to locate the
 * oversized line's start and really has to consume its bytes.
 */
function budgetBlockedFile() {
  const huge = userMessage(1, "a".repeat(5 * 1024 * 1024));
  assert.equal(Buffer.byteLength(JSON.stringify(huge)) > MAX_TIMELINE_BYTES_READ, true);
  return writeSession([
    HEADER,
    userMessage(0, "the oldest entry"),
    userMessage(2, "an entry in the middle"),
    // Newest line, so the very first thing the backward walk meets is the one
    // that blows the budget.
    huge,
  ]);
}

test("a page filled by a >4 MB line reports degraded budget and hasEarlier", () => {
  const file = budgetBlockedFile();
  const page = projectTimeline(file, { limit: 40 });

  assert.equal(page.degraded, "budget");
  assert.equal(page.hasEarlier, true);
  // The oversized line is the whole page: nothing after it could be read.
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].entryId, "u1");
  assert.equal(page.items[0].truncated, true);
  assert.equal(page.items[0].bytes > MAX_TIMELINE_BYTES_READ, true);
  assert.equal(page.fileBytes > MAX_TIMELINE_BYTES_READ, true);
});

test("the page after a budget-blocked line is empty but still says earlier entries exist", () => {
  const file = budgetBlockedFile();
  // The client asks for the page after what it already shows (`items.length` = 1).
  // Before this rule that request returned `items: []` + `hasEarlier: false`, so
  // "加载更早" disappeared and `u0` / `u2` became unreachable with no explanation.
  const page = projectTimeline(file, { limit: 40, offset: 1 });

  assert.deepEqual(page.items, []);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.degraded, "budget");
  // Non-zero: the file is readable, only the walk is blocked.
  assert.equal(page.fileBytes > MAX_TIMELINE_BYTES_READ, true);
});

test("an offset past the end of a short file still reports hasEarlier false", () => {
  const file = writeSession([HEADER, ...[0, 1, 2].map((i) => userMessage(i))]);
  const page = projectTimeline(file, { limit: 5, offset: 100 });

  // The file head *was* reached, so "more exists" would be a loop invitation.
  assert.deepEqual(page.items, []);
  assert.equal(page.hasEarlier, false);
  assert.equal(page.degraded, undefined);
});

test("ordinary pagination reports no degradation", () => {
  const file = writeSession([HEADER, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => userMessage(i))]);

  const first = projectTimeline(file, { limit: 4 });
  const second = projectTimeline(file, { limit: 4, offset: 4 });
  const last = projectTimeline(file, { limit: 4, offset: 8 });

  assert.deepEqual(first.items.map((i) => i.entryId), ["u6", "u7", "u8", "u9"]);
  assert.equal(first.hasEarlier, true);
  assert.equal(second.hasEarlier, true);
  assert.equal(last.hasEarlier, false);
  assert.equal(first.degraded, undefined);
  assert.equal(second.degraded, undefined);
  assert.equal(last.degraded, undefined);
});
