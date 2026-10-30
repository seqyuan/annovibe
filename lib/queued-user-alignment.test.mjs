import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function functionBody(source, startName, endName) {
  const start = source.indexOf(`const ${startName} = useCallback`);
  const end = source.indexOf(`const ${endName} = useCallback`);
  assert.ok(start !== -1 && end > start, `${startName} slice`);
  return source.slice(start, end);
}

test("steer and follow-up keep a pending entry id and roll the bubble back", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const source = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const slices = [
    functionBody(source, "handleSteer", "handleFollowUp"),
    functionBody(source, "handleFollowUp", "handleAbortCompaction"),
  ];
  for (const body of slices) {
    assert.match(body, /withOptimisticUserEntry\(messagesRef\.current, entryIdsRef\.current, userMsg, localId\)/);
    assert.match(body, /entryIdsRef\.current = aligned\.entryIds/);
    assert.match(body, /setEntryIds\(aligned\.entryIds\)/);
    assert.match(body, /dropOptimisticUserEntry\(messagesRef\.current, entryIdsRef\.current, userMsg, localId\)/);
    assert.match(body, /messagesRef\.current = rolled\.messages/);
    assert.match(body, /entryIdsRef\.current = rolled\.entryIds/);
    assert.match(body, /setMessages\(rolled\.messages\)/);
    assert.match(body, /setEntryIds\(rolled\.entryIds\)/);
    assert.match(body, /pendingLocalMessagesRef\.current\.delete\(localId\)/);
    assert.equal(body.includes("[...messagesRef.current, userMsg]"), false);
    assert.equal(body.includes("windowMessageCountRef"), false);
  }
});
