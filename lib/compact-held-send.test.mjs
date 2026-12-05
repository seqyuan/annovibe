import assert from "node:assert/strict";
import test from "node:test";

const {
  shouldHoldCompactionSend,
  enqueueHeldSubmission,
  drainHeldSubmissions,
  heldSubmissionsDraftText,
} = await import("./compact-held-send.ts");

test("独立手动压缩：两个标志任一为真即持有", () => {
  assert.equal(shouldHoldCompactionSend({ manualCompactInFlight: true, standaloneCompaction: false }), true);
  assert.equal(shouldHoldCompactionSend({ manualCompactInFlight: false, standaloneCompaction: true }), true);
  assert.equal(shouldHoldCompactionSend({ manualCompactInFlight: true, standaloneCompaction: true }), true);
});

test("回归守卫①：run 内自动压缩两个标志都 false ⇒ 不持有（照旧 steer）", () => {
  // 判据不读 agentRunning / isCompacting：run 内自动压缩时服务端
  // isStandaloneCompaction() 为 false（activePromptRunId !== null），本 tab 也没发起 compact。
  assert.equal(shouldHoldCompactionSend({ manualCompactInFlight: false, standaloneCompaction: false }), false);
});

test("多条持有提交排队，绝不覆盖", () => {
  let queue = [];
  queue = enqueueHeldSubmission(queue, { id: "a", text: "first" });
  queue = enqueueHeldSubmission(queue, { id: "b", text: "second" });
  assert.equal(queue.length, 2);
  assert.deepEqual(queue.map((s) => s.text), ["first", "second"]);
});

test("drain 取出全部并清空；幂等：再 drain 为空（回归守卫②：多个 flush 触发点不重复投递）", () => {
  let queue = [];
  queue = enqueueHeldSubmission(queue, { id: "a", text: "first" });
  queue = enqueueHeldSubmission(queue, { id: "b", text: "second" });
  const first = drainHeldSubmissions(queue);
  assert.deepEqual(first.flush.map((s) => s.text), ["first", "second"]);
  assert.deepEqual(first.next, []);
  // compaction_end 先到、POST 后落定：两个触发点都调 drain，第二次必须为空。
  const second = drainHeldSubmissions(first.next);
  assert.deepEqual(second.flush, []);
  assert.deepEqual(second.next, []);
});

test("空队列 drain 为空", () => {
  const r = drainHeldSubmissions([]);
  assert.deepEqual(r.flush, []);
  assert.deepEqual(r.next, []);
});

test("持有文本恢复成草稿：拼接非空文本，附件不恢复", () => {
  const queue = [
    { id: "a", text: "first", images: [{ data: "x" }] },
    { id: "b", text: "  " },
    { id: "c", text: "third" },
  ];
  assert.equal(heldSubmissionsDraftText(queue), "first\n\nthird");
  assert.equal(heldSubmissionsDraftText([]), "");
});