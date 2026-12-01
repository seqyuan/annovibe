/**
 * 粘贴/选择图片时的浏览器端降采样决策（纯函数，`node --test` 直测；不碰 DOM）。
 *
 * 为什么要在前端缩：`/api/images/upload` 单图上限 10MB、整批 40MB
 * （`app/api/images/upload/route.ts`），而 `processImageFiles()` 读到 File 就直接 base64 ——
 * 一张 8MB 截图会变成 11MB 的 JS 字符串，超限的图像要到**发送时**才 413，那时用户已经打完字了。
 * 所以在 FileReader 之前先缩，是唯一能同时省掉「内存」和「两次上传」的位置。
 *
 * 与 `lib/image-limits.ts`（C-1）的分工：C-1 是**兜底**（工具图、CLI 建的会话、绕过前端的路径
 * 都靠 pi 的 `inputLimits.images.resize` 在落盘前缩），C-2 只是**提前省**。两者不冲突。
 *
 * 阈值只有这一处：UI（`components/ChatInput.tsx`）与测试都从这里读，别在别处再写一遍数字。
 */

/**
 * 降采样后的长边。1568 是 Anthropic 文档里的视觉输入推荐长边（与 C-1 的
 * `DEFAULT_IMAGE_RESIZE_LIMITS` 同一个数字：超过部分会被服务端再缩一次，白花带宽）。
 */
export const IMAGE_DOWNSCALE_MAX_EDGE = 1568;

/**
 * 「本来就不大」的双重上限：体积 ≤2MB 且长边 ≤1568 的图**原样附图**。
 *
 * 这是绝大多数截图（几百 KB）走的路，必须与本次改动前**逐字节一致**：不动文件、
 * 不重编码，所以没有画质损失、没有 alpha 丢失、没有多一次解码。2MB 只是「肯定够用」的
 * 宽松上限 —— 真正卡体积的是下面的 JPEG 兜底，拆到两条规则里更不容易误伤。
 */
export const IMAGE_KEEP_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 缩过之后 PNG 仍然超过这个体积 ⇒ 退 JPEG（`needsJpegFallback`）。
 *
 * 1.5MB：C-1 的落盘上限是 1MB base64（≈0.75MB 原始字节），留一倍余量给「已经缩到位、
 * 只是 PNG 编码太贵」的截图，避免把本来就该是 PNG 的图无谓地换成有损格式。
 */
export const IMAGE_JPEG_FALLBACK_BYTES = 1_500_000;

export interface ImageDownscaleInput {
  /** 原始文件字节数（`File.size`）。 */
  bytes: number;
  /** 原图像素宽（`ImageBitmap.width`）。 */
  width: number;
  height: number;
}

/**
 * `keep` = 用原文件（`resize` 之外的一切情况都是它）；
 * `resize` = 需要重编码，长边目标 `maxEdge`（**只缩不放**，调用方要再取 `min(1, maxEdge / 长边)`）。
 */
export type ImageDownscalePlan =
  | { action: "keep" }
  | { action: "resize"; maxEdge: number; reason: "oversize" };

/** 0 / 负数 / NaN / Infinity 都当「没有这个像素尺寸」——不能拿来做缩放比例。 */
function isUsableDimension(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * 这张图要不要缩。
 *
 * 四条规则，顺序即优先级：
 * 1. 任一边长不可用（0 / 负数 / NaN / Infinity）⇒ **keep**：缺一个边长就算不完整的目标画布，
 *    缩放比例只能靠猜，猜错就是把用户的图裁掉。实测 `ImageBitmap` 永远两个边长都有值，
 *    所以这条只是「把不确定的输入挡在决策之外」，不会挡住真实场景；
 * 2. 体积 ≤2MB **且** 长边 ≤1568 ⇒ **keep**（常见路径，逐字节原样）；
 * 3. 其余 ⇒ **resize** 到长边 1568。体积触发而尺寸本来就小的图（例如未压缩的 BMP）
 *    会在调用方按 `min(1, …)` 取到 1:1 —— 那是「就地重编码」，不是放大。
 */
export function planImageDownscale(input: ImageDownscaleInput): ImageDownscalePlan {
  const { bytes, width, height } = input;
  if (!isUsableDimension(width) || !isUsableDimension(height)) return { action: "keep" };
  const longEdge = Math.max(width, height);
  const bytesKnown = typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0;
  if (bytesKnown && bytes <= IMAGE_KEEP_MAX_BYTES && longEdge <= IMAGE_DOWNSCALE_MAX_EDGE) {
    return { action: "keep" };
  }
  return { action: "resize", maxEdge: IMAGE_DOWNSCALE_MAX_EDGE, reason: "oversize" };
}

/**
 * 缩完的 PNG 是否仍然太大、需要退 JPEG（透明通道与画质在这一步才真的丢掉）。
 *
 * 非有限值一律 false：拿不到体积时宁可交一张 PNG，也不要在信息不足时做有损转换。
 */
export function needsJpegFallback(encodedBytes: number): boolean {
  return typeof encodedBytes === "number" && Number.isFinite(encodedBytes) && encodedBytes > IMAGE_JPEG_FALLBACK_BYTES;
}
