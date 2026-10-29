import assert from "node:assert/strict";
import test from "node:test";

const { reuseMessageIdentity, sameMessageShape } = await import("./message-identity.ts");

function user(text, timestamp = 1) {
  return { role: "user", content: text, timestamp };
}

function assistant(blocks, timestamp = 2) {
  return { role: "assistant", content: blocks, model: "m", provider: "p", timestamp };
}

test("identical arrays are returned untouched (reference equality)", () => {
  const current = [user("a"), assistant([{ type: "text", text: "b" }])];
  const incoming = [user("a"), assistant([{ type: "text", text: "b" }])];
  const next = reuseMessageIdentity(current, ["e1", "e2"], incoming, ["e1", "e2"]);
  assert.equal(next, current);
  assert.equal(next[0], current[0]);
  assert.equal(next[1], current[1]);
});

test("reuses by entry id when the position moved", () => {
  const first = user("a", 1);
  const second = assistant([{ type: "text", text: "b" }], 2);
  const current = [first, second];
  const incoming = [second, first];
  const next = reuseMessageIdentity(current, ["e2", "e1"], incoming, ["e2", "e1"]);
  assert.equal(next[0], second);
  assert.equal(next[1], first);
  assert.notEqual(next, current);
});

test("falls back to position for id-less optimistic messages", () => {
  const optimistic = user("hello", 5);
  const current = [user("older", 1), optimistic];
  const incoming = [user("older", 1), user("hello", 5)];
  const next = reuseMessageIdentity(current, ["e1", undefined], incoming, ["e1", undefined]);
  assert.equal(next[0], current[0]);
  assert.equal(next[1], optimistic);
  assert.equal(next, current);
});

test("a changed assistant block count breaks identity", () => {
  const current = [assistant([{ type: "text", text: "a" }])];
  const incoming = [
    assistant([{ type: "text", text: "a" }, { type: "text", text: "b" }]),
  ];
  const next = reuseMessageIdentity(current, ["e1"], incoming, ["e1"]);
  assert.equal(next[0], incoming[0]);
});

test("a different timestamp breaks identity", () => {
  const current = [user("a", 1)];
  const incoming = [user("a", 2)];
  const next = reuseMessageIdentity(current, ["e1"], incoming, ["e1"]);
  assert.equal(next[0], incoming[0]);
});

test("a truncated file copy does not win over the complete message", () => {
  // Same entry id / timestamp / block count, shorter text: the completion
  // overlay relies on this NOT being treated as the same content.
  const complete = assistant([{ type: "text", text: "a much longer answer" }], 7);
  const truncated = assistant([{ type: "text", text: "a much" }], 7);
  const next = reuseMessageIdentity([complete], ["e1"], [truncated], ["e1"]);
  assert.equal(next[0], truncated);
  const backwards = reuseMessageIdentity([truncated], ["e1"], [complete], ["e1"]);
  assert.equal(backwards[0], complete);
});

test("deferred thinking blocks on both sides still reuse identity", () => {
  const current = [assistant([{ type: "thinking", thinking: "" }, { type: "text", text: "x" }], 9)];
  const incoming = [assistant([{ type: "thinking", thinking: "" }, { type: "text", text: "x" }], 9)];
  assert.equal(reuseMessageIdentity(current, ["e1"], incoming, ["e1"])[0], current[0]);
});

test("a shorter incoming list always produces a new array", () => {
  const current = [user("a", 1), user("b", 2)];
  const incoming = [user("a", 1)];
  const next = reuseMessageIdentity(current, ["e1", "e2"], incoming, ["e1"]);
  assert.equal(next.length, 1);
  assert.equal(next[0], current[0]);
});

test("empty inputs are returned as-is", () => {
  assert.deepEqual(reuseMessageIdentity([], [], [], []), []);
  const incoming = [user("a")];
  assert.equal(reuseMessageIdentity([], [], incoming, []), incoming);
});

test("sameMessageShape compares role, timestamp and block count", () => {
  const left = user("a", 1);
  assert.equal(sameMessageShape(left, left), true);
  assert.equal(sameMessageShape(left, user("b", 1)), true);
  assert.equal(sameMessageShape(left, assistant([], 1)), false);
  assert.equal(sameMessageShape(left, user("a", 2)), false);
  assert.equal(
    sameMessageShape(assistant([], 3), assistant([{ type: "text", text: "x" }], 3)),
    false,
  );
  assert.equal(
    sameMessageShape(
      assistant([{ type: "text", text: "longer" }], 4),
      assistant([{ type: "text", text: "short" }], 4),
    ),
    false,
  );
});
