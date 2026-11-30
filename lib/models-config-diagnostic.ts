/**
 * 把 `ModelRuntime.getError()` 的原文翻译成**固定**的用户提示（纯函数、零 import）。
 *
 * 为什么需要它：`ModelConfig.load()` 校验失败时整份 models.json 作废（不是「该 provider
 * 的模型消失」），`getAvailable()` 于是返回空列表 —— 但那是**正常返回**，不抛错。
 * `/api/models` 以前只把抛错当成失败，所以磁盘上一个 `"contextWindow": "32000"` 就让
 * composer 的模型菜单空掉且不给任何理由（`docs/tech-debt.md` §50）。
 *
 * 为什么不复用 `validateModelsConfigFields()`：那份规则**故意**与 SDK schema 不等价
 * （contextWindow 只收整数、cost 非负是额外约束，`models[].input` 的枚举外值交给 sanitize），
 * 拿它当读路径的判据会两头出错：pi 能加载的文件被我们说成非法，pi 拒绝的文件我们说没事。
 * 这里只读 pi 自己的结论。
 *
 * 文案固定、不带路径：SDK 原文里有 `File: /abs/path` 与字段路径，`modelError` 的契约
 * （`lib/models-cache.ts`）是只下发一句可安全渲染的提示。
 */

/** 整份 models.json 没被加载（读失败 / JSON 语法错 / schema 不合法）。 */
export const MODELS_JSON_UNREADABLE =
  "models.json 读不出来或不合法，整份配置未生效（其中的 provider 与模型都不会出现）；请修正文件后重试";

/** 文件读得出来，但某个 provider 合成失败（缺 baseUrl / models 等）。 */
export const MODELS_PROVIDER_UNUSABLE =
  "models.json 里有 provider 无法合成（缺 baseUrl / models 等），这些 provider 的模型未生效；请修正文件后重试";

/**
 * 认不出来的错误类别。fail-closed：宁可说一句笼统但真实的话，也不要退回「空菜单 + 无解释」。
 * 上游新增一种配置错误时，`lib/models-config-diagnostic.test.mjs` 的前缀契约先红。
 */
export const MODELS_CONFIG_UNUSABLE =
  "models.json 未能完整加载，部分 provider 与模型未生效；请检查文件与服务端日志后重试";

/** `ModelConfig.load()` 的三种失败（`dist/core/model-config.js`）。 */
const FILE_MARKER = /^(?:Failed to (?:load|parse) models\.json:|Invalid models\.json schema:)/m;
/** `ModelRuntime.getError()` 里的合成失败（`dist/core/model-runtime.js`）。 */
const PROVIDER_MARKER = /^Provider "/m;
/**
 * availability 刷新失败是**瞬时**的（网络 / OAuth 刷新），而且不会清空列表。
 * 它在 `getError()` 里排在最后，所以先把它整段切掉再判定 —— 否则它的错误文本里
 * 一行 `Provider "x": …` 就会被当成配置问题。
 */
const AVAILABILITY_MARKER = /^Availability refresh: /m;

export function classifyModelsRuntimeError(runtimeError: string | null | undefined): string | null {
  if (!runtimeError) return null;
  const availabilityAt = runtimeError.search(AVAILABILITY_MARKER);
  const relevant = (availabilityAt === -1 ? runtimeError : runtimeError.slice(0, availabilityAt)).trim();
  if (!relevant) return null;
  if (FILE_MARKER.test(relevant)) return MODELS_JSON_UNREADABLE;
  if (PROVIDER_MARKER.test(relevant)) return MODELS_PROVIDER_UNUSABLE;
  return MODELS_CONFIG_UNUSABLE;
}