/**
 * Byte budget for opening a large session from the tail.
 * Does not start Next and does not treat the manual 1.8s first paint as a threshold.
 *
 * manualFirstPaintMs=1800 is the production-build hand measurement (51MB session, 0 pageerror).
 * manualLoadEarlier=50,100,150 is the 13MB / 180-message hand check.
 * A full-cache hit with bytesRead === 0 is the 51MB path that dropped a second
 * SessionManager.open (about 323ms to 0). This script does not time that.
 * The 608-entry tree projection is checked only for "middle bodies are gone".
 * The hand measurement of that tree was 53,383,474 bytes down to 7,096, and the
 * whole response 106.9MB down to 761KB. Those sizes are not equalities here.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { projectTreeForResponse } from "../lib/project-tree.ts";
import {
  JSONL_CHUNK_BYTES,
  clearSessionTailCacheForTests,
  resolveSessionTailPage,
  tailReadWithinBudget,
} from "../lib/session-tail.ts";

const dir = mkdtempSync(join(tmpdir(), "annovibe-session-open-"));
let failed = false;

function check(condition, message) {
  if (condition) return;
  failed = true;
  console.error(message);
}

try {
  const real = realpathSync(dir);
  const tmpReal = realpathSync(tmpdir());
  if (real.includes("/.pi/agent") || real.includes(`${homedir()}/.pi/agent`) || !real.startsWith(tmpReal)) {
    console.error(real);
    process.exit(2);
  }

  const hugeBytes = 6 * 1024 * 1024;
  const rows = [{
    type: "session", version: 3,
    id: "11111111-1111-1111-1111-111111111111",
    timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
  }, {
    type: "thinking_level_change", id: "th-old", parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "low",
  }, {
    type: "message", id: "m-shadow", parentId: "th-old",
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: "shadow", timestamp: 1 },
  }, {
    type: "message", id: "m-huge", parentId: "m-shadow",
    timestamp: "2026-01-01T00:00:02.000Z",
    message: { role: "user", content: "a".repeat(hugeBytes), timestamp: 1 },
  }, {
    type: "message", id: "m-kept", parentId: "m-huge",
    timestamp: "2026-01-01T00:00:03.000Z",
    message: { role: "user", content: "kept", timestamp: 1 },
  }, {
    type: "compaction", id: "c1", parentId: "m-kept",
    timestamp: "2026-01-01T00:00:04.000Z",
    summary: "sum", firstKeptEntryId: "m-kept", tokensBefore: 1,
  }, {
    type: "thinking_level_change", id: "th-new", parentId: "c1",
    timestamp: "2026-01-01T00:00:05.000Z", thinkingLevel: "medium",
  }];
  let parent = "th-new";
  for (let i = 0; i < 80; i += 1) {
    const id = `n${i}`;
    const role = i % 2 === 0 ? "user" : "assistant";
    const message = role === "assistant"
      ? { role, content: [{ type: "text", text: `a${i}` }], timestamp: 1, provider: "prov", model: "mid" }
      : { role, content: `u${i}`, timestamp: 1 };
    rows.push({ type: "message", id, parentId: parent, timestamp: "2026-01-01T00:01:00.000Z", message });
    parent = id;
  }
  rows.push({
    type: "session_info", id: "info", parentId: parent,
    timestamp: "2026-01-01T00:02:00.000Z", name: "Tail name",
  });
  const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const file = join(dir, "budget.jsonl");
  writeFileSync(file, body);
  const fileSize = Buffer.byteLength(body);

  clearSessionTailCacheForTests();
  const page = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50 });
  check(tailReadWithinBudget(page.stats, fileSize, hugeBytes, JSONL_CHUNK_BYTES), "cold tail exceeded the byte budget");
  check(page.stats.bodyBytesParsed < hugeBytes, "huge line body was parsed");
  check(page.stats.maxRetainedBytes <= JSONL_CHUNK_BYTES + 8 * 1024, "maxRetainedBytes exceeded one chunk plus an 8KB prefix");
  check(page.thinkingLevel === "medium", `thinkingLevel ${page.thinkingLevel}`);
  check(!page.entryIds.includes("m-huge"), "page included the huge line");
  check(page.cacheWrite === "none", "tail page asked to fill the full context cache");
  check(
    Buffer.byteLength(JSON.stringify({ messages: page.messages, entryIds: page.entryIds })) < 256 * 1024,
    "tail page JSON is larger than 256KB",
  );

  const warm = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50 });
  check(warm.source === "skeleton-cache", `warm source ${warm.source}`);
  check(warm.stats.bytesRead < 64 * 1024, `warm bytesRead ${warm.stats.bytesRead}`);

  const cached = resolveSessionTailPage({
    filePath: file,
    cachedFull: {
      messages: page.messages,
      entryIds: page.entryIds,
      thinkingLevel: page.thinkingLevel,
      model: page.model,
    },
    offset: 0,
    limit: 50,
  });
  check(cached.source === "full-cache", `full-cache source ${cached.source}`);
  check(cached.stats.bytesRead === 0, `full-cache bytesRead ${cached.stats.bytesRead}`);

  const marker = "MARKER_MID_12345";
  let leaf = null;
  for (let i = 607; i >= 0; i -= 1) {
    const content = (i === 300 ? marker : "m") + "y".repeat(8 * 1024);
    leaf = {
      entry: {
        type: "message",
        id: `n${i}`,
        parentId: i === 0 ? null : `n${i - 1}`,
        timestamp: "2026-01-01T00:00:00.000Z",
        message: { role: "user", content, timestamp: 1 },
      },
      children: leaf ? [leaf] : [],
    };
  }
  const projected = projectTreeForResponse([leaf]);
  const projectedJson = JSON.stringify(projected);
  check(Buffer.byteLength(projectedJson) < 64 * 1024, "projected tree JSON is larger than 64KB");
  check(!projectedJson.includes(marker), "projected tree still contains a middle-node body");

  console.log("manualFirstPaintMs=1800");
  console.log("manualLoadEarlier=50,100,150");
  console.log(`coldBytesRead=${page.stats.bytesRead} fileSize=${fileSize} bodyBytesParsed=${page.stats.bodyBytesParsed} maxRetainedBytes=${page.stats.maxRetainedBytes}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failed) process.exitCode = 1;
