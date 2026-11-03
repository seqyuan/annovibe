/**
 * Base URL 归一化（**纯字符串操作，零 import**）。
 *
 * 单独成一个模块是为了让客户端组件也能用：`lib/model-discovery.ts` 依赖 `node:net`（判断 IP 字面量），
 * 一旦被 client 组件 import，webpack 会以 `UnhandledSchemeError: node:net` 直接构建失败。
 * 这里的语义与 discovery 侧的行内实现一致：去首尾空白 + 去掉结尾的 `/`。
 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}
