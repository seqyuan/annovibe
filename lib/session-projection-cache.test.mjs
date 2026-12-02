import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

/**
 * 持久投影索引的两件事：反向查找与**有界清扫**。
 *
 * 隔离：模块在 import 时就算出 `<agentDir>/session-projections`，所以环境变量必须
 * 在 `import()` 之前设好（本仓其它“读 agent dir”的单测同款做法）。
 */

const agentDir = mkdtempSync(join(tmpdir(), "annovibe-projcache-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const cache = await import("./session-projection-cache.ts");
const { readFileIdentity } = await import("./file-identity.ts");

const INDEX_PATH = join(agentDir, "session-projections", "index.json");

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-projcache-ws-"));
  return dir;
}

function liveSession(dir, name) {
  const path = join(dir, name);
  writeFileSync(path, `${JSON.stringify({ type: "session", id: "x" })}\n`);
  return path;
}

/** 一条“文件已不存在”的条目仍然要能写进索引 —— 清扫的对象正是它。 */
const SYNTHETIC_IDENTITY = { size: "1", mtime: "ms:1", ctime: "ms:1", ino: "1", dev: "1" };

function projectionFor(id, filePath, messageCount = 1) {
  let identity = SYNTHETIC_IDENTITY;
  try {
    identity = readFileIdentity(filePath);
  } catch {
    // 故意留下的“已删除文件”条目。
  }
  return {
    identity,
    id,
    cwd: dirname(filePath),
    created: new Date(0).toISOString(),
    messageCount,
    firstMessage: "hi",
  };
}

test("反向查找返回全部候选，invalidate 之后立刻消失", () => {
  const dir = workspace();
  try {
    const a = liveSession(dir, "a.jsonl");
    const b = liveSession(dir, "b.jsonl");
    cache.setCachedProjection(a, projectionFor("id-1", a));
    cache.setCachedProjection(b, projectionFor("id-1", b, 2));

    // 同一个 id 出现在两条路径上是 fork/迁移的正常形态；两条都要返回。
    assert.deepEqual(cache.findProjectionPathsById("id-1").sort(), [a, b].sort());

    cache.setCachedProjection(a, projectionFor("id-2", a));
    // 覆盖写会换掉 id：旧 id 不能再指向这条路径。
    assert.deepEqual(cache.findProjectionPathsById("id-2"), [a]);
    assert.deepEqual(cache.findProjectionPathsById("id-1").sort(), [b].sort());

    cache.invalidateProjection(b);
    assert.deepEqual(cache.findProjectionPathsById("id-1"), []);

    // identity 栅栏：只有与磁盘当前身份一致时缓存才算命中。
    const matching = cache.getCachedProjection(a, readFileIdentity(a));
    assert.equal(matching?.id, "id-2");
    assert.equal(cache.getCachedProjection(a, { ...readFileIdentity(a), size: "999" }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("写盘时清掉文件已不存在的条目，活的条目保留", () => {
  const dir = workspace();
  try {
    const live = liveSession(dir, "live.jsonl");
    const gone = join(dir, "deleted.jsonl");
    cache.setCachedProjection(live, projectionFor("id-live-deleted", live));
    cache.setCachedProjection(gone, projectionFor("id-gone", gone));

    cache.flushProjectionCacheForTests();

    const index = JSON.parse(readFileSync(INDEX_PATH, "utf8"));
    assert.ok(Object.hasOwn(index.entries, live), "活着的会话不该被清掉");
    assert.equal(Object.hasOwn(index.entries, gone), false, "已删除的文件必须从索引里消失");
    assert.equal(existsSync(gone), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("清扫是按次有界的，不是一次全表 stat", () => {
  const dir = workspace();
  try {
    const live = liveSession(dir, "live-bounded.jsonl");
    cache.setCachedProjection(live, projectionFor("id-live-bounded", live));
    const fabricated = 300;
    for (let i = 0; i < fabricated; i += 1) {
      const gone = join(dir, `fabricated-${i}.jsonl`);
      cache.setCachedProjection(gone, projectionFor(`id-fab-${i}`, gone));
    }

    cache.flushProjectionCacheForTests();
    let index = JSON.parse(readFileSync(INDEX_PATH, "utf8"));
    const afterFirst = Object.keys(index.entries).filter((path) => path.includes("fabricated-")).length;
    // 一次最多 256 次 existsSync：300 条伪造条目不可能一遍清完。
    assert.ok(afterFirst >= fabricated - 256, `第一遍清了 ${fabricated - afterFirst} 条，超过上限`);
    assert.ok(afterFirst > 0, "第一遍不该把 300 条全清掉");

    cache.flushProjectionCacheForTests();
    // 第二次 flush 之前必须有新的 dirty：再写一次同样的条目来触发。
    cache.setCachedProjection(live, projectionFor("id-live-bounded", live));
    cache.flushProjectionCacheForTests();
    index = JSON.parse(readFileSync(INDEX_PATH, "utf8"));
    const afterSecond = Object.keys(index.entries).filter((path) => path.includes("fabricated-")).length;
    assert.ok(afterSecond < afterFirst, "轮转游标必须让下一遍继续推进");
    assert.ok(Object.hasOwn(index.entries, live), "活着的条目在两遍之间都不能被清掉");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
