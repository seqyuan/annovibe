import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readLinesBackward, utf8Prefix } = await import("./session-tail.ts");

function tempFile(name, body) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  const file = join(dir, name);
  writeFileSync(file, body);
  return { dir, file };
}

test("empty file reads nothing", () => {
  const { dir, file } = tempFile("empty.jsonl", "");
  try {
    const seen = [];
    const stats = readLinesBackward(file, (line) => {
      seen.push(line);
      return "continue";
    }, { chunkBytes: 4 });
    assert.deepEqual(seen, []);
    assert.equal(stats.fileSize, 0);
    assert.equal(stats.bytesRead, 0);
    assert.equal(stats.reachedStart, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chunk boundary does not drop or duplicate a line", () => {
  const body = '{"id":"a"}\n{"id":"b"}\n{"id":"c"}\n';
  const { dir, file } = tempFile("three.jsonl", body);
  try {
    const ids = [];
    const stats = readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "continue";
    }, { chunkBytes: 5 });
    assert.deepEqual(ids, ["c", "b", "a"]);
    assert.equal(stats.reachedStart, true);
    assert.equal(stats.bytesRead, Buffer.byteLength(body));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing trailing newline still yields the last line", () => {
  const { dir, file } = tempFile("nonewline.jsonl", '{"id":"a"}\n{"id":"b"}');
  try {
    const ids = [];
    readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "continue";
    }, { chunkBytes: 8 });
    assert.deepEqual(ids, ["b", "a"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stop does not read an earlier chunk", () => {
  const lines = ["{" + '"id":"old"' + "x".repeat(80) + "}", '{"id":"new"}'];
  const body = lines.join("\n") + "\n";
  const { dir, file } = tempFile("stop.jsonl", body);
  try {
    const ids = [];
    const stats = readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "stop";
    }, { chunkBytes: 16 });
    assert.deepEqual(ids, ["new"]);
    assert.ok(stats.bytesRead < Buffer.byteLength(body));
    assert.equal(stats.reachedStart, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a multi-megabyte line is not retained whole", () => {
  const head = Buffer.from('{"id":"huge","parentId":null,"type":"message","message":{"role":"user","content":"');
  const huge = Buffer.concat([head, Buffer.alloc(2 * 1024 * 1024, 0x61), Buffer.from('"}')]);
  const { dir, file } = tempFile("huge.jsonl", huge);
  try {
    let seen;
    const stats = readLinesBackward(file, (line) => {
      seen = line;
      return "continue";
    }, { chunkBytes: 64 * 1024 });
    assert.equal(seen.bytes, undefined);
    assert.ok(seen.prefix.length <= 8 * 1024);
    assert.equal(seen.prefix.startsWith('{"id":"huge"'), true);
    assert.ok(stats.maxRetainedBytes <= 64 * 1024 + 8 * 1024);
    assert.equal(seen.byteLength, huge.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("utf8Prefix does not split an emoji", () => {
  const buf = Buffer.from("hi😀", "utf8");
  const cut = buf.length - 1;
  const text = utf8Prefix(buf, cut);
  assert.equal(Buffer.from(text, "utf8").equals(buf.subarray(0, Buffer.byteLength(text))), true);
  assert.equal(text.includes("\uFFFD"), false);
});

const { scanTopLevelFields, skeletonSuffixIsEnough } = await import("./session-tail.ts");

function skel(partial) {
  return { byteOffset: 0, byteLength: 1, deferredBody: false, timestamp: "t", ...partial };
}

test("scanner keeps the depth-1 id and ignores id text inside content", () => {
  const line = '{"type":"message","id":"real","parentId":null,"timestamp":"t","message":{"role":"user","content":"see \\"id\\":\\"fake\\""}}';
  const scan = scanTopLevelFields(line);
  assert.equal(scan.fields.id, "real");
  assert.equal(scan.fields.parentId, null);
  assert.equal(scan.message.role, "user");
  assert.equal(scan.ended, true);
});

test("scanner stops cleanly when the prefix ends inside a string", () => {
  const scan = scanTopLevelFields('{"type":"message","id":"real","message":{"role":"user","content":"abc');
  assert.equal(scan.fields.id, "real");
  assert.equal(scan.message.role, "user");
  assert.equal(scan.ended, false);
});

test("compaction bound is not enough when thinkingLevel sits in the unread prefix", () => {
  const suffix = [
    skel({ id: "m3", parentId: "m2", type: "message", role: "user" }),
    skel({ id: "c1", parentId: "m3", type: "compaction", firstKeptEntryId: "m3" }),
    skel({ id: "m4", parentId: "c1", type: "message", role: "assistant", provider: "p", modelId: "m" }),
  ];
  assert.equal(skeletonSuffixIsEnough(suffix), false);

  const enough = [
    skel({ id: "m3", parentId: "missing", type: "message", role: "user" }),
    skel({ id: "c1", parentId: "m3", type: "compaction", firstKeptEntryId: "m3" }),
    skel({ id: "th", parentId: "c1", type: "thinking_level_change", thinkingLevel: "medium" }),
    skel({ id: "m4", parentId: "th", type: "message", role: "assistant", provider: "p", modelId: "m" }),
  ];
  assert.equal(skeletonSuffixIsEnough(enough), true);
});

const {
  buildContextEntries,
  sessionEntryToContextMessages,
  buildSessionContext,
} = await import("@earendil-works/pi-coding-agent");
const {
  contextProducingIds,
  projectProducingMessages,
  contextSettingsFromEntries,
  sliceAlignedPage,
  resolveSessionTailPage,
  resolveTailLeafId,
  shouldUseFullContextCache,
  selectFullReadLeaf,
  clearSessionTailCacheForTests,
  tailReadWithinBudget,
  shallowCopyEntries,
  skeletonsToSdkEntries,
  previewFromEntry,
  retainedSkeletonBytes,
  listSkeletonCacheForTests,
  cachedSkeletonsForTests,
  MAX_SKELETON_BYTES,
} = await import("./session-tail.ts");

function msg(id, parentId, role, content = "x") {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role,
      content,
      timestamp: 1,
      provider: role === "assistant" ? "prov" : undefined,
      model: role === "assistant" ? "mid" : undefined,
    },
  };
}

const full = [
  { type: "thinking_level_change", id: "th", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "high" },
  msg("m1", "th", "user", "huge"),
  msg("m2", "m1", "assistant"),
  msg("m3", "m2", "user"),
  { type: "compaction", id: "c1", parentId: "m3", timestamp: "2026-01-01T00:00:04.000Z", summary: "sum", firstKeptEntryId: "m3", tokensBefore: 1 },
  msg("m4", "c1", "user"),
  msg("m5", "m4", "assistant"),
];

function sdkIds(entries, leaf) {
  return buildContextEntries(entries, leaf)
    .filter((entry) => sessionEntryToContextMessages(entry).length > 0)
    .map((entry) => entry.id);
}

test("truncated skeletons keep the same producing ids as the full log", () => {
  const suffix = full.filter((entry) => !["th", "m1", "m2"].includes(entry.id));
  assert.deepEqual(contextProducingIds(full, "m5"), sdkIds(full, "m5"));
  assert.deepEqual(contextProducingIds(suffix, "m5"), sdkIds(full, "m5"));
  assert.deepEqual(sdkIds(full, "m5"), ["c1", "m3", "m4", "m5"]);
});

test("settings on the truncated log are not used until thinking is present", () => {
  const suffix = full.filter((entry) => !["th", "m1", "m2"].includes(entry.id));
  assert.equal(buildSessionContext(full, "m5").thinkingLevel, "high");
  assert.equal(contextSettingsFromEntries(suffix, "m5").thinkingLevel, "off");
  assert.equal(contextSettingsFromEntries(full, "m5").thinkingLevel, "high");
  assert.deepEqual(contextSettingsFromEntries(full, "m5").model, { provider: "prov", modelId: "mid" });
});

test("compaction summary and branch summary use the existing visible text", () => {
  const entries = [
    { type: "compaction", id: "c1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", summary: "sum", firstKeptEntryId: "m0", tokensBefore: 1 },
    { type: "branch_summary", id: "bs", parentId: "c1", timestamp: "2026-01-01T00:00:01.000Z", summary: "branched", fromId: "m0" },
  ];
  const projected = projectProducingMessages(entries);
  assert.equal(projected.entryIds.join(), "c1,bs");
  assert.equal(projected.messages[0].role, "user");
  assert.match(projected.messages[0].content, /compacted into the following summary:\*\n\nsum$/);
  assert.equal(projected.messages[1].role, "custom");
  assert.equal(projected.messages[1].customType, "branch-summary");
  assert.match(projected.messages[1].content, /returned with this summary:\*\n\nbranched$/);
});

test("compaction systemMessage aligns entryIds 1:1 with messages", () => {
  const entry = {
    type: "compaction",
    id: "c1",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    summary: "sum",
    firstKeptEntryId: "m0",
    tokensBefore: 1,
    systemMessage: { role: "system", content: "sys", timestamp: 1 },
  };
  const projected = projectProducingMessages([entry]);
  assert.deepEqual(projected.entryIds, ["c1:extra:0", "c1"]);
  assert.equal(projected.messages.length, 2);
  assert.equal(projected.messages[0].role, "system");
  assert.equal(projected.messages[1].role, "user");
});

test("paged window with systemMessage keeps message and entryId aligned", () => {
  const entries = [
    {
      type: "compaction", id: "c1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z",
      summary: "sum", firstKeptEntryId: "u0", tokensBefore: 1,
      systemMessage: { role: "system", content: "sys", timestamp: 1 },
    },
    { type: "message", id: "u0", parentId: "c1", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "u0", timestamp: 1 } },
    { type: "message", id: "a0", parentId: "u0", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "a0" }], timestamp: 1, provider: "p", model: "m" } },
    { type: "message", id: "u1", parentId: "a0", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "u1", timestamp: 1 } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "a1" }], timestamp: 1, provider: "p", model: "m" } },
  ];
  const projected = projectProducingMessages(entries);
  assert.equal(projected.messages.length, projected.entryIds.length);
  assert.equal(projected.messages.length, 6);
  const roles = projected.messages.map((message) => message.role);
  const page = sliceAlignedPage(roles, 0, 4);
  const messages = projected.messages.slice(page.start, page.end);
  const entryIds = projected.entryIds.slice(page.start, page.end);
  assert.equal(messages.length, entryIds.length);
  assert.equal(messages[0].role, "user");
  assert.equal(entryIds[0], "u0");
  assert.equal(entryIds[entryIds.length - 1], "a1");
});

test("a short session is returned whole", () => {
  const roles = ["user", "assistant", "user", "assistant"];
  const page = sliceAlignedPage(roles, 0, 50);
  assert.deepEqual(page, { start: 0, end: 4, hasMore: false });
});

test("tool result pulls the assistant and the user onto the same page", () => {
  const roles = ["user", "assistant", "toolResult", "user", "assistant", "toolResult"];
  const page = sliceAlignedPage(roles, 0, 2);
  assert.deepEqual(page, { start: 3, end: 6, hasMore: true });
  assert.equal(roles[page.start], "user");
  const older = sliceAlignedPage(roles, page.end - page.start, 2);
  assert.deepEqual(older, { start: 0, end: 3, hasMore: false });
});

test("pages abut and cover every message once", () => {
  const roles = [
    "user", "assistant", "toolResult", "bashExecution",
    "user", "assistant", "custom",
    "user", "assistant", "toolResult", "assistant",
  ];
  let offset = 0;
  const seen = new Array(roles.length).fill(false);
  let guard = 0;
  while (offset < roles.length && guard < 20) {
    const page = sliceAlignedPage(roles, offset, 2);
    assert.equal(page.end, roles.length - offset);
    assert.ok(page.end > page.start);
    for (let i = page.start; i < page.end; i += 1) {
      assert.equal(seen[i], false);
      seen[i] = true;
    }
    if (!page.hasMore) {
      assert.equal(page.start, 0);
      break;
    }
    offset += page.end - page.start;
    guard += 1;
  }
  assert.equal(seen.every(Boolean), true);
});

test("offset past the end is an empty page", () => {
  assert.deepEqual(sliceAlignedPage(["user", "assistant"], 5, 50), {
    start: 0, end: 0, hasMore: false,
  });
});

test("a 300-message turn stops at the hard cap", () => {
  const roles = ["user", ...Array.from({ length: 299 }, () => "assistant")];
  const page = sliceAlignedPage(roles, 0, 50);
  assert.equal(page.end, roles.length);
  assert.equal(page.hasMore, true);
  assert.ok(page.start > 0);
  assert.ok(page.end - page.start <= 200);
  assert.ok(page.end - page.start <= 50 + 40);
  assert.notEqual(roles[page.start], "user");
});

function writeBudgetFixture(dir, { hugeBytes }) {
  const rows = [];
  const push = (obj) => rows.push(obj);
  push({
    type: "session", version: 3,
    id: "11111111-1111-1111-1111-111111111111",
    timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
  });
  push({ type: "thinking_level_change", id: "th-old", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "low" });
  push({ type: "message", id: "m-shadow", parentId: "th-old", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "shadow", timestamp: 1 } });
  push({
    type: "message", id: "m-huge", parentId: "m-shadow", timestamp: "2026-01-01T00:00:02.000Z",
    message: { role: "user", content: "a".repeat(hugeBytes), timestamp: 1 },
  });
  push({ type: "message", id: "m-kept", parentId: "m-huge", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "kept", timestamp: 1 } });
  push({ type: "compaction", id: "c1", parentId: "m-kept", timestamp: "2026-01-01T00:00:04.000Z", summary: "sum", firstKeptEntryId: "m-kept", tokensBefore: 1 });
  push({ type: "thinking_level_change", id: "th-new", parentId: "c1", timestamp: "2026-01-01T00:00:05.000Z", thinkingLevel: "medium" });
  let parent = "th-new";
  for (let i = 0; i < 80; i += 1) {
    const id = `n${i}`;
    const role = i % 2 === 0 ? "user" : "assistant";
    const message = role === "assistant"
      ? { role, content: [{ type: "text", text: `a${i}` }], timestamp: 1, provider: "prov", model: "mid" }
      : { role, content: `u${i}`, timestamp: 1 };
    push({ type: "message", id, parentId: parent, timestamp: "2026-01-01T00:01:00.000Z", message });
    parent = id;
  }
  push({ type: "session_info", id: "info", parentId: parent, timestamp: "2026-01-01T00:02:00.000Z", name: "Tail name" });
  const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const file = join(dir, "budget.jsonl");
  writeFileSync(file, body);
  return { file, fileSize: Buffer.byteLength(body), hugeBytes };
}

test("compacted tail does not parse the shadowed huge line", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  try {
    const fixture = writeBudgetFixture(dir, { hugeBytes: 200 * 1024 });
    const page = resolveSessionTailPage({
      filePath: fixture.file,
      offset: 0,
      limit: 50,
      chunkBytes: 64 * 1024,
    });
    assert.equal(page.cacheWrite, "none");
    assert.equal(page.source, "scan");
    assert.equal(page.stats.reachedStart, true);
    assert.equal(page.thinkingLevel, "medium");
    assert.deepEqual(page.model, { provider: "prov", modelId: "mid" });
    assert.equal(page.name, "Tail name");
    assert.equal(page.messages.length, page.entryIds.length);
    assert.equal(page.totalMessages > 50, true);
    assert.equal(page.hasMore, true);
    assert.equal(page.entryIds.includes("m-huge"), false);
    assert.equal(page.entryIds.includes("c1"), false);
    assert.deepEqual(page.compactions, [{ entryId: "c1", shadowedCount: 2 }]);
    assert.equal(tailReadWithinBudget(page.stats, fixture.fileSize, fixture.hugeBytes, 64 * 1024), true);

    const warm = resolveSessionTailPage({
      filePath: fixture.file,
      offset: 0,
      limit: 50,
      chunkBytes: 64 * 1024,
    });
    assert.equal(warm.source, "skeleton-cache");
    assert.ok(warm.stats.bytesRead < 64 * 1024);
    assert.deepEqual(warm.entryIds, page.entryIds);

    const withEntry = page.skeletons.find((item) => item.entry);
    assert.ok(withEntry);
    const copy = page.treeEntries.find((entry) => entry.id === withEntry.id);
    assert.notEqual(copy, withEntry.entry);
    if (withEntry.entry.message) assert.notEqual(copy.message, withEntry.entry.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("full-cache slice reads no bytes and does not mutate the cached message", () => {
  clearSessionTailCacheForTests();
  const cachedMessage = { role: "assistant", content: [{ type: "thinking", thinking: "secret" }], timestamp: 1 };
  const cached = {
    messages: [
      { role: "user", content: "q", timestamp: 1 },
      cachedMessage,
    ],
    entryIds: ["u", "a"],
    thinkingLevel: "off",
    model: null,
    compactions: [{ entryId: "older", shadowedCount: 4 }],
  };
  const page = resolveSessionTailPage({
    filePath: join(tmpdir(), "does-not-need-to-exist.jsonl"),
    cachedFull: cached,
    offset: 0,
    limit: 50,
    mapMessage: (message) => (
      message.role === "assistant"
        ? { ...message, content: message.content.map((block) => ({ ...block, thinking: "" })) }
        : message
    ),
  });
  assert.equal(page.source, "full-cache");
  assert.equal(page.stats.bytesRead, 0);
  assert.equal(page.cacheWrite, "none");
  assert.equal(cachedMessage.content[0].thinking, "secret");
  assert.equal(page.hasMore, false);
  assert.equal(page.messages.length, 2);
  assert.deepEqual(page.compactions, [{ entryId: "older", shadowedCount: 4 }]);
});

test("an uncompacted cold read may scan every byte but must not parse the huge line", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  try {
    const hugeBytes = 200 * 1024;
    const rows = [{
      type: "session", version: 3,
      id: "22222222-2222-2222-2222-222222222222",
      timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
    }, {
      type: "thinking_level_change", id: "th", parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "high",
    }, {
      type: "message", id: "huge", parentId: "th", timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "a".repeat(hugeBytes), timestamp: 1 },
    }];
    let parent = "huge";
    for (let i = 0; i < 60; i += 1) {
      const id = `u${i}`;
      const role = i % 2 === 0 ? "assistant" : "user";
      const message = role === "assistant"
        ? { role, content: [{ type: "text", text: `a${i}` }], timestamp: 1, provider: "prov", model: "mid" }
        : { role, content: `m${i}`, timestamp: 1 };
      rows.push({ type: "message", id, parentId: parent, timestamp: "2026-01-01T00:00:02.000Z", message });
      parent = id;
    }
    const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
    const file = join(dir, "linear.jsonl");
    writeFileSync(file, body);
    const page = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50, chunkBytes: 64 * 1024 });
    assert.equal(page.totalMessages, 61);
    assert.equal(page.hasMore, true);
    assert.equal(page.entryIds.includes("huge"), false);
    assert.equal(page.thinkingLevel, "high");
    assert.equal(page.stats.reachedStart, true);
    assert.ok(page.stats.bodyBytesParsed < hugeBytes);
    assert.ok(page.stats.maxRetainedBytes <= 64 * 1024 + 8 * 1024);
    assert.equal(page.cacheWrite, "none");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a long line missing role falls back without parsing the body", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  try {
    const hugeBytes = 200 * 1024;
    const rows = [{
      type: "session", version: 3,
      id: "33333333-3333-3333-3333-333333333333",
      timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
    }, {
      type: "message",
      id: "bad",
      parentId: null,
      timestamp: "2026-01-01T00:00:01.000Z",
      message: { content: "a".repeat(hugeBytes), role: "user", timestamp: 1 },
    }];
    const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
    const file = join(dir, "bad.jsonl");
    writeFileSync(file, body);
    const page = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50, chunkBytes: 64 * 1024 });
    assert.equal(page.source, "fallback");
    assert.equal(page.cacheWrite, "none");
    assert.ok(page.stats.bodyBytesParsed < hugeBytes);
    assert.ok(page.stats.maxRetainedBytes <= 64 * 1024 + 8 * 1024);
    assert.equal(page.stats.reachedStart, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shallow copies do not alias a frozen entry", () => {
  const entry = Object.freeze({
    type: "message",
    id: "a",
    parentId: null,
    timestamp: "t",
    message: Object.freeze({ role: "user", content: "hi", timestamp: 1 }),
  });
  const copies = shallowCopyEntries([entry]);
  assert.notEqual(copies[0], entry);
  assert.notEqual(copies[0].message, entry.message);
  assert.equal(copies[0].message.content, "hi");
});

const { projectTreeForResponse } = await import("./project-tree.ts");

function linkTree(entries) {
  const nodes = new Map(entries.map((entry) => [entry.id, { entry, children: [] }]));
  const roots = [];
  for (const entry of entries) {
    const node = nodes.get(entry.id);
    if (entry.parentId && nodes.has(entry.parentId)) nodes.get(entry.parentId).children.push(node);
    else roots.push(node);
  }
  return roots;
}

test("a 20-node chain still projects down to root plus leaf", () => {
  function messageEntry(id) {
    return {
      type: "message",
      id,
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: id, timestamp: 1 },
    };
  }
  function node(id, children = []) {
    return { entry: messageEntry(id), children };
  }
  let tail = node("n19");
  for (let i = 18; i >= 0; i -= 1) tail = node(`n${i}`, [tail]);
  const projected = projectTreeForResponse([tail]);
  assert.equal(projected[0].children.length, 1);
  assert.equal(projected[0].children[0].compressedEntryIds.length + 1, 19);
  assert.equal(projected[0].children[0].entry.id, "n19");
});

test("deferred skeleton preview is not copied into SDK message content", () => {
  const preview = "SECRET_PREVIEW_DO_NOT_PROJECT";
  const [entry] = skeletonsToSdkEntries([{
    byteOffset: 0,
    byteLength: 10,
    id: "m",
    parentId: null,
    type: "message",
    timestamp: "t",
    role: "user",
    deferredBody: true,
    preview,
  }]);
  assert.equal(entry.message.content, "");
  assert.equal(JSON.stringify(entry).includes(preview), false);
  assert.equal(previewFromEntry({
    type: "message",
    id: "m",
    parentId: null,
    timestamp: "t",
    message: { role: "user", content: `${"a".repeat(200)} tail`, timestamp: 1 },
  }).length, 160);
});

test("cached skeletons drop entry bodies and keep one version per path", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-cache-"));
  try {
    const count = 3000;
    const bodyChars = 2048;
    const lines = [JSON.stringify({
      type: "session", version: 3,
      id: "44444444-4444-4444-4444-444444444444",
      timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
    })];
    let parent = null;
    for (let i = 0; i < count; i += 1) {
      const id = `m${i}`;
      const role = i % 2 === 0 ? "user" : "assistant";
      let text = "x".repeat(bodyChars);
      if (i === 0) text = `FIRST_MESSAGE_START ${text}`;
      if (i === count - 2) text = `${text}TAIL_BODY_MARKER`;
      const message = role === "assistant"
        ? { role, content: [{ type: "text", text }], timestamp: 1, provider: "prov", model: "mid" }
        : { role, content: text, timestamp: 1 };
      lines.push(JSON.stringify({
        type: "message", id, parentId: parent, timestamp: "2026-01-01T00:00:00.000Z", message,
      }));
      parent = id;
    }
    const body = `${lines.join("\n")}\n`;
    const file = join(dir, "many.jsonl");
    writeFileSync(file, body);
    const fileSize = Buffer.byteLength(body);

    const cold = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50 });
    assert.equal(cold.source, "scan");
    assert.ok(cold.skeletons.some((sk) => sk.entry));
    assert.ok(cold.firstMessage.length > 160);
    assert.ok(cold.firstMessage.startsWith("FIRST_MESSAGE_START"));

    const listed = listSkeletonCacheForTests().filter((item) => item.filePath === file);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].withEntry, 0);
    const retained = listed[0].retainedBytes;
    assert.ok(
      retained < 1024 * 1024 || retained < fileSize * 0.2,
      `retainedSkeletonBytes ${retained} fileSize ${fileSize}`,
    );
    assert.ok(retainedSkeletonBytes() <= MAX_SKELETON_BYTES);
    assert.ok(cold.skeletons.some((sk) => sk.entry), "caching must not mutate the in-flight skeletons");

    const cached = cachedSkeletonsForTests(file);
    assert.equal(cached.some((sk) => sk.entry), false);
    const sdkBlob = JSON.stringify(skeletonsToSdkEntries(cached));
    assert.equal(sdkBlob.includes("FIRST_MESSAGE_START"), false);
    assert.equal(sdkBlob.includes("TAIL_BODY_MARKER"), false);

    const warm = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50 });
    assert.equal(warm.source, "skeleton-cache");
    assert.ok(warm.firstMessage.startsWith("FIRST_MESSAGE_START"));
    assert.ok(warm.firstMessage.length <= 160);
    assert.ok(JSON.stringify(warm.messages).includes("TAIL_BODY_MARKER"));
    assert.equal(JSON.stringify(warm.messages).includes("FIRST_MESSAGE_START"), false);
    const root = warm.treeEntries.find((entry) => entry.id === "m0");
    assert.equal(typeof root.message.content, "string");
    assert.ok(root.message.content.startsWith("FIRST_MESSAGE_START"));
    assert.ok(root.message.content.length <= 160);
    const tree = projectTreeForResponse(linkTree(warm.treeEntries));
    assert.ok(JSON.stringify(tree).includes("FIRST_MESSAGE_START"));

    writeFileSync(file, `${body}{"type":"session_info","id":"info2","parentId":"${parent}","timestamp":"2026-01-01T00:03:00.000Z","name":"renamed"}\n`);
    const rewritten = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50 });
    assert.equal(rewritten.source, "scan");
    assert.equal(rewritten.name, "renamed");
    const versions = listSkeletonCacheForTests().filter((item) => item.filePath === file);
    assert.equal(versions.length, 1);
    assert.equal(versions[0].withEntry, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function branchFixture(dir) {
  const rows = [{
    type: "session",
    version: 3,
    id: "44444444-4444-4444-4444-444444444444",
    timestamp: "2026-01-01T00:00:00.000Z",
    cwd: "/tmp/annovibe-branch",
  }];
  rows.push({
    type: "message",
    id: "root",
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: "root-text", timestamp: 1 },
  });
  let parent = "root";
  for (let i = 0; i <= 5; i += 1) {
    const id = `s${i}`;
    rows.push({
      type: "message",
      id,
      parentId: parent,
      timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "user", content: `side-${i}`, timestamp: 1 },
    });
    parent = id;
  }
  rows.push({
    type: "message",
    id: "t0",
    parentId: "root",
    timestamp: "2026-01-01T00:00:03.000Z",
    message: { role: "user", content: "tip-0", timestamp: 1 },
  });
  rows.push({
    type: "message",
    id: "t1",
    parentId: "t0",
    timestamp: "2026-01-01T00:00:04.000Z",
    message: { role: "user", content: "tip-1", timestamp: 1 },
  });
  const file = join(dir, "branch.jsonl");
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return file;
}

test("resolveTailLeafId uses a known leaf and falls back to the file tip", () => {
  const known = ["root", "s5", "t1"];
  assert.equal(resolveTailLeafId(null, known, "t1"), "t1");
  assert.equal(resolveTailLeafId("s5", known, "t1"), "s5");
  assert.equal(resolveTailLeafId("s5:extra:0", known, "t1"), "s5");
  assert.equal(resolveTailLeafId("missing", known, "t1"), "t1");
  assert.equal(resolveTailLeafId("", known, "t1"), "t1");
});

test("full-context cache is only reused for the same leaf", () => {
  assert.equal(shouldUseFullContextCache("t1", null), true);
  assert.equal(shouldUseFullContextCache("t1", "t1"), true);
  assert.equal(shouldUseFullContextCache("s5", "s5:extra:0"), true);
  assert.equal(shouldUseFullContextCache("t1", "s5"), false);
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: "s5",
    knownIds: ["root", "s5", "t1"],
  }), { leafId: "s5", writeContextCache: false });
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: "missing",
    knownIds: ["t1"],
  }), { leafId: "t1", writeContextCache: true });
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: null,
    knownIds: ["t1"],
  }), { leafId: "t1", writeContextCache: true });
});

test("leafId tail is that leaf, and a foreign full cache is not sliced for it", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-leaf-"));
  try {
    const file = branchFixture(dir);
    const side = resolveSessionTailPage({
      filePath: file,
      leafId: "s5",
      offset: 0,
      limit: 2,
    });
    const sideText = JSON.stringify(side.messages);
    assert.equal(side.leafId, "s5");
    assert.equal(sideText.includes("side-5"), true);
    assert.equal(sideText.includes("side-4"), true);
    assert.equal(sideText.includes("side-0"), false);
    assert.equal(sideText.includes("tip-1"), false);
    assert.equal(side.totalMessages, 7);
    assert.equal(side.hasMore, true);
    assert.equal(side.messages.length, side.entryIds.length);

    const older = resolveSessionTailPage({
      filePath: file,
      leafId: "s5:extra:0",
      offset: 2,
      limit: 2,
    });
    const olderText = JSON.stringify(older.messages);
    assert.equal(older.leafId, "s5");
    assert.equal(olderText.includes("side-2"), true);
    assert.equal(olderText.includes("side-3"), true);
    assert.equal(olderText.includes("side-5"), false);
    assert.equal(olderText.includes("tip-1"), false);

    const tip = resolveSessionTailPage({
      filePath: file,
      offset: 0,
      limit: 50,
    });
    const tipText = JSON.stringify(tip.messages);
    assert.equal(tip.leafId, "t1");
    assert.equal(tipText.includes("tip-1"), true);
    assert.equal(tipText.includes("side-5"), false);

    const unknown = resolveSessionTailPage({
      filePath: file,
      leafId: "missing",
      offset: 0,
      limit: 50,
    });
    assert.equal(unknown.leafId, "t1");
    assert.equal(JSON.stringify(unknown.messages).includes("tip-1"), true);

    const cached = resolveSessionTailPage({
      filePath: file,
      cachedFull: {
        messages: [{ role: "user", content: "tip-only", timestamp: 1 }],
        entryIds: ["t1"],
        thinkingLevel: "off",
        model: null,
      },
      cachedLeafId: "t1",
      leafId: "s5",
      offset: 0,
      limit: 50,
    });
    assert.equal(cached.source === "full-cache", false);
    assert.equal(cached.leafId, "s5");
    assert.equal(JSON.stringify(cached.messages).includes("side-5"), true);
    assert.equal(JSON.stringify(cached.messages).includes("tip-only"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
