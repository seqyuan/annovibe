import assert from "node:assert/strict";
import test from "node:test";

const {
  IMAGE_DOWNSCALE_MAX_EDGE,
  IMAGE_KEEP_MAX_BYTES,
  IMAGE_JPEG_FALLBACK_BYTES,
  planImageDownscale,
  needsJpegFallback,
} = await import("./image-downscale.ts");

test("常见截图（300KB / 1200×800）原样附图，不重编码", () => {
  assert.deepEqual(planImageDownscale({ bytes: 300_000, width: 1200, height: 800 }), { action: "keep" });
});

test("体积超限就缩：8MB 截图 → 长边 1568", () => {
  assert.deepEqual(planImageDownscale({ bytes: 8 * 1024 * 1024, width: 3000, height: 2000 }), {
    action: "resize",
    maxEdge: IMAGE_DOWNSCALE_MAX_EDGE,
    reason: "oversize",
  });
});

test("体积不大但像素过大也要缩（3000px 的纯色 PNG 只有几十 KB）", () => {
  assert.deepEqual(planImageDownscale({ bytes: 20_000, width: 3000, height: 2000 }), {
    action: "resize",
    maxEdge: IMAGE_DOWNSCALE_MAX_EDGE,
    reason: "oversize",
  });
});

test("边界：长边恰好 1568 且体积恰好 2MB 时是 keep（两个上限都是闭区间）", () => {
  assert.equal(IMAGE_DOWNSCALE_MAX_EDGE, 1568);
  assert.equal(IMAGE_KEEP_MAX_BYTES, 2 * 1024 * 1024);
  assert.deepEqual(
    planImageDownscale({ bytes: IMAGE_KEEP_MAX_BYTES, width: 1568, height: 800 }),
    { action: "keep" },
  );
  // 两个上限各自单独越界都要缩，否则「闭区间」这条只是半个断言。
  assert.equal(planImageDownscale({ bytes: IMAGE_KEEP_MAX_BYTES + 1, width: 1568, height: 800 }).action, "resize");
  assert.equal(planImageDownscale({ bytes: IMAGE_KEEP_MAX_BYTES, width: 1569, height: 800 }).action, "resize");
});

test("0 / NaN / 负数 / Infinity 尺寸永远不产生 resize 计划（算不出缩放比例）", () => {
  const shapes = [
    [0, 0],
    [Number.NaN, 1200],
    [1200, Number.NaN],
    [-5, 1200],
    [Number.POSITIVE_INFINITY, 0],
  ];
  for (const [width, height] of shapes) {
    assert.deepEqual(
      planImageDownscale({ bytes: 9 * 1024 * 1024, width, height }),
      { action: "keep" },
      `width=${width} height=${height}`,
    );
  }
});

test("JPEG 兜底阈值：恰好 1.5MB 还是 PNG，多一个字节才转 JPEG", () => {
  assert.equal(IMAGE_JPEG_FALLBACK_BYTES, 1_500_000);
  assert.equal(needsJpegFallback(IMAGE_JPEG_FALLBACK_BYTES), false);
  assert.equal(needsJpegFallback(IMAGE_JPEG_FALLBACK_BYTES + 1), true);
  assert.equal(needsJpegFallback(0), false);
  // 非有限值：拿不到体积时宁可交 PNG，也不做有损转换。
  assert.equal(needsJpegFallback(Number.NaN), false);
});
