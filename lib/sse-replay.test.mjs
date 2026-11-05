import assert from "node:assert/strict";
import test from "node:test";

const { planEventReplay } = await import("./sse-replay.ts");

test("planEventReplay resumes a contiguous epoch cursor", () => {
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-a",
    nextSequence: 13,
    events: [{ __eventSequence: 10 }, { __eventSequence: 11 }, { __eventSequence: 12 }],
    afterEventId: "epoch-a:10",
  }), { afterSequence: 10, replayGap: false });
});

test("planEventReplay reports a truncated replay buffer", () => {
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-a",
    nextSequence: 25,
    events: [{ __eventSequence: 20 }, { __eventSequence: 21 }],
    afterEventId: "epoch-a:7",
  }), { afterSequence: undefined, replayGap: true });
});

test("planEventReplay reports a changed stream epoch", () => {
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-new",
    nextSequence: 3,
    events: [{ __eventSequence: 1 }, { __eventSequence: 2 }],
    afterEventId: "epoch-old:99",
  }), { afterSequence: undefined, replayGap: true });
});

test("planEventReplay reports a gap when a first connection replays a trimmed buffer", () => {
  // No cursor = the client is mounting mid-run (refresh / tab return / boundary
  // retry). The wire format is delta-only, so a head-truncated replay silently
  // assembles a message with holes unless the gap is reported.
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-a",
    nextSequence: 220,
    events: [{ __eventSequence: 21 }, { __eventSequence: 22 }],
  }), { afterSequence: undefined, replayGap: true });
});

test("planEventReplay stays quiet when a first connection has the whole stream", () => {
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-a",
    nextSequence: 3,
    events: [{ __eventSequence: 1 }, { __eventSequence: 2 }],
  }), { afterSequence: undefined, replayGap: false });
  assert.deepEqual(planEventReplay({
    streamEpoch: "epoch-a",
    nextSequence: 1,
    events: [],
  }), { afterSequence: undefined, replayGap: false });
});
