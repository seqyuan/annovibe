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
