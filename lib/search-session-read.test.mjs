import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { MAX_SEARCH_MS } = await import("./search-budget.ts");
const {
  consumeJsonlChunksUntilBudget,
  readSearchSessionFile,
} = await import("./search-session-read.ts");
const {
  clearSessionEntriesCacheForTests,
  getSessionEntries,
} = await import("./session-entries-cache.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function line(id, text) {
  return JSON.stringify({
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: text, timestamp: 1 },
  }) + "\n";
}

test("the reader stops calling read after the clock expires", () => {
  let reads = 0;
  let nowCalls = 0;
  const chunks = [line("m1", "one"), line("m2", "two"), line("m3", "three")];
  const result = consumeJsonlChunksUntilBudget({
    read: () => {
      const next = chunks[reads];
      reads += 1;
      return next ? Buffer.from(next) : null;
    },
    startedAt: 1_000,
    now: () => {
      nowCalls += 1;
      return nowCalls === 1 ? 1_000 : 1_000 + MAX_SEARCH_MS;
    },
    scannedSessions: 0,
  });
  assert.equal(reads, 1);
  assert.equal(result.stopped, true);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, "m1");
});

test("an already expired budget does not read", () => {
  let reads = 0;
  const result = consumeJsonlChunksUntilBudget({
    read: () => {
      reads += 1;
      return Buffer.from(line("m1", "one"));
    },
    startedAt: 1_000,
    now: () => 1_000 + MAX_SEARCH_MS,
    scannedSessions: 0,
  });
  assert.equal(reads, 0);
  assert.deepEqual(result.entries, []);
  assert.equal(result.stopped, true);
});

test("a line split across chunks is one entry when the budget holds", () => {
  const raw = line("m1", "hello");
  const mid = Math.floor(raw.length / 2);
  const chunks = [Buffer.from(raw.slice(0, mid)), Buffer.from(raw.slice(mid))];
  let index = 0;
  const result = consumeJsonlChunksUntilBudget({
    read: () => chunks[index++] ?? null,
    startedAt: 0,
    now: () => 0,
    scannedSessions: 0,
  });
  assert.equal(result.stopped, false);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, "m1");
});

test("reading a file does not rewrite it and an aborted read is not a full cache entry", () => {
  clearSessionEntriesCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-search-read-"));
  try {
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: dir,
    });
    const m1 = JSON.stringify({
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "one", timestamp: 1 },
    });
    const m2 = JSON.stringify({
      type: "message",
      id: "m2",
      parentId: "m1",
      timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "user", content: "two", timestamp: 2 },
    });
    const m3 = JSON.stringify({
      type: "message",
      id: "m3",
      parentId: "m2",
      timestamp: "2026-01-01T00:00:03.000Z",
      message: { role: "user", content: "three", timestamp: 3 },
    });
    const file = join(dir, "s.jsonl");
    const body = [header, m1, m2, m3].join("\n");
    writeFileSync(file, body);
    const before = readFileSync(file);
    assert.notEqual(before[before.length - 1], 0x0a);

    const fullRead = readSearchSessionFile(file, {
      startedAt: 0,
      now: () => 0,
      scannedSessions: 0,
    });
    assert.equal(fullRead.stopped, false);
    assert.equal(fullRead.entries.at(-1)?.id, "m3");
    assert.deepEqual(readFileSync(file), before);

    // 清掉完整读取可能留下的缓存，让下面的 getSessionEntries 只反映这次中止读取。
    clearSessionEntriesCacheForTests();
    let checks = 0;
    const firstLineBytes = Buffer.byteLength(`${header}\n`);
    const stopped = readSearchSessionFile(file, {
      startedAt: 1_000,
      now: () => (checks++ === 0 ? 1_000 : 1_000 + MAX_SEARCH_MS),
      scannedSessions: 0,
    }, { chunkBytes: firstLineBytes });
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.entries.length, 1);
    assert.equal(stopped.entries[0].type, "session");
    assert.deepEqual(readFileSync(file), before);

    // 这里不要 clear。半份解析若被写进 entries LRU，得到的长度是 1 而不是 3。
    // getSessionEntries 可能给没有结尾换行的文件补换行，所以字节比较放在它前面。
    const full = getSessionEntries(file);
    assert.equal(full.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearSessionEntriesCacheForTests();
  }
});

test("the N-th session is still read and only the N+1-th stops", () => {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-search-cap-"));
  const file = join(dir, "s.jsonl");
  writeFileSync(file, [line("m1", "one"), line("m2", "two"), line("m3", "three")].join(""));
  const budget = (scannedSessions) => ({
    startedAt: 0,
    now: () => 0,
    scannedSessions,
    maxSessions: 2,
  });
  try {
    // Session 1 of 2: one session already read before this file.
    const first = readSearchSessionFile(file, budget(0));
    assert.equal(first.stopped, false);
    assert.equal(first.entries.at(-1)?.id, "m3");

    // Session 2 of 2 (N): `scannedSessions` is the count *before* this file, so
    // the boundary session must still be read in full. Passing the incremented
    // count made this return zero entries and flag `truncated`.
    const last = readSearchSessionFile(file, budget(1));
    assert.equal(last.stopped, false);
    assert.equal(last.entries.at(-1)?.id, "m3");

    // Session 3 of 2 (N+1): the cap is reached, nothing is read.
    assert.deepEqual(readSearchSessionFile(file, budget(2)), { entries: [], stopped: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the session cap is enforced at the chunk level too", () => {
  let reads = 0;
  const chunks = [line("m1", "one")];
  const insideCap = consumeJsonlChunksUntilBudget({
    read: () => {
      const next = chunks[reads];
      reads += 1;
      return next ? Buffer.from(next) : null;
    },
    startedAt: 0,
    now: () => 0,
    scannedSessions: 1,
    maxSessions: 2,
  });
  assert.equal(insideCap.stopped, false);
  assert.equal(insideCap.entries.length, 1);

  let cappedReads = 0;
  const atCap = consumeJsonlChunksUntilBudget({
    read: () => {
      cappedReads += 1;
      return Buffer.from(line("m1", "one"));
    },
    startedAt: 0,
    now: () => 0,
    scannedSessions: 2,
    maxSessions: 2,
  });
  assert.equal(cappedReads, 0);
  assert.deepEqual(atCap, { entries: [], stopped: true });
});

test("search keeps the byte cap and the session-list lstat guard, and does not parse through the entries cache", () => {
  const route = readFileSync(join(root, "app/api/search/route.ts"), "utf8");
  const reader = readFileSync(join(root, "lib/search-session-read.ts"), "utf8");
  const list = readFileSync(join(root, "lib/session-reader.ts"), "utf8");
  assert.equal(route.includes("getSessionEntries"), false);
  assert.equal(route.includes("takeEntriesWithinSearchBudget"), false);
  assert.match(route, /shouldSkipSearchFile/);
  assert.match(route, /listAllSessions/);
  assert.ok(route.indexOf("shouldSkipSearchFile") < route.indexOf("readSearchSessionFile"));
  assert.match(reader, /consumeJsonlChunksUntilBudget/);
  assert.match(reader, /readSync/);
  assert.equal(reader.includes("readFileSync"), false);
  assert.equal(reader.includes("getSessionEntries"), false);
  assert.equal(reader.includes("SessionManager"), false);
  assert.equal(reader.includes("loadEntriesFromFile"), false);
  assert.match(list, /isSessionChildDirectory/);
  assert.match(list, /isSessionFileInsideRoot/);
  // The reader receives the count *before* the current file; incrementing
  // first shifted the cap by one session and mis-flagged `truncated`.
  assert.match(route, /const scannedBefore = scannedSessions;/);
  assert.match(route, /scannedSessions:\s*scannedBefore/);
  assert.ok(route.indexOf("const scannedBefore = scannedSessions;") < route.indexOf("scannedSessions += 1"));
});
