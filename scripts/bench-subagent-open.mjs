/**
 * Byte budget for opening one subagent timeline page.
 * Does not start Next and does not treat a hand-measured first paint as a threshold.
 *
 * The planning numbers this script stands in for (plan-A second draft §3.3): the
 * real child session on this machine is 734,545 B / 159 lines, and a `limit=40`
 * timeline page was 15,824 B / 7.39 ms / 1 chunk. Those are measurements, not
 * equalities, so nothing here asserts 15,824 B or 7.39 ms.
 *
 * What is asserted:
 * - a 40-item page of a ~250 KB / 200-entry child session reads at most two
 *   256 KB chunks and serialises to at most 32 KB;
 * - a 6 MB line that the page does NOT contain is free (the walk backwards stops
 *   before it), which is the common case: the tail of the file is what is read;
 * - a 6 MB line that IS in the page costs one walk over the whole line, because
 *   `readLinesBackward` can only report a line once it has located its start.
 *   That is printed, not asserted away — `MAX_TIMELINE_BYTES_READ` is checked at
 *   line boundaries, so a single line larger than the chunk cannot be cut short;
 * - projecting a timeline never fills `session-tail`'s skeleton LRU
 *   (`MAX_SKELETON_FILES = 16`), which is why this layer does not reuse
 *   `resolveSessionTailPage()`.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  MAX_TIMELINE_BYTES_READ,
  MAX_TIMELINE_CHARS,
  TIMELINE_PREVIEW_CHARS,
  projectTimeline,
} from "../lib/subagent-timeline.ts";
import { JSONL_CHUNK_BYTES, clearSessionTailCacheForTests, listSkeletonCacheForTests } from "../lib/session-tail.ts";

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-open-"));
let failed = false;

function check(condition, message) {
  if (condition) return;
  failed = true;
  console.error(message);
}

const NORMAL_MESSAGES = 200;
const HUGE_BYTES = 6 * 1024 * 1024;
/** The "big but under one chunk" line: over the 64 KB inline limit, over nothing else. */
const BIG_LINE_BYTES = 200 * 1024;

function iso(seconds) {
  return `2026-11-05T00:00:${String(seconds % 60).padStart(2, "0")}.000Z`;
}

function normalLine(index) {
  const role = index % 2 === 0 ? "user" : "assistant";
  const text = `${"lorem ipsum dolor sit amet ".repeat(6)}#${index}`;
  const message = role === "assistant"
    ? { role, content: [{ type: "text", text }], provider: "deep-provider", model: "gpt-5.6-sol", timestamp: 1 }
    : { role, content: text, timestamp: 1 };
  return JSON.stringify({
    type: "message",
    id: `m${index}`,
    parentId: index === 0 ? "parent" : `m${index - 1}`,
    timestamp: iso(index),
    message,
  });
}

function hugeLine(id, bytes) {
  return JSON.stringify({
    type: "message",
    id,
    parentId: "parent",
    timestamp: iso(59),
    message: { role: "toolResult", toolCallId: "call_huge", toolName: "read", content: [{ type: "text", text: "H".repeat(bytes) }], isError: false, timestamp: 1 },
  });
}

const HEADER = JSON.stringify({
  type: "session",
  version: 3,
  id: "019fa434-c077-7611-a2a5-50443ac0ad55",
  timestamp: "2026-11-05T00:00:00.000Z",
  cwd: "/proj",
  parentSession: "",
});

/** Write a pi child session in the real layout and return its path. */
function writeChildSession(label, lines) {
  const dir = join(ROOT, label);
  mkdirSync(join(dir, "run-0"), { recursive: true });
  const file = join(dir, "run-0", "session.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

function timed(fn) {
  const start = process.hrtime.bigint();
  const value = fn();
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { value, ms };
}

try {
  const real = realpathSync(ROOT);
  const tmpReal = realpathSync(tmpdir());
  if (real.includes("/.pi/agent") || !real.startsWith(tmpReal)) {
    console.error(real);
    process.exit(2);
  }

  // Real layout: <sessionsRoot>/--proj--/<parentBase>/<runId>/run-0/session.jsonl
  // A directory name is a run-group id, never a session id — nothing here maps
  // one back to the other; the path is built forward only.
  const sessionsRoot = join(ROOT, "sessions", "--proj--");
  mkdirSync(sessionsRoot, { recursive: true });
  const parentFile = join(sessionsRoot, "2026-11-05T00-00-00-000Z_11111111-1111-1111-1111-111111111111.jsonl");
  const runId = "9d14247a-93cd-4590-9135-d6af9fdd82c3";
  writeFileSync(parentFile, [
    JSON.stringify({
      type: "session",
      version: 3,
      id: "11111111-1111-1111-1111-111111111111",
      timestamp: "2026-11-05T00:00:00.000Z",
      cwd: "/proj",
    }),
    JSON.stringify({
      type: "message",
      id: "parent-tool",
      parentId: null,
      timestamp: iso(1),
      message: {
        role: "toolResult",
        toolCallId: "call_subagent",
        toolName: "subagent",
        content: [{ type: "text", text: "subagent finished" }],
        details: { mode: "single", runId, results: [{ index: 0, agent: "reviewer", exitCode: 0 }] },
        timestamp: 1,
      },
    }),
  ].join("\n") + "\n");
  const parentStat = statSync(parentFile);

  const runRoot = join(dirname(parentFile), basename(parentFile, ".jsonl"));
  mkdirSync(runRoot, { recursive: true });
  const childFile = join(runRoot, runId, "run-0", "session.jsonl");

  // 1. The page a drill-down actually opens: 200 entries plus one over-64 KB line
  //    at the tail (a big toolResult is the realistic shape).
  const tailBigLines = [HEADER];
  for (let i = 0; i < NORMAL_MESSAGES; i += 1) tailBigLines.push(normalLine(i));
  tailBigLines.push(hugeLine("big-tail", BIG_LINE_BYTES));
  mkdirSync(dirname(childFile), { recursive: true });
  writeFileSync(childFile, `${tailBigLines.join("\n")}\n`);

  clearSessionTailCacheForTests();
  const page = timed(() => projectTimeline(childFile, { limit: 40 }));
  const pageJson = JSON.stringify(page.value.items);
  check(page.value.bytesRead <= 2 * JSONL_CHUNK_BYTES, `page bytesRead ${page.value.bytesRead} exceeded two chunks`);
  check(page.value.items.length === 40, `page items ${page.value.items.length} !== 40`);
  check(pageJson.length <= 32 * 1024, `page JSON ${pageJson.length} is larger than 32KB`);
  check(page.value.hasEarlier === true, "page claimed no earlier entries");
  const newest = page.value.items.at(-1);
  check(newest.truncated === true, `newest item is not the over-64 KB line: ${JSON.stringify(newest).slice(0, 120)}`);
  check(newest.text === undefined, "truncated item carried text");
  check(newest.bytes > 64 * 1024, `truncated item bytes ${newest.bytes}`);
  check(
    page.value.items.every((item) => (item.text?.length ?? 0) <= TIMELINE_PREVIEW_CHARS),
    "an item preview exceeded TIMELINE_PREVIEW_CHARS",
  );
  check(
    page.value.items.every((item) => item.text !== undefined || item.truncated === true || item.kind === "entry"),
    "a normal item lost its text",
  );

  // The skeleton LRU of the *parent* session path must stay untouched: this is
  // exactly what reusing resolveSessionTailPage() would have broken.
  check(listSkeletonCacheForTests().length === 0, "projectTimeline filled the session-tail skeleton cache");

  // 2. A 6 MB line older than the page is free — the read stops before it.
  const headHuge = writeChildSession("head-huge", [HEADER, hugeLine("big-head", HUGE_BYTES), ...Array.from({ length: NORMAL_MESSAGES }, (_, i) => normalLine(i))]);
  const headPage = projectTimeline(headHuge, { limit: 40 });
  check(headPage.bytesRead <= 2 * JSONL_CHUNK_BYTES, `head-huge bytesRead ${headPage.bytesRead} exceeded two chunks`);
  check(headPage.items.length === 40, `head-huge items ${headPage.items.length} !== 40`);
  check(
    headPage.items.every((item) => item.truncated !== true),
    "head-huge page unexpectedly reached the 6 MB line",
  );
  check(JSON.stringify(headPage.items).length <= 32 * 1024, "head-huge page JSON is larger than 32KB");

  // 3. A 6 MB line inside the page: the response stays tiny, but locating the
  //    start of that line costs a 6 MB walk — and one such line alone consumes
  //    the whole `MAX_TIMELINE_BYTES_READ` budget, so the page holds 1 item.
  const tailHuge = writeChildSession("tail-huge", [HEADER, ...Array.from({ length: NORMAL_MESSAGES }, (_, i) => normalLine(i)), hugeLine("big-tail", HUGE_BYTES)]);
  const tailPage = timed(() => projectTimeline(tailHuge, { limit: 40 }));
  const tailNewest = tailPage.value.items.at(-1);
  check(tailPage.value.items.length >= 1, "tail-huge returned no items");
  check(tailPage.value.items.length === 1, `tail-huge items ${tailPage.value.items.length}: a 6 MB line should exhaust the page budget`);
  check(tailPage.value.hasEarlier === true, "tail-huge claimed no earlier entries after a budget stop");
  check(tailNewest.truncated === true, "tail-huge newest item is not truncated");
  check(JSON.stringify(tailPage.value.items).length <= 32 * 1024, "tail-huge page JSON is larger than 32KB");
  check(tailPage.value.bytesRead >= HUGE_BYTES, `tail-huge bytesRead ${tailPage.value.bytesRead} is below the huge line`);

  // 4. A missing child session degrades instead of throwing.
  const missing = projectTimeline(join(runRoot, "no-such-run", "run-0", "session.jsonl"), { limit: 40 });
  check(missing.degraded === "unreadable", `missing degraded ${missing.degraded}`);

  check(statSync(parentFile).size === parentStat.size, "the parent session file was modified");
  check(Number(statSync(parentFile).mtimeMs) === Number(parentStat.mtimeMs), "the parent session file was rewritten");

  console.log(`previewChars=${TIMELINE_PREVIEW_CHARS} maxChars=${MAX_TIMELINE_CHARS} maxBytesRead=${MAX_TIMELINE_BYTES_READ} chunk=${JSONL_CHUNK_BYTES}`);
  console.log(`page.items=${page.value.items.length} page.bytesRead=${page.value.bytesRead} page.fileBytes=${page.value.fileBytes} page.json=${pageJson.length} page.ms=${page.ms.toFixed(2)} skeletonCache=${listSkeletonCacheForTests().length}`);
  console.log(`headHuge.items=${headPage.items.length} headHuge.bytesRead=${headPage.bytesRead} headHuge.fileBytes=${headPage.fileBytes} headHuge.json=${JSON.stringify(headPage.items).length}`);
  console.log(`tailHuge.items=${tailPage.value.items.length} tailHuge.bytesRead=${tailPage.value.bytesRead} tailHuge.fileBytes=${tailPage.value.fileBytes} tailHuge.json=${JSON.stringify(tailPage.value.items).length} tailHuge.ms=${tailPage.ms.toFixed(2)}`);
  console.log(`missing.degraded=${missing.degraded}`);
} finally {
  rmSync(ROOT, { recursive: true, force: true });
}

if (failed) process.exitCode = 1;
